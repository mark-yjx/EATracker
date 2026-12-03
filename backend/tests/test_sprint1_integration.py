"""Exercise account and audit integration against case routes and transactions."""

import pytest
from case_helpers import add_blocker, create, edit_blocker, fetch, history, patch
from conftest import PASSWORD, login
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.modules.accounts import service as accounts
from app.modules.audit.models import AuditEvent
from app.modules.auth.models import AuthSession
from app.modules.cases import service as cases
from app.modules.cases.models import CaseBlocker


def change(admin, user_id, active, version):
    return admin.patch(
        f"/api/accounts/{user_id}/status",
        json={"active": active, "expected_version": version, "reason": "Synthetic access review"},
    )


def protected_requests(api, case_id, blocker_id, comment_id):
    return [
        api.get("/api/me"),
        api.get("/api/cases"),
        api.get(f"/api/cases/{case_id}"),
        api.get(f"/api/cases/{case_id}/history"),
        create(api),
        api.patch(f"/api/cases/{case_id}", json={"expected_version": 2, "subject": "Rejected"}),
        add_blocker(api, case_id),
        edit_blocker(api, case_id, blocker_id, {"resolved": True}),
        api.get(f"/api/cases/{case_id}/comments"),
        api.post(f"/api/cases/{case_id}/comments", json={"body": "Rejected"}),
        api.patch(
            f"/api/cases/{case_id}/comments/{comment_id}",
            json={"expected_version": 1, "body": "Rejected"},
        ),
        api.get(f"/api/cases/{case_id}/comments/{comment_id}/versions"),
        api.put(f"/api/cases/{case_id}/comments/{comment_id}/reactions/heart"),
        api.delete(f"/api/cases/{case_id}/comments/{comment_id}/reactions/heart"),
        api.get("/api/calculation-rules"),
        api.get(f"/api/cases/{case_id}/calculations"),
        api.post(f"/api/cases/{case_id}/calculations", json={"expected_version": 2}),
        api.post("/api/auth/logout"),
    ]


def test_account_api_revokes_all_real_case_routes_and_retains_owner_history(
    ops_a, ops_b, admin, runtime, sign_in
):
    case = create(ops_a).json()
    blocker = add_blocker(ops_a, case["id"]).json()
    comments_url = f"/api/cases/{case['id']}/comments"
    calculations_url = f"/api/cases/{case['id']}/calculations"
    comment_response = ops_a.post(comments_url, json={"body": "Synthetic retained note"})
    assert comment_response.status_code == 201
    comment = comment_response.json()
    assert ops_a.put(f"{comments_url}/{comment['id']}/reactions/heart").status_code == 200
    calculation = ops_a.post(calculations_url, json={"expected_version": 2})
    assert calculation.status_code == 201
    # Missing synthetic inputs may yield an invalid calculation snapshot, still retained.
    before_comments = ops_b.get(comments_url).json()
    before_versions = ops_b.get(f"{comments_url}/{comment['id']}/versions").json()
    before_calculations = ops_b.get(calculations_url).json()
    before = fetch(ops_b, case["id"])
    before_history = history(ops_b, case["id"])
    second_session = sign_in("ops-a")
    assert change(admin, ops_a.user_id, False, 1).status_code == 200

    current = fetch(ops_b, case["id"])
    # Phase 3 R29: a deactivated owner now also needs a Supervisor handover.
    assert current == {**before, "owner_active": False, "owner_needs_assignment": True}
    listed = ops_b.get("/api/cases").json()["items"][0]
    assert listed == current
    assert history(ops_b, case["id"]) == before_history
    assert all(e["actor_user_id"] == ops_a.user_id for e in before_history)
    for old_session in (ops_a, second_session):
        for response in protected_requests(old_session, case["id"], blocker["id"], comment["id"]):
            assert (response.status_code, response.json()["error"]["code"]) == (
                401,
                "UNAUTHENTICATED",
            ), (response.request.method, response.request.url)
    assert login(ops_a.client).status_code == 401
    assert fetch(ops_b, case["id"]) == current

    assert change(admin, ops_a.user_id, True, 2).status_code == 200
    for old_session in (ops_a, second_session):
        for response in protected_requests(old_session, case["id"], blocker["id"], comment["id"]):
            assert (response.status_code, response.json()["error"]["code"]) == (
                401,
                "UNAUTHENTICATED",
            ), (response.request.method, response.request.url)
    assert login(ops_a.client).status_code == 200
    assert fetch(ops_a, case["id"]) == before
    assert history(ops_a, case["id"]) == before_history
    assert ops_b.get(comments_url).json() == before_comments
    assert ops_b.get(f"{comments_url}/{comment['id']}/versions").json() == before_versions
    assert ops_b.get(calculations_url).json() == before_calculations
    admin_history = admin.get(f"/api/accounts/{ops_a.user_id}/history").json()
    assert {e["event_type"] for e in admin_history} == {"account.disabled", "account.reenabled"}
    with runtime["factory"]() as db:
        sessions = db.scalars(
            select(AuthSession).where(AuthSession.user_id == runtime["users"]["ops-a"])
        ).all()
        assert sum(s.revoked_at is None for s in sessions) == 1


