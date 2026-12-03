from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from decimal import Decimal
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from case_helpers import VALID, create
from conftest import PASSWORD, Api
from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError

from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.calculations.models import CalculationRuleVersion
from app.modules.payments import service as payment_service
from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    CaseReconciliationRun,
    ReconciliationInvestigationEntry,
)


def payload(*, amount="100.00", coverage="complete", row_id="provider-row-1"):
    return {
        "source_name": "synthetic-payments-v1",
        "source_reference": "demo-cycle-2026-10",
        "source_kind": "synthetic",
        "amount_basis": "above_ea_supplement",
        "currency": "AUD",
        "period_start": "2026-10-01",
        "period_end": "2026-10-31",
        "cutoff_at": "2026-10-31T23:59:59Z",
        "coverage_status": coverage,
        "rows": [
            {
                "external_row_id": row_id,
                "payment_reference": "PAY-TEST-001",
                "amount": amount,
                "currency": "AUD",
                "paid_at": "2026-10-20T12:30:00+11:00",
            }
        ],
    }


def calculated_case(ops, runtime, rule_version, *, case_fields=None):
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version=rule_version,
                ea_rate=Decimal("200.0000"),
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        db.commit()
    case = create(
        ops,
        {
            **VALID,
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
            **(case_fields or {}),
        },
    ).json()
    calculation = ops.post(
        f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
    ).json()
    return case, calculation


def allocate_payment_to_case(ops, payment_id, case_id, amount):
    """Use the real draft/proposal/ledger HTTP workflow for test allocations."""
    snapshot = ops.get(f"/api/actual-payments/{payment_id}/allocation")
    assert snapshot.status_code == 200, snapshot.text
    state = snapshot.json()
    draft_id = str(uuid4())
    saved = ops.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "lines": [
                    {
                        "case_id": case_id,
                        "amount": amount,
                        "attribution": f"Synthetic allocation for Case {case_id}",
                    }
                ],
                "reason": "Synthetic test allocation with explicit Case attribution.",
            },
        },
    )
    assert saved.status_code == 200, saved.text
    submitted = ops.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert submitted.status_code == 201, submitted.text
    applied = ops.post(
        f"/api/allocation-proposals/{submitted.json()['resource_id']}/apply",
        json={"expected_event_version": 1, "operation_id": str(uuid4())},
    )
    assert applied.status_code == 200, applied.text


def test_import_persists_source_lineage_and_returns_exact_amount(ops_a, runtime):
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "cycle-001"},
        json=payload(amount="123.4500"),
    )

    assert response.status_code == 201, response.text
    result = response.json()
    assert result["coverage_status"] == "complete"
    assert result["source_reference"] == "demo-cycle-2026-10"
    assert result["created_by_user_id"] == ops_a.user_id
    assert result["rows"][0]["outcome"] == "imported"
    assert result["rows"][0]["actual_payment"]["amount"] == "123.4500"
    assert result["rows"][0]["actual_payment"]["currency"] == "AUD"

    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(ActualPayment)) == 1
        batch = db.scalar(select(ActualPaymentImport))
        assert batch is not None and batch.request_sha256
        audit = db.scalar(
            select(AuditEvent).where(
                AuditEvent.entity_kind == "payment_import",
                AuditEvent.entity_id == str(result["id"]),
            )
        )
        assert audit is not None
        assert audit.after_values["coverage_status"] == "complete"
        assert db.scalar(select(func.count()).select_from(AuditChainEntry)) == 1


def test_import_read_exposes_current_allocation_progress(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "allocation-progress")
    source = payload(amount="100.00")
    source["rows"][0]["payment_reference"] = case["payment_id"]
    source["rows"][0]["payment_reference_type"] = "internal_payment_id"
    created = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": "progress-source"}, json=source
    )
    assert created.status_code == 201, created.text
    row = created.json()["rows"][0]
    assert row["allocation_progress"] == {
        "version": 0,
        "allocated": "0.00",
        "remaining": "100.00",
        "case_ids": [],
        "deprecated_case_ids": [],
    }
    allocate_payment_to_case(ops_a, row["actual_payment"]["id"], case["id"], "60.00")
    refreshed = ops_a.get(f"/api/actual-payment-imports/{created.json()['id']}")
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["rows"][0]["allocation_progress"] == {
        "version": 1,
        "allocated": "60.00",
        "remaining": "40.00",
        "case_ids": [case["id"]],
        "deprecated_case_ids": [],
    }


