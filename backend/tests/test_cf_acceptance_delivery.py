"""Independent CF integration checks; real-browser and deployment gates remain separate."""

import os

import pytest
from case_helpers import create, fetch
from test_actual_payment_imports_api import calculated_case
from test_payment_workflow_api import confirm, inspect, source
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only
from test_phase3_lifecycle_repairs import processing
from test_routine_payment_commands import routine_draft

from app.modules.allocations.models import AllocationLedgerEntry
from app.modules.audit.models import AuditEvent
from app.modules.payments.models import CaseReconciliationRun


@pytest.fixture(autouse=True)
def delivery_mode():
    if os.environ.get("CF08_CHECK_DELIVERY") != "1":
        pytest.skip("CF delivery gate: opt in with CF08_CHECK_DELIVERY=1")


def test_cf03_unrelated_source_cannot_supply_routine_attribution(ops_a, runtime, count_rows):
    first, _ = calculated_case(ops_a, runtime, "CF08-SOURCE-ISOLATION")
    payment = source(ops_a, first)
    other = create(ops_a).json()
    before = count_rows(AuditEvent)
    denied, _ = routine_draft(ops_a, payment, other)
    assert denied.status_code == 422, denied.text
    assert denied.json()["error"]["code"] == "ATTRIBUTION_EVIDENCE_REQUIRED"
    assert count_rows(AllocationLedgerEntry) == 0
    assert count_rows(AuditEvent) == before
    # A global candidate list is allowed. Only the actual browser selection
    # can establish CF-02 AC4; an advertised legacy API route cannot disprove it.


def test_cf01_cf03_preview_then_confirm_refreshes_once_without_narrative(
    ops_a, runtime, count_rows
):
    case, _ = calculated_case(
        ops_a, runtime, "CF08-ROUTINE", case_fields={"business_reference": None}
    )
    payment = source(ops_a, case)
    saved, _ = routine_draft(ops_a, payment, case)
    assert saved.status_code == 200, saved.text
    draft = saved.json()
    preview = inspect(ops_a, payment, draft)
    assert preview["can_confirm"]
    assert count_rows(AllocationLedgerEntry) == 0
    confirmed, body = confirm(ops_a, payment, draft, preview)
    assert confirmed.status_code == 200, confirmed.text
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert current["assessment"]["state"] == "no_open_exception"
    assert current["assessment"]["actual"]["amount"] == "2000.00"
    assert current["assessment"]["variance"]["amount"] == "0.00"
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]
    before = (count_rows(CaseReconciliationRun), count_rows(AuditEvent))
    assert (
        confirm(ops_a, payment, draft, preview, body["operation_id"])[0].json() == confirmed.json()
    )
    assert count_rows(AllocationLedgerEntry) == 1
    assert (count_rows(CaseReconciliationRun), count_rows(AuditEvent)) == before
    queue = ops_a.get("/api/payment-sources?view=all").json()
    entry = next(item for item in queue["items"] if item["id"] == payment)
    linked = next(item for item in entry["cases"] if item["case_id"] == case["id"])
    assert linked["assessment"] == current["assessment"]


def test_cf01_uncompared_is_pending_and_read_only(ops_a, count_rows):
    case = processing(ops_a, create(ops_a).json())
    before = count_rows(AuditEvent)
    for _ in range(2):
        response = ops_a.get(f"/api/cases/{case['id']}/reconciliation")
        assert response.status_code == 200, response.text
        state = response.json()["assessment"]
        assert state["state"] == "pending_verification"
        assert state["freshness"] == "not_compared"
        assert state["actual"] is None and state["variance"] is None
    assert count_rows(AuditEvent) == before