def test_current_admin_revocation_applies_to_every_account_endpoint(admin, runtime, sign_in):
    from test_accounts import add_admin

    second_id = add_admin(runtime)
    second = sign_in("admin-2")
    assert change(admin, second_id, False, 1).status_code == 200
    for response in [
        second.get("/api/accounts"),
        second.get(f"/api/accounts/{admin.user_id}"),
        second.get(f"/api/accounts/{admin.user_id}/history"),
        change(second, admin.user_id, False, 1),
    ]:
        assert response.status_code == 401
    assert change(admin, second_id, True, 2).status_code == 200
    assert second.get("/api/accounts").status_code == 401
    assert login(second.client, "admin-2", PASSWORD).status_code == 200
    assert second.get("/api/accounts").status_code == 200


def test_account_response_failure_rolls_back_state_sessions_and_audit(
    admin, ops_a, runtime, monkeypatch
):
    def unavailable(*_args, **_kwargs):
        raise OperationalError("SELECT", None, RuntimeError("unavailable"))

    monkeypatch.setattr(accounts, "_account_out", unavailable)
    assert change(admin, ops_a.user_id, False, 1).status_code == 503
    monkeypatch.undo()
    account = admin.get(f"/api/accounts/{ops_a.user_id}").json()
    assert (account["active"], account["version"]) == (True, 1)
    assert admin.get(f"/api/accounts/{ops_a.user_id}/history").json() == []
    assert ops_a.get("/api/me").status_code == 200


def test_blocker_snapshots_survive_repeated_edits_and_resolution(ops_a, ops_b, runtime):
    case = create(ops_a).json()
    blocker = add_blocker(ops_a, case["id"], "Waiting for HR").json()
    assert (
        edit_blocker(
            ops_b, case["id"], blocker["id"], {"description": "Waiting for Salaries"}
        ).status_code
        == 200
    )
    assert (
        edit_blocker(
            ops_a,
            case["id"],
            blocker["id"],
            {
                "description": "Ticket received",
                "resolved": True,
                "resolution_note": "Confirmed by Operations",
            },
        ).status_code
        == 200
    )
    events = history(ops_b, case["id"])
    assert [e["case_version"] for e in events] == [4, 3, 2, 1]
    assert events[0]["changes"] == {
        "blocker_description": {"old": "Waiting for Salaries", "new": "Ticket received"},
        "blocker_resolved": {"old": False, "new": True},
    }
    assert events[0]["reason"] == "Confirmed by Operations"
    assert events[1]["changes"]["blocker_description"] == {
        "old": "Waiting for HR",
        "new": "Waiting for Salaries",
    }
    assert events[2]["changes"]["blocker_description"] == {"old": None, "new": "Waiting for HR"}
    assert fetch(ops_b, case["id"])["open_blockers"] == []
    with runtime["factory"]() as db:
        saved = db.scalars(
            select(AuditEvent).where(AuditEvent.event_type == "case.blocker_updated")
        ).one()
        assert saved.before_values["blocker_description"] == "Waiting for HR"
        assert saved.after_values["blocker_description"] == "Waiting for Salaries"
        assert saved.actor_user_id == runtime["users"]["ops-b"]


@pytest.mark.parametrize("operation", ["add", "edit", "resolve"])
def test_blocker_and_snapshot_roll_back_when_audit_fails(ops_a, runtime, monkeypatch, operation):
    case = create(ops_a).json()
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    before_history = history(ops_a, case["id"])

    def unavailable(*_args, **_kwargs):
        raise OperationalError("INSERT", None, RuntimeError("unavailable"))

    monkeypatch.setattr(cases.audit, "append_event", unavailable)
    response = (
        add_blocker(ops_a, case["id"])
        if operation == "add"
        else edit_blocker(
            ops_a,
            case["id"],
            blocker["id"],
            {"description": "Should roll back", "resolved": operation == "resolve"}
            if operation == "resolve"
            else {"description": "Should roll back"},
        )
    )
    assert response.status_code == 503
    monkeypatch.undo()
    assert fetch(ops_a, case["id"]) == before
    assert history(ops_a, case["id"]) == before_history
    with runtime["factory"]() as db:
        assert len(db.scalars(select(CaseBlocker)).all()) == 1


def test_disabled_owner_state_is_present_on_conflicts_and_colleague_updates(ops_a, ops_b, admin):
    case = create(ops_a).json()
    assert change(admin, ops_a.user_id, False, 1).status_code == 200
    updated = patch(ops_b, case, {"ps_code": "PS1"}).json()
    assert (updated["owner_user_id"], updated["owner_active"]) == (ops_a.user_id, False)
    conflict = patch(ops_b, case, {"ps_code": "PS2"})
    assert conflict.status_code == 409
    assert conflict.json()["error"]["current"]["owner_active"] is False