def test_null_amount_and_unknown_coverage_are_not_coerced_to_zero(ops_a):
    body = payload(amount=None, coverage="unknown")
    body["amount_basis"] = "unknown"
    body["rows"][0]["currency"] = None
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "unknown-001"},
        json=body,
    )

    assert response.status_code == 201, response.text
    result = response.json()
    assert result["coverage_status"] == "unknown"
    assert result["rows"][0]["actual_payment"]["amount"] is None
    assert result["rows"][0]["actual_payment"]["currency"] is None


def test_retries_are_idempotent_and_conflicting_external_row_is_preserved(ops_a, runtime):
    headers = {"Idempotency-Key": "cycle-retry"}
    first = ops_a.post("/api/actual-payment-imports", headers=headers, json=payload())
    retry = ops_a.post("/api/actual-payment-imports", headers=headers, json=payload())
    assert first.status_code == retry.status_code == 201
    assert retry.json() == first.json()

    changed = payload(amount="125.00")
    changed_response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "cycle-correction"},
        json=changed,
    )
    assert changed_response.status_code == 201, changed_response.text
    assert changed_response.json()["rows"][0]["outcome"] == "conflict"
    assert changed_response.json()["rows"][0]["submitted"]["amount"] == "125.00"
    assert changed_response.json()["rows"][0]["actual_payment"]["amount"] == "100.00"
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(ActualPayment)) == 1


def test_reused_idempotency_key_with_different_request_is_conflict(ops_a):
    headers = {"Idempotency-Key": "same-key"}
    first = ops_a.post("/api/actual-payment-imports", headers=headers, json=payload())
    assert first.status_code == 201
    response = ops_a.post(
        "/api/actual-payment-imports", headers=headers, json=payload(amount="101.00")
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "IDEMPOTENCY_KEY_REUSED"


def test_payment_import_read_is_shared_within_team(ops_a, ops_b):
    created = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "team-scoped"},
        json=payload(),
    )
    response = ops_b.get(f"/api/actual-payment-imports/{created.json()['id']}")
    assert response.status_code == 200


def test_payment_import_read_is_hidden_from_another_team(ops_a, runtime):
    with runtime["factory"]() as db:
        foreign_team = OperationsTeam(name="Another synthetic team")
        db.add(foreign_team)
        db.flush()
        foreign_user = User(
            username="ops-other-team",
            display_name="Other Team",
            password_hash=hash_password(PASSWORD),
            active=True,
            operations_team_id=foreign_team.id,
        )
        db.add(foreign_user)
        db.flush()
        db.add(UserCapability(user_id=foreign_user.id, capability="operations"))
        db.commit()
    created = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "private-import"},
        json=payload(),
    )
    other_team_api = Api(runtime["app"], "ops-other-team")
    try:
        response = other_team_api.get(f"/api/actual-payment-imports/{created.json()['id']}")
        assert response.status_code == 404
    finally:
        other_team_api.client.close()


def test_reconciliation_read_and_investigation_are_team_scoped(ops_a, runtime):
    with runtime["factory"]() as db:
        foreign_team = OperationsTeam(name="Reconciliation isolation team")
        db.add(foreign_team)
        db.flush()
        foreign_user = User(
            username="ops-reconciliation-isolation",
            display_name="Other Operations",
            password_hash=hash_password(PASSWORD),
            active=True,
            operations_team_id=foreign_team.id,
        )
        db.add(foreign_user)
        db.flush()
        db.add(UserCapability(user_id=foreign_user.id, capability="operations"))
        db.commit()

    case = create(ops_a).json()
    other_team_api = Api(runtime["app"], "ops-reconciliation-isolation")
    try:
        read = other_team_api.get(f"/api/cases/{case['id']}/reconciliation")
        assert read.status_code == 404
        write = other_team_api.post(
            f"/api/cases/{case['id']}/reconciliation/investigations",
            json={
                "submission_id": "cross-team-investigation",
                "expected_version": 0,
                "run_id": "c85b7ec8-0b45-4cda-9ddb-4a2c9a92e501",
                "run_version": 1,
                "status": "investigating",
                "note": "Should not be visible or stored.",
                "finance_contact": None,
                "evidence_reference": "synthetic-cross-team-attempt",
            },
        )
        assert write.status_code == 404
    finally:
        other_team_api.client.close()


