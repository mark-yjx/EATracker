import pytest
from conftest import PASSWORD, csrf_headers, login
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.modules.accounts.models import OperationsTeam, User
from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case, CaseFinancialEvent
from app.modules.cases.workflow import Stage
from scripts.prepare_multi_user_demo import (
    ACCOUNT_PROFILES,
    DATASET,
    SAMPLES,
    prepare_cases,
    prepare_demo,
    seed_accounts,
)


def _password(_username: str) -> str:
    return PASSWORD


def test_seed_accounts_creates_existing_capability_matrix(runtime):
    users = seed_accounts(runtime["engine"], _password)

    assert set(users) == {profile[0] for profile in ACCOUNT_PROFILES}
    assert len({user.user_id for user in users.values()}) == len(ACCOUNT_PROFILES)
    assert users["ops_a"].operations_team_id == users["ops_b"].operations_team_id
    assert users["ops_a"].operations_team_id != users["foreign_ops"].operations_team_id
    assert users["ops_a"].capabilities == frozenset({"operations"})
    assert users["admin_only"].capabilities == frozenset({"account_admin"})
    assert users["ops_admin"].capabilities == frozenset({"operations", "account_admin"})

    with runtime["factory"]() as db:
        # The shared runtime fixture now includes a supervisor-only account in
        # addition to its original four users.
        assert db.scalar(select(func.count()).select_from(User)) == 5 + len(ACCOUNT_PROFILES)
        assert db.scalar(select(func.count()).select_from(OperationsTeam)) == 2 + 2
        saved = db.scalar(select(User).where(User.username == "s2-demo-ops-a"))
        assert saved is not None
        assert saved.password_hash != PASSWORD


def test_rerun_preserves_account_state_and_does_not_request_password(runtime):
    users = seed_accounts(runtime["engine"], _password)
    with runtime["factory"]() as db:
        target = db.get(User, users["deactivation_target"].user_id)
        assert target is not None
        original_hash = target.password_hash
        target.active = False
        db.commit()

    def unexpected_password_prompt(_username: str) -> str:
        raise AssertionError("Existing accounts must not prompt for or replace passwords")

    rerun = seed_accounts(runtime["engine"], unexpected_password_prompt)
    assert rerun["deactivation_target"].active is False
    with runtime["factory"]() as db:
        target = db.get(User, rerun["deactivation_target"].user_id)
        assert target is not None
        assert target.password_hash == original_hash


def test_prepare_cases_is_repeatable_and_creates_shared_history(runtime):
    users = seed_accounts(runtime["engine"], _password)
    first = prepare_cases(runtime["engine"], users, payment_id_prefix="AEA")
    second = prepare_cases(runtime["engine"], users, payment_id_prefix="AEA")

    assert first["created"] == len(SAMPLES)
    assert first["existing"] == 0
    assert second["created"] == 0
    assert second["existing"] == len(SAMPLES)
    assert len({item["payment_id"] for item in first["cases"]}) == len(SAMPLES)

    with runtime["factory"]() as db:
        all_cases = list(db.scalars(select(Case).where(Case.business_reference.like("S2-DEMO-%"))))
        assert len(all_cases) == len(SAMPLES)
        assert {case.stage for case in all_cases} >= {Stage.REQUESTED.value, Stage.APPROVED.value}
        assert db.scalar(
            select(func.count()).select_from(AuditEvent).where(AuditEvent.entity_kind == "case")
        ) >= len(SAMPLES)
        payroll_case = next(
            case for case in all_cases if case.business_reference == "S2-DEMO-PAYROLL"
        )
        payroll_events = list(
            db.scalars(
                select(AuditEvent).where(
                    AuditEvent.entity_kind == "case", AuditEvent.entity_id == str(payroll_case.id)
                )
            )
        )
        assert len(payroll_events) >= 4  # create plus each workflow/outcome history entry
        paid = next(case for case in all_cases if case.business_reference == "S2-DEMO-PAID")
        assert paid.stage == "Paid" and paid.actual_paid_on.isoformat() == "2026-10-05"
        receipt = db.scalar(
            select(CaseFinancialEvent).where(
                CaseFinancialEvent.case_id == paid.id,
                CaseFinancialEvent.kind == "payment_confirmed",
            )
        )
        assert receipt is not None and receipt.snapshot["payments"][0]["final"]
        incomplete = next(
            case for case in all_cases if case.business_reference == "S2-DEMO-INCOMPLETE"
        )
        assert incomplete.approved_hours is None
        assert incomplete.agreed_rate is None


