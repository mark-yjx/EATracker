"""Independent CF-08 baseline checks against real HTTP services and persisted records.

These preserve current financial protections. They do not certify the pending
CF-01..07 UX, assessment or governance extension. See the separate acceptance matrix.
"""

import json
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from case_helpers import fetch
from test_actual_payment_imports_api import calculated_case
from test_payment_workflow_api import confirm, inspect, save, source
from test_phase3_acceptance_comparison import compare
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only

from app.modules.allocations import store
from app.modules.allocations.models import AllocationLedgerEntry
from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditEvent
from app.modules.payments.models import ActualPayment, CaseReconciliationRun

SCENARIOS = json.loads(
    (Path(__file__).parent / "fixtures/cf08/scenarios.json").read_text(encoding="utf-8")
)


@pytest.mark.parametrize("scenario", SCENARIOS["comparison"], ids=lambda row: row["id"])
def test_cf08_comparison_preserves_money_and_unknowns(ops_a, runtime, scenario):
    case, batch, result = compare(ops_a, runtime, **scenario["input"])
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    expected = scenario["variance"]
    if expected is None:
        assert result["variance"] is None
        assert snapshot["comparison"]["variance"] is None
        assert not snapshot["financial_completion_eligible"]
    else:
        assert Decimal(result["variance"]) == Decimal(expected)
        assert Decimal(snapshot["comparison"]["variance"]["amount"]) == Decimal(expected)
    payment = batch["rows"][0]["actual_payment"]
    with runtime["factory"]() as db:
        stored = db.get(ActualPayment, UUID(payment["id"]))
        amount = scenario["input"].get("amount", "2000.01")
        if amount is None:
            assert stored.amount is None
        else:
            assert Decimal(stored.amount) == Decimal(amount)
        # Confirmation now creates an automatic comparison before this explicit
        # legacy comparison. Verify this exact retained result instead of
        # assuming the old workflow always produced one row in total.
        retained = db.get(CaseReconciliationRun, UUID(result["id"]))
        assert retained is not None and retained.case_id == case["id"]
        assert verify_chain(db)[0]
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]
    assert fetch(ops_a, case["id"])["stage"] not in {"Paid", "Reconciled"}


def test_cf08_reads_never_refresh_by_writing_audit(ops_a, runtime, count_rows):
    case, _, _ = compare(ops_a, runtime, amount="2000.00")
    before = count_rows(AuditEvent)
    for _ in range(2):
        for path in (
            f"/api/cases/{case['id']}/reconciliation",
            "/api/cases/attention?include=all",
            "/api/payment-sources?limit=20&offset=0",
        ):
            response = ops_a.get(path)
            assert response.status_code == 200, response.text
    assert count_rows(AuditEvent) == before


def test_cf08_confirm_audit_failure_rolls_back_then_retry_is_exactly_once(
    ops_a, runtime, count_rows, monkeypatch
):
    case, _ = calculated_case(ops_a, runtime, "CF08-AUDIT-ROLLBACK")
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case)
    preview = inspect(ops_a, payment_id, draft)
    assert count_rows(AllocationLedgerEntry) == 0
    before = count_rows(AuditEvent)
    operation = str(uuid4())

    def unavailable(*args, **kwargs):
        raise RuntimeError("CF08 injected audit outage")

    with monkeypatch.context() as context:
        context.setattr(store, "append_event", unavailable)
        with pytest.raises(RuntimeError, match="CF08 injected"):
            confirm(ops_a, payment_id, draft, preview, operation)
    assert count_rows(AllocationLedgerEntry) == 0
    assert count_rows(AuditEvent) == before
    workspace = ops_a.get(f"/api/actual-payments/{payment_id}/workflow/workspace").json()
    assert workspace["allocated"]["amount"] == "0.00"
    assert workspace["draft"]["id"] == draft["id"]
    result, _ = confirm(ops_a, payment_id, draft, preview, operation)
    assert result.status_code == 200, result.text
    after = count_rows(AuditEvent)
    replay, _ = confirm(ops_a, payment_id, draft, preview, operation)
    assert replay.json() == result.json()
    assert count_rows(AllocationLedgerEntry) == 1
    assert count_rows(AuditEvent) == after
    with runtime["factory"]() as db:
        assert verify_chain(db)[0]


def test_cf08_payment_confirmation_cannot_be_bypassed_by_admin_or_foreign_team(
    ops_a, admin, foreign_ops, runtime, count_rows
):
    case, _ = calculated_case(ops_a, runtime, "CF08-API-BYPASS")
    payment_id = source(ops_a, case)
    draft, _ = save(ops_a, payment_id, case)
    preview = inspect(ops_a, payment_id, draft)
    before = count_rows(AuditEvent)
    assert confirm(admin, payment_id, draft, preview)[0].status_code == 403
    assert confirm(foreign_ops, payment_id, draft, preview)[0].status_code == 404
    assert count_rows(AllocationLedgerEntry) == 0
    assert count_rows(AuditEvent) == before