def test_reconciliation_get_is_read_only_and_requires_operations(ops_a, admin, runtime):
    case = create(ops_a).json()
    response = ops_a.get(f"/api/cases/{case['id']}/reconciliation")
    assert response.status_code == 200
    assert response.json()["snapshot"] is None
    assert response.json()["investigation"] == {"version": 0, "entries": []}
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(CaseReconciliationRun)) == 0

    denied = admin.get(f"/api/cases/{case['id']}/reconciliation")
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "FORBIDDEN"


def test_decimal_amount_requires_string_and_paid_at_requires_offset(ops_a):
    bad_amount = payload()
    bad_amount["rows"][0]["amount"] = 100.25
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "bad-amount"},
        json=bad_amount,
    )
    assert response.status_code == 422

    bad_time = payload()
    bad_time["rows"][0]["paid_at"] = "2026-10-20T12:30:00"
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "bad-time"},
        json=bad_time,
    )
    assert response.status_code == 422


def test_source_records_and_import_history_are_append_only(ops_a, runtime):
    created = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "append-only"},
        json=payload(),
    )
    payment_id = UUID(created.json()["rows"][0]["actual_payment"]["id"])
    with runtime["factory"]() as db:
        with pytest.raises(DBAPIError):
            db.execute(
                update(ActualPayment).where(ActualPayment.id == payment_id).values(amount="0")
            )
            db.commit()
        db.rollback()


