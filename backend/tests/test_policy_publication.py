"""66 API contract: frozen previews, explicit publication, effective versions and history."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from case_helpers import create, fetch, patch
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError

from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditChainEntry, AuditEvent, CheckpointOutbox
from app.modules.cases.models import Case, CaseFinancialEvent, LatePaymentPolicy
from app.modules.review_policy import governance
from app.modules.review_policy.models import (
    PolicyPreview,
    PolicyPublication,
    PsCodePolicyRevision,
    ReviewPolicyRevision,
)

ROOT = "/api/settings/policies"
PS = {
    "kind": "ps_code",
    "required_from_stage": "Submitted to HR",
    "decision_reference": "Synthetic policy decision",
}
LATE = {"kind": "late_payment", "follow_up_after_days": 3, "decision_reference": "Synthetic"}
REVIEW = {
    "kind": "review",
    "amount_basis": "absolute_variance",
    "currency": "AUD",
    "threshold": "100.00",
    "boundary": "greater_than",
    "confirmation_reference": "Synthetic review decision",
}


def preview(api, values=None, draft_id=None, **extra):
    return api.post(
        f"{ROOT}/drafts/{draft_id or uuid4()}/preview",
        json={
            "expected_draft_version": 0,
            "expected_policy_version": 0,
            "values": values or PS,
            "reason": "Synthetic policy change",
            **extra,
        },
    )


def publish(api, frozen, **extra):
    return api.post(
        f"{ROOT}/previews/{frozen['id']}/publish",
        json={
            "submission_id": str(uuid4()),
            "preview_sha256": frozen["preview_sha256"],
            "confirmed": True,
            **extra,
        },
    )


def counts(runtime):
    with runtime["factory"]() as db:
        return tuple(
            db.scalar(select(func.count()).select_from(model))
            for model in (
                ReviewPolicyRevision,
                LatePaymentPolicy,
                PsCodePolicyRevision,
                PolicyPublication,
                AuditEvent,
                AuditChainEntry,
                CheckpointOutbox,
            )
        )


def test_defaults_and_admin_only_preview_publication(admin, ops_a, sign_in, runtime):
    initial = ops_a.get(ROOT).json()
    assert initial["effective_versions"] == {"review": 0, "late_payment": 0, "ps_code": 0}
    assert initial["policies"][2]["values"]["required_from_stage"] is None
    assert initial["permissions"] == {"can_edit": False}
    assert preview(ops_a).status_code == 403
    supervisor = sign_in("supervisor")
    assert supervisor.get(ROOT).status_code == 403
    assert preview(supervisor).status_code == 403
    frozen = preview(admin).json()
    assert ops_a.get(f"{ROOT}/previews/{frozen['id']}").status_code == 403
    assert publish(ops_a, frozen).status_code == 403
    assert counts(runtime) == (0, 0, 0, 0, 0, 0, 0)
    assert publish(admin, frozen, confirmed=False).status_code == 422
    assert publish(admin, frozen, confirmed=1).status_code == 422
    assert publish(admin, frozen).status_code == 200
    assert ops_a.get(f"{ROOT}/ps_code/history").json()[0]["version"] == 1


@pytest.mark.parametrize("values", [PS, LATE, REVIEW])
def test_publish_reuses_existing_history_and_atomically_appends_audit(
    admin, ops_a, runtime, values
):
    before = counts(runtime)
    response = preview(admin, values)
    assert response.status_code == 201, response.text
    frozen = response.json()
    assert counts(runtime) == before  # preview never changes effective rules or audit decisions
    result = publish(admin, frozen, submission_id="same-submission")
    assert result.status_code == 200, result.text
    assert result.json()["version"] == 1
    again = publish(admin, frozen, submission_id="same-submission")
    assert again.status_code == 200 and again.json() == result.json()
    assert publish(admin, frozen).status_code == 409
    assert (
        publish(admin, frozen, submission_id="same-submission", preview_sha256="a" * 64).status_code
        == 409
    )
    current = ops_a.get(ROOT).json()
    assert current["effective_versions"][values["kind"]] == 1
    assert (
        current["policies"][["review", "late_payment", "ps_code"].index(values["kind"])]["values"]
        == values
    )
    with runtime["factory"]() as db:
        assert verify_chain(db) == (True, None)
        event = db.scalar(select(AuditEvent))
        assert event.actor_user_id == runtime["users"]["admin"]
        assert event.after_values["preview_id"] == frozen["id"]
        assert event.after_values["previous_version"] == 0
        assert event.after_values["effective_at"]
        assert db.scalar(select(func.count()).select_from(CheckpointOutbox)) == 1


def test_edited_draft_invalidates_old_confirmation_and_rejects_stale_edits(admin):
    draft = uuid4()
    first = preview(admin, draft_id=draft).json()
    second = preview(
        admin, {**PS, "required_from_stage": "Approved"}, draft_id=draft, expected_draft_version=1
    )
    assert second.status_code == 201
    assert publish(admin, first).json()["error"]["code"] == "POLICY_PREVIEW_STALE"
    assert preview(admin, draft_id=draft).json()["error"]["code"] == "DRAFT_VERSION_CONFLICT"
    assert publish(admin, second.json()).status_code == 200


@pytest.mark.parametrize("change", ["case", "new_case", "legacy_policy", "expiry", "day"])
def test_relevant_changes_make_preview_stale(admin, ops_a, runtime, change, sign_in):
    case = create(ops_a).json()
    frozen = preview(admin, LATE).json()
    if change == "case":
        assert patch(ops_a, case, {"ps_code": "new value"}).status_code == 200
    elif change == "new_case":
        create(ops_a)
    elif change == "legacy_policy":
        assert (
            admin.put(
                "/api/late-payment-policy",
                json={
                    "expected_version": 0,
                    "follow_up_after_days": 5,
                    "reason": "Legacy settings changed",
                },
            ).status_code
            == 200
        )
    elif change == "expiry":
        runtime["clock"].advance(901)
    else:
        runtime["clock"].advance(86400)
        admin = sign_in("admin")
    before = counts(runtime)
    response = publish(admin, frozen)
    assert (
        response.status_code == 409 and response.json()["error"]["code"] == "POLICY_PREVIEW_STALE"
    )
    assert counts(runtime) == before


@pytest.mark.parametrize(
    "values,old_path",
    [(LATE, "/api/late-payment-policy"), (REVIEW, "/api/review-policy"), (PS, None)],
)
def test_scheduled_rules_do_not_take_effect_early_and_bind_at_boundary(
    admin, ops_a, runtime, values, old_path
):
    scheduled = runtime["clock"]() + timedelta(minutes=5)
    frozen = preview(admin, values, effective_at=scheduled.isoformat()).json()
    result = publish(admin, frozen)
    assert result.status_code == 200, result.text
    assert ops_a.get(ROOT).json()["effective_versions"][values["kind"]] == 0
    assert len(ops_a.get(ROOT).json()["scheduled"]) == 1
    if old_path:
        assert ops_a.get(old_path).json()["version"] == 0
    blocked = preview(admin, values, expected_policy_version=1)
    assert blocked.json()["error"]["code"] == "POLICY_ALREADY_SCHEDULED"
    runtime["clock"].advance(300)
    assert ops_a.get(ROOT).json()["effective_versions"][values["kind"]] == 1
    assert ops_a.get(ROOT).json()["scheduled"] == []
    if old_path:
        assert ops_a.get(old_path).json()["version"] == 1


def test_late_policy_schedule_is_used_by_existing_case_and_queue_reads(admin, ops_a, runtime):
    case = create(ops_a).json()
    with runtime["factory"]() as db:
        row = db.get(Case, case["id"])
        row.expected_payment_date = runtime["clock"]().date() - timedelta(days=4)
        row.expected_payment_date_source = "Synthetic evidence"
        db.commit()
    at = runtime["clock"]() + timedelta(minutes=1)
    frozen = preview(admin, LATE, effective_at=at.isoformat()).json()
    assert publish(admin, frozen).status_code == 200
    assert fetch(ops_a, case["id"])["late_payment"]["state"] == "not_configured"
    runtime["clock"].advance(60)
    assert fetch(ops_a, case["id"])["late_payment"]["state"] == "late"
    queue = ops_a.get("/api/cases/attention?kind=late_payment").json()
    assert case["id"] in [item["case_id"] for item in queue["items"]]


def test_no_backdating_or_silent_adjustment_of_elapsed_schedule(admin, runtime):
    now = runtime["clock"]()
    assert preview(admin, effective_at=(now - timedelta(seconds=1)).isoformat()).status_code == 422
    assert preview(admin, effective_at=now.replace(tzinfo=None).isoformat()).status_code == 422
    frozen = preview(admin, effective_at=(now + timedelta(seconds=10)).isoformat()).json()
    runtime["clock"].advance(11)
    assert publish(admin, frozen).json()["error"]["code"] == "POLICY_PREVIEW_STALE"
    fresh = preview(admin).json()
    runtime["clock"].advance(2)
    result = publish(admin, fresh).json()
    assert result["effective_at"] != fresh["created_at"]
    assert result["effective_at"] == result["created_at"]


def test_ps_impact_and_contract_exclude_completed_archived_cases(admin, ops_a, runtime):
    ids = [create(ops_a).json()["id"] for _ in range(5)]
    with runtime["factory"]() as db:
        for case_id, stage in zip(
            ids,
            ["Requested", "Submitted to HR", "Paid", "Reconciled", "Submitted to HR"],
            strict=True,
        ):
            case = db.get(Case, case_id)
            case.stage = stage
            if case_id == ids[-1]:
                case.deprecated_at = runtime["clock"]()
        db.commit()
    frozen = preview(admin).json()
    assert frozen["impact"]["evaluated_open_cases"] == 2
    assert [c["case_id"] for c in frozen["impact"]["affected_open_cases"]] == [ids[1]]
    assert publish(admin, frozen).status_code == 200
    with runtime["factory"]() as db:
        assert (
            governance.evaluate_ps_code(db, db.get(Case, ids[0]), runtime["clock"]())["required"]
            is False
        )
        evaluated = governance.evaluate_ps_code(db, db.get(Case, ids[1]), runtime["clock"]())
        assert evaluated["missing"] is True and evaluated["policy_version"] == 1


def test_policy_failure_rolls_back_revision_event_chain_outbox_and_receipt(
    admin, runtime, monkeypatch
):
    frozen = preview(admin).json()
    before = counts(runtime)
    append = governance.append_event

    def fail(*args, **kwargs):
        append(*args, **kwargs)
        raise RuntimeError("Synthetic publication failure")

    monkeypatch.setattr(governance, "append_event", fail)
    with pytest.raises(RuntimeError, match="Synthetic publication failure"):
        publish(admin, frozen)
    assert counts(runtime) == before
    monkeypatch.setattr(governance, "append_event", append)
    assert publish(admin, frozen).status_code == 200


@pytest.mark.parametrize("model", [PolicyPreview, PolicyPublication, PsCodePolicyRevision])
@pytest.mark.parametrize("operation", ["update", "delete", "truncate"])
def test_database_protects_new_history(admin, runtime, model, operation):
    if operation == "truncate" and runtime["engine"].dialect.name != "postgresql":
        pytest.skip("TRUNCATE is a PostgreSQL guarantee.")
    frozen = preview(admin).json()
    assert publish(admin, frozen).status_code == 200
    with runtime["factory"]() as db:
        statement = (
            update(model).values(created_at=runtime["clock"]())
            if operation == "update"
            else delete(model)
            if operation == "delete"
            else text(f"TRUNCATE {model.__tablename__} CASCADE")
        )
        with pytest.raises(DBAPIError):
            db.execute(statement)
        db.rollback()


def test_rollback_appends_version_and_retains_old_values(admin, ops_a):
    for version, stage in enumerate(["Approved", "Submitted to HR", "Approved"]):
        frozen = preview(
            admin, {**PS, "required_from_stage": stage}, expected_policy_version=version
        ).json()
        assert publish(admin, frozen).json()["version"] == version + 1
    rows = ops_a.get(f"{ROOT}/ps_code/history").json()
    assert [r["version"] for r in rows] == [3, 2, 1]
    assert [r["values"]["required_from_stage"] for r in rows] == [
        "Approved",
        "Submitted to HR",
        "Approved",
    ]
    assert [r["status"] for r in rows] == ["effective", "superseded", "superseded"]


def test_postgres_publish_race_retains_one_revision(admin, sign_in, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Real writer serialization requires PostgreSQL.")
    other = sign_in("admin")
    first = preview(admin).json()
    second = preview(other, {**PS, "required_from_stage": "Approved"}).json()
    barrier = Barrier(2)

    def write(api, frozen):
        barrier.wait(timeout=10)
        return publish(api, frozen)

    with ThreadPoolExecutor(max_workers=2) as pool:
        one, two = pool.submit(write, admin, first), pool.submit(write, other, second)
        responses = [one.result(), two.result()]
    assert sorted(r.status_code for r in responses) == [200, 409]
    assert counts(runtime) == (0, 0, 1, 1, 1, 1, 1)


def test_payment_evidence_change_invalidates_preview_without_case_version_change(admin, ops_a):
    from test_actual_payment_imports_api import payload

    case = create(ops_a).json()
    frozen = preview(admin, REVIEW).json()
    imported = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=payload()
    )
    assert imported.status_code == 201, imported.text
    assert fetch(ops_a, case["id"])["version"] == case["version"]
    assert publish(admin, frozen).json()["error"]["code"] == "POLICY_PREVIEW_STALE"


def test_financial_receipts_retain_effective_versions_after_new_policy(admin, ops_a, runtime):
    from test_phase3_lifecycle_repairs import action, setup_financial

    from app.modules.cases.financial import _basis_digest

    assert publish(admin, preview(admin).json()).status_code == 200
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    with runtime["factory"]() as db:
        receipt = db.scalar(
            select(CaseFinancialEvent).where(CaseFinancialEvent.kind == "reconciliation_completed")
        )
        assert receipt.snapshot["policy_versions"] == {"ps_code": 1, "review": 0, "late_payment": 0}
        snapshot = receipt.snapshot
        receipt_id = receipt.id
    frozen = preview(
        admin, {**PS, "required_from_stage": "Approved"}, expected_policy_version=1
    ).json()
    assert frozen["impact"]["evaluated_open_cases"] == 0
    assert publish(admin, frozen).status_code == 200
    assert fetch(ops_a, case["id"])["stage"] == "Reconciled"
    with runtime["factory"]() as db:
        assert db.get(CaseFinancialEvent, receipt_id).snapshot == snapshot
    assert _basis_digest(snapshot) == _basis_digest(
        {k: v for k, v in snapshot.items() if k != "policy_versions"}
    )


def test_preview_is_private_to_its_admin_author(admin, ops_a, runtime, sign_in):
    from app.modules.accounts.models import UserCapability

    frozen = preview(admin).json()
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=runtime["users"]["ops-a"], capability="account_admin"))
        db.commit()
    other = sign_in("ops-a")
    assert other.get(ROOT).status_code == 200
    assert other.get(f"{ROOT}/previews/{frozen['id']}").status_code == 404
    assert publish(other, frozen).status_code == 404
    assert preview(other, draft_id=frozen["draft_id"], expected_draft_version=1).status_code == 404


def test_downgrade_cannot_discard_a_frozen_preview(admin, runtime):
    from pathlib import Path

    from alembic.config import Config

    from alembic import command

    frozen = preview(admin).json()
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    with pytest.raises(RuntimeError, match="Retain policy history"):
        with runtime["engine"].begin() as connection:
            config.attributes["connection"] = connection
            command.downgrade(config, "0032_policy_history_protection")
    assert admin.get(f"{ROOT}/previews/{frozen['id']}").json()["id"] == frozen["id"]