def test_two_ops_share_cases_while_other_team_and_admin_only_are_restricted(runtime):
    prepare_demo(runtime["engine"], _password)
    ops_a = TestClient(runtime["app"])
    ops_b = TestClient(runtime["app"])
    admin_only = TestClient(runtime["app"])
    ops_admin = TestClient(runtime["app"])
    foreign_ops = TestClient(runtime["app"])
    try:
        assert login(ops_a, "s2-demo-ops-a", PASSWORD).status_code == 200
        assert login(ops_b, "s2-demo-ops-b", PASSWORD).status_code == 200
        assert login(admin_only, "s2-demo-admin-only", PASSWORD).status_code == 200
        assert login(ops_admin, "s2-demo-ops-admin", PASSWORD).status_code == 200
        assert login(foreign_ops, "s2-demo-foreign-ops", PASSWORD).status_code == 200

        visible_a = ops_a.get("/api/cases", params={"q": "S2-DEMO-"})
        visible_b = ops_b.get("/api/cases", params={"q": "S2-DEMO-"})
        assert visible_a.status_code == visible_b.status_code == 200
        assert visible_a.json()["total"] == visible_b.json()["total"] == 7
        assert {item["business_reference"] for item in visible_a.json()["items"]} == {
            item["business_reference"] for item in visible_b.json()["items"]
        }
        assert all(
            item["business_reference"] != "S2-DEMO-OTHER-TEAM" for item in visible_a.json()["items"]
        )
        assert ops_a.get("/api/cases", params={"q": "no-such-demo-case"}).json()["total"] == 0
        assert ops_a.get("/api/cases", params={"blocked": True}).json()["total"] == 2
        foreign_cases = foreign_ops.get("/api/cases", params={"q": "S2-DEMO-"})
        assert foreign_cases.status_code == 200
        assert foreign_cases.json()["total"] == 1
        assert foreign_cases.json()["items"][0]["business_reference"] == "S2-DEMO-OTHER-TEAM"
        assert admin_only.get("/api/cases").status_code == 403
        assert admin_only.get("/api/accounts").status_code == 200
        assert ops_admin.get("/api/cases").status_code == 200
        assert ops_admin.get("/api/accounts").status_code == 200
        own_team_case = visible_a.json()["items"][0]
        assert foreign_ops.get(f"/api/cases/{own_team_case['id']}").status_code == 404
        payroll = ops_b.get("/api/cases", params={"q": "S2-DEMO-PAYROLL"}).json()["items"][0]
        history = ops_a.get(f"/api/cases/{payroll['id']}/history")
        assert history.status_code == 200
        assert len(history.json()) >= 4
    finally:
        ops_a.close()
        ops_b.close()
        admin_only.close()
        ops_admin.close()
        foreign_ops.close()


def test_rerunning_seed_preserves_rehearsal_case_edits(runtime):
    prepare_demo(runtime["engine"], _password)
    client = TestClient(runtime["app"])
    try:
        assert login(client, "s2-demo-ops-a", PASSWORD).status_code == 200
        item = client.get("/api/cases", params={"q": "S2-DEMO-LIVE"}).json()["items"][0]
        response = client.patch(
            f"/api/cases/{item['id']}",
            json={
                "expected_version": item["version"],
                "subject": "Rehearsal edit that must survive preparation reruns",
            },
            headers=csrf_headers(client),
        )
        assert response.status_code == 200, response.text
        original_version = response.json()["version"]

        rerun = prepare_demo(runtime["engine"], lambda _username: pytest.fail("unexpected prompt"))

        assert rerun["created"] == 0
        saved = client.get(f"/api/cases/{item['id']}").json()
        assert saved["subject"] == "Rehearsal edit that must survive preparation reruns"
        assert saved["version"] == original_version
        assert DATASET in str(rerun["dataset"])
    finally:
        client.close()


def test_inactive_deactivation_target_is_not_reactivated_by_rerun(runtime):
    prepare_demo(runtime["engine"], _password)
    with runtime["factory"]() as db:
        target = db.scalar(select(User).where(User.username == "s2-demo-ops-target"))
        assert target is not None
        target.active = False
        db.commit()

    report = prepare_demo(runtime["engine"], lambda _username: pytest.fail("unexpected prompt"))
    assert report["created"] == 0
    with runtime["factory"]() as db:
        target = db.scalar(select(User).where(User.username == "s2-demo-ops-target"))
        assert target is not None
        assert not target.active