def test_reconciliation_uses_explicit_basis_coverage_and_preserves_history(
    ops_a, runtime, monkeypatch
):
    with runtime["factory"]() as db:
        rule = CalculationRuleVersion(
            version="EA-RECON-SYNTHETIC",
            ea_rate=Decimal("200.0000"),
            effective_from=date(2026, 1, 1),
            effective_to=date(2026, 12, 31),
            business_validation_status="demonstrator",
            created_at=datetime(2026, 1, 1, tzinfo=UTC),
        )
        db.add(rule)
        db.commit()
    case_response = create(
        ops_a,
        {
            **VALID,
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
        },
    )
    case = case_response.json()
    calculation_response = ops_a.post(
        f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
    )
    assert calculation_response.status_code == 201, calculation_response.text
    calculation = calculation_response.json()
    source_payload = payload(amount="1999.99")
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "recon-source"},
        json=source_payload,
    )
    assert source.status_code == 201, source.text
    payment_id = source.json()["rows"][0]["actual_payment"]["id"]
    allocate_payment_to_case(ops_a, payment_id, case["id"], "1999.99")
    reconciliation_payload = {
        "expected_case_version": case["version"],
        "calculation_result_id": calculation["id"],
        "expected_currency": "AUD",
        "source_import_id": source.json()["id"],
        "reason": "Compare against supplied synthetic payment row.",
    }
    first = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "recon-001"},
        json=reconciliation_payload,
    )
    assert first.status_code == 201, first.text
    result = first.json()
    assert result["expected_basis"] == "above_ea_supplement"
    assert result["expected_amount"] == "2000.00"
    assert result["actual_amount"] == "1999.99"
    assert result["variance_formula"] == "actual_amount_minus_expected_amount-v1"
    assert result["variance"] == "-0.01"
    assert result["comparison_status"] == "comparable"
    assert result["actual_payments"][0]["id"] == payment_id
    assert (
        ops_a.post(
            f"/api/cases/{case['id']}/reconciliation/runs",
            headers={"Idempotency-Key": "recon-001"},
            json=reconciliation_payload,
        ).json()
        == result
    )
    read = ops_a.get(f"/api/cases/{case['id']}/reconciliation")
    assert read.status_code == 200
    snapshot = read.json()["snapshot"]
    assert snapshot["comparison"]["variance"] == {"amount": "-0.01", "currency": "AUD"}
    assert snapshot["expected"] == {
        "amount": {"amount": "2000.00", "currency": "AUD"},
        "basis": "above_ea",
        "calculation_version": calculation["calculation_version"],
        "rule_version": calculation["rule"]["version"],
    }
    assert snapshot["actual"]["basis"] == "above_ea"
    assert snapshot["comparison"]["kind"] == "under"
    assert snapshot["comparison"]["tolerance"] == {"amount": "0", "currency": "AUD"}
    assert snapshot["sources"][0]["allocation"] == "included"
    assert snapshot["data_origin"] == "synthetic"
    assert read.json()["permissions"]["can_record_investigation"] is True
    investigation = {
        "submission_id": "investigation-001",
        "expected_version": 0,
        "run_id": result["id"],
        "run_version": result["run_version"],
        "status": "investigating",
        "note": "Ops contacted the payment team and is checking the shortfall.",
        "finance_contact": None,
        "evidence_reference": "synthetic-email-thread-001",
    }
    first_entry = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations", json=investigation
    )
    assert first_entry.status_code == 201, first_entry.text
    assert first_entry.json()["entries"][0]["submission_id"] == "investigation-001"
    assert first_entry.json()["entries"][0]["actor_name"] == "ops-a"
    assert first_entry.json()["entries"][0]["recorded_at"]
    repeated = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations", json=investigation
    )
    assert repeated.status_code == 201
    assert repeated.json() == first_entry.json()
    changed_submission = {**investigation, "note": "Different text under the same ID."}
    assert (
        ops_a.post(
            f"/api/cases/{case['id']}/reconciliation/investigations", json=changed_submission
        ).status_code
        == 409
    )
    stale_version = {
        **investigation,
        "submission_id": "losing-writer",
        "note": "Concurrent update.",
    }
    stale_response = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations", json=stale_version
    )
    assert stale_response.status_code == 409
    assert stale_response.json()["error"]["code"] == "INVESTIGATION_VERSION_CONFLICT"
    failed_entry = {
        **investigation,
        "submission_id": "rollback-investigation",
        "expected_version": 1,
        "status": "awaiting_finance",
        "finance_contact": "Synthetic contact",
        "note": "This write should roll back with its audit event.",
    }

    def fail_audit(*args, **kwargs):
        raise RuntimeError("synthetic audit failure")

    with monkeypatch.context() as patcher:
        patcher.setattr(payment_service, "append_event", fail_audit)
        with pytest.raises(RuntimeError):
            ops_a.post(f"/api/cases/{case['id']}/reconciliation/investigations", json=failed_entry)
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(ReconciliationInvestigationEntry)) == 1
        assert (
            db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.event_type == "reconciliation.investigation_recorded")
            )
            == 1
        )
    next_entry = {
        **investigation,
        "submission_id": "investigation-002",
        "expected_version": 1,
        "status": "awaiting_finance",
        "finance_contact": "Synthetic contact",
        "note": "Awaiting a response.",
    }
    second_entry = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations", json=next_entry
    )
    assert second_entry.status_code == 201, second_entry.text
    dashboard = ops_a.get("/api/cases/attention?kind=finance_follow_up").json()
    follow_up = next(item for item in dashboard["items"] if item["case_id"] == case["id"])
    assert follow_up["follow_up_contacts"] == [
        {"label": "Investigation contact", "value": "Synthetic contact"}
    ]
    latest_entry = {
        **next_entry,
        "submission_id": "investigation-003",
        "expected_version": 2,
        "status": "awaiting_payment",
        "note": "Payment team confirmed a correction is pending.",
    }
    third_entry = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations", json=latest_entry
    )
    assert third_entry.status_code == 201, third_entry.text
    assert [entry["submission_id"] for entry in third_entry.json()["entries"]] == [
        "investigation-001",
        "investigation-002",
        "investigation-003",
    ]
    assert third_entry.json()["version"] == 3
    read_after_follow_up = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert read_after_follow_up["snapshot"]["comparison"]["variance"]["amount"] == "-0.01"
    assert read_after_follow_up["snapshot"]["findings"]
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == case["stage"]
    replacement = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "recon-002"},
        json=reconciliation_payload,
    )
    assert replacement.status_code == 201, replacement.text
    stale_run_attempt = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/investigations",
        json={
            **latest_entry,
            "submission_id": "stale-run-submission",
            "expected_version": 3,
        },
    )
    assert stale_run_attempt.status_code == 409
    assert stale_run_attempt.json()["error"]["code"] == "RECONCILIATION_RUN_STALE"
    final_state = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    # Allocation now records an automatic comparison before the explicit runs.
    assert final_state["snapshot"]["run_version"] == result["run_version"] + 1
    assert final_state["snapshot"]["comparison"]["variance"]["amount"] == "-0.01"
    assert final_state["investigation"]["version"] == 3
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version="EA-RECON-SYNTHETIC-SUPERSEDING",
                ea_rate=Decimal("210.0000"),
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 10, 21, tzinfo=UTC),
            )
        )
        db.commit()
    stale_snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert stale_snapshot["stale"] is True
    assert any(item["id"] == "RECONCILIATION_STALE" for item in stale_snapshot["findings"])
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(CaseReconciliationRun)) == 3
        assert (
            db.scalar(select(AuditEvent).where(AuditEvent.entity_kind == "reconciliation"))
            is not None
        )


def test_partial_and_ambiguous_reconciliation_never_assert_variance(ops_a, runtime):
    with runtime["factory"]() as db:
        db.add(
            CalculationRuleVersion(
                version="EA-RECON-PARTIAL",
                ea_rate=Decimal("200.0000"),
                effective_from=date(2026, 1, 1),
                effective_to=date(2026, 12, 31),
                business_validation_status="demonstrator",
                created_at=datetime(2026, 1, 1, tzinfo=UTC),
            )
        )
        db.commit()
    case = create(
        ops_a,
        {
            **VALID,
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
        },
    ).json()
    calculation = ops_a.post(
        f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
    ).json()
    source_payload = payload(amount="250.00", coverage="partial")
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "partial-source"},
        json=source_payload,
    ).json()
    allocate_payment_to_case(ops_a, source["rows"][0]["actual_payment"]["id"], case["id"], "250.00")
    base_payload = {
        "expected_case_version": case["version"],
        "calculation_result_id": calculation["id"],
        "expected_currency": "AUD",
        "source_import_id": source["id"],
    }
    partial = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "partial-run"},
        json=base_payload,
    )
    assert partial.status_code == 201, partial.text
    assert partial.json()["actual_amount"] == "250.00"
    assert partial.json()["variance"] is None
    assert partial.json()["comparison_status"] == "review_required"

    ambiguous_source = payload(amount="50.00", coverage="partial", row_id="unreferenced-row")
    ambiguous_source["rows"][0]["payment_reference"] = None
    ambiguous_batch = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "ambiguous-source"},
        json=ambiguous_source,
    ).json()
    ambiguous = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "ambiguous-run"},
        json={**base_payload, "source_import_id": ambiguous_batch["id"]},
    )
    assert ambiguous.status_code == 201, ambiguous.text
    # Known allocations remain visible. Partial coverage prevents a final variance;
    # an unrelated row stays in the global investigation queue, not this Case's evidence.
    assert ambiguous.json()["actual_amount"] == "250.00"
    assert ambiguous.json()["variance"] is None
    ambiguous_payment_id = ambiguous_batch["rows"][0]["actual_payment"]["id"]
    assert ambiguous_payment_id in {item["id"] for item in ambiguous.json()["actual_payments"]}
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    candidate = next(item for item in snapshot["sources"] if item["id"] == ambiguous_payment_id)
    assert candidate["allocation"] == "excluded"
    queue = ops_a.get("/api/payment-batch").json()
    unmatched = next(row for row in queue["payments"] if row["payment_id"] == ambiguous_payment_id)
    assert unmatched["status"] == "unmatched"
    assert unmatched["cases"] == []


@pytest.mark.parametrize(
    "amount,expected_variance", [("2000.00", "0.00"), ("2000.01", "0.01"), ("1999.99", "-0.01")]
)
def test_comparison_handles_equal_over_and_one_cent_without_tolerance(
    ops_a, runtime, amount, expected_variance
):
    # Each boundary uses its own Case. Reusing a Case accumulates real installments.
    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-BOUNDARIES")
    index = 1
    source_payload = payload(amount=amount, row_id=f"boundary-{index}")
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": f"boundary-import-{index}"},
        json=source_payload,
    ).json()
    allocate_payment_to_case(ops_a, source["rows"][0]["actual_payment"]["id"], case["id"], amount)
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": f"boundary-run-{index}"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": source["id"],
        },
    )
    assert run.status_code == 201, run.text
    assert run.json()["variance"] == expected_variance


def test_complete_empty_above_ea_source_proves_zero_actual(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-ZERO")
    source_payload = payload(coverage="complete")
    source_payload["rows"] = []
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "empty-complete-import"},
        json=source_payload,
    )
    assert source.status_code == 201, source.text
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "empty-complete-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": source.json()["id"],
        },
    )
    assert run.status_code == 201, run.text
    assert run.json()["actual_amount"] == "0"
    assert run.json()["actual_currency"] == "AUD"
    assert run.json()["variance"] == "-2000.00"
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "missing"
    assert snapshot["comparison"]["variance"] == {"amount": "-2000.00", "currency": "AUD"}
    assert any(item["id"] == "NO_PAYMENT_MATCH" for item in snapshot["findings"])


def test_wrong_basis_is_visible_but_never_compared(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-WRONG-BASIS")
    source_payload = payload(amount="600.00")
    source_payload["amount_basis"] = "total_pay"
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "wrong-basis-import"},
        json=source_payload,
    ).json()
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "wrong-basis-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": source["id"],
        },
    )
    assert run.status_code == 201, run.text
    assert run.json()["actual_amount"] is None
    assert run.json()["actual_basis"] == "total_pay"
    assert run.json()["variance"] is None
    assert run.json()["comparison_status"] == "not_comparable"


def test_currency_mismatch_retains_actual_but_withholds_variance(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-CURRENCY")
    source_payload = payload(amount="2000.00")
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "currency-mismatch-source"},
        json=source_payload,
    )
    assert source.status_code == 201, source.text
    allocate_payment_to_case(
        ops_a,
        source.json()["rows"][0]["actual_payment"]["id"],
        case["id"],
        "2000.00",
    )
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "currency-mismatch-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "USD",
            "source_import_id": source.json()["id"],
        },
    )
    assert run.status_code == 201, run.text
    assert run.json()["actual_amount"] == "2000.00"
    assert run.json()["actual_currency"] == "AUD"
    assert run.json()["variance"] is None
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["actual"]["amount"] == {"amount": "2000.00", "currency": "AUD"}
    assert snapshot["comparison"]["variance"] is None
    assert any(item["id"] == "CURRENCY_NOT_COMPARABLE" for item in snapshot["findings"])


def test_unknown_amount_stays_null_and_multiple_instalments_deduplicate(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-UNKNOWN-MULTI")
    unknown_payload = payload(amount=None)
    unknown_payload["rows"][0]["payment_reference"] = case["payment_id"]
    unknown_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    unknown_source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "unknown-amount-source"},
        json=unknown_payload,
    ).json()
    unknown_run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "unknown-amount-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": unknown_source["id"],
        },
    )
    assert unknown_run.status_code == 201, unknown_run.text
    assert unknown_run.json()["actual_amount"] is None
    assert unknown_run.json()["variance"] is None

    multi = payload(amount="1000.00", row_id="instalment-1")
    multi["rows"][0]["payment_reference"] = case["payment_id"]
    multi["rows"][0]["payment_reference_type"] = "internal_payment_id"
    multi["rows"].append({**multi["rows"][0]})  # same external identity: count once
    multi["rows"].append(
        {
            **multi["rows"][0],
            "external_row_id": "instalment-2",
            "amount": "1000.01",
        }
    )
    multi_source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "multiple-instalment-source"},
        json=multi,
    ).json()
    allocated_payment_ids = set()
    for imported_row in multi_source["rows"]:
        if imported_row["actual_payment"] is not None:
            payment_id = imported_row["actual_payment"]["id"]
            if payment_id in allocated_payment_ids:
                continue
            allocated_payment_ids.add(payment_id)
            allocate_payment_to_case(
                ops_a,
                payment_id,
                case["id"],
                imported_row["actual_payment"]["amount"],
            )
    multi_run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "multiple-instalment-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": multi_source["id"],
        },
    )
    assert multi_run.status_code == 201, multi_run.text
    assert multi_run.json()["actual_amount"] == "2000.01"
    # The earlier explicitly associated unknown payment remains unresolved;
    # a later selected delivery cannot silently remove it from the obligation.
    assert multi_run.json()["variance"] is None
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "ambiguous"
    assert len(snapshot["sources"]) == 3
    assert sum(row["allocation"] == "included" for row in snapshot["sources"]) == 2
    assert any(item["id"] == "DUPLICATE_SOURCE_ROWS_DEDUPED" for item in snapshot["findings"])


def test_external_reference_without_confirmed_case_mapping_stays_candidate(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "EXTERNAL-CANDIDATE")
    source_payload = payload(amount="2000.00")
    source_payload["rows"][0]["payment_reference"] = "OBLIGATION-NOT-MAPPED"
    source_payload["rows"][0]["payment_reference_type"] = "external_obligation"
    imported = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "external-unmapped"},
        json=source_payload,
    )
    assert imported.status_code == 201, imported.text
    run = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "external-unmapped-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": imported.json()["id"],
        },
    )
    assert run.status_code == 201, run.text
    assert run.json()["actual_amount"] is None
    assert run.json()["match_status"] == "ambiguous"
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["sources"][0]["allocation"] == "candidate"
    assert "no unique Case mapping" in snapshot["sources"][0]["explanation"]


def test_concurrent_investigation_writes_allow_only_one_version_zero_writer(ops_a, ops_b, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Concurrent investigation locking is verified against PostgreSQL.")

    case, calculation = calculated_case(ops_a, runtime, "EA-RECON-CONCURRENT-WRITE")
    source_payload = payload(amount="2000.00")
    source_payload["rows"][0]["payment_reference"] = case["payment_id"]
    source_payload["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "concurrent-investigation-source"},
        json=source_payload,
    )
    assert source.status_code == 201, source.text
    run_response = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "concurrent-investigation-run"},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": source.json()["id"],
        },
    )
    assert run_response.status_code == 201, run_response.text
    run = run_response.json()
    barrier = Barrier(2)

    def submit(api, submission_id):
        barrier.wait(timeout=5)
        return api.post(
            f"/api/cases/{case['id']}/reconciliation/investigations",
            json={
                "submission_id": submission_id,
                "expected_version": 0,
                "run_id": run["id"],
                "run_version": run["run_version"],
                "status": "investigating",
                "note": f"Concurrent synthetic submission {submission_id}.",
                "finance_contact": None,
                "evidence_reference": f"evidence-{submission_id}",
            },
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(
            pool.map(
                lambda args: submit(*args),
                [(ops_a, "concurrent-a"), (ops_b, "concurrent-b")],
            )
        )

    assert sorted(response.status_code for response in responses) == [201, 409]
    conflict = next(response for response in responses if response.status_code == 409)
    assert conflict.json()["error"]["code"] == "INVESTIGATION_VERSION_CONFLICT"
    history = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["investigation"]
    assert history["version"] == 1
    assert len(history["entries"]) == 1
