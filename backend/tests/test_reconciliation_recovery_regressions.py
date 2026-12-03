"""Regression coverage for currency, source identity, and operation replay."""

from uuid import uuid4

import pytest
from case_helpers import VALID, create
from test_actual_payment_imports_api import allocate_payment_to_case, calculated_case, payload


def compare(ops, case, calc, source_id, expected_currency="AUD"):
    response = ops.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calc["id"],
            "expected_currency": expected_currency,
            "source_import_id": source_id,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("batch_currency", [None, "USD"])
def test_row_currency_must_be_used_for_effective_allocation(ops_a, runtime, batch_currency):
    case, calc = calculated_case(ops_a, runtime, "review79-currency")
    body = payload(amount="2000.00")
    body["currency"] = batch_currency
    body["rows"][0].update(
        payment_reference=case["payment_id"], payment_reference_type="internal_payment_id"
    )
    imported = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=body
    )
    assert imported.status_code == 201, imported.text
    source = imported.json()
    payment_id = source["rows"][0]["actual_payment"]["id"]
    allocate_payment_to_case(ops_a, payment_id, case["id"], "2000.00")
    ledger = ops_a.get(f"/api/actual-payments/{payment_id}/allocation").json()
    assert ledger["source_currency"] == "AUD" and ledger["allocated"] == "2000.00"
    run = compare(ops_a, case, calc, source["id"])
    print(
        "REPRO currency",
        batch_currency,
        "ledger=",
        ledger["source_currency"],
        "run=",
        {k: run[k] for k in ["actual_currency", "actual_amount", "variance", "match_status"]},
    )
    assert run["actual_currency"] == "AUD"
    assert run["actual_amount"] == "2000.00"
    assert run["variance"] == "0.00"


def test_conflicting_submitted_internal_reference_must_block_zero(ops_a, runtime):
    case, calc = calculated_case(ops_a, runtime, "review79-conflict")
    other_response = create(ops_a, {**VALID, "subject": "Other Test Case"})
    assert other_response.status_code == 201, other_response.text
    other = other_response.json()
    body = payload(amount="2000.00")
    body["rows"][0].update(
        payment_reference=other["payment_id"], payment_reference_type="internal_payment_id"
    )
    first = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=body
    )
    assert first.status_code == 201, first.text
    body["rows"][0]["payment_reference"] = case["payment_id"]
    conflict = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=body
    )
    assert conflict.status_code == 201, conflict.text
    assert conflict.json()["rows"][0]["outcome"] == "conflict"
    run = compare(ops_a, case, calc, conflict.json()["id"])
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    print(
        "REPRO internal conflict run=",
        {k: run[k] for k in ["actual_amount", "variance", "match_status"]},
        "kind=",
        current["snapshot"]["comparison"]["kind"],
    )
    assert run["match_status"] == "ambiguous"
    assert run["variance"] is None


def test_submit_retry_replays_after_draft_has_been_edited(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "review79-retry")
    body = payload(amount="2000.00")
    body["rows"][0].update(
        payment_reference=case["payment_id"], payment_reference_type="internal_payment_id"
    )
    source = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=body
    ).json()
    payment_id = source["rows"][0]["actual_payment"]["id"]
    state = ops_a.get(f"/api/actual-payments/{payment_id}/allocation").json()
    draft_id = str(uuid4())
    fields = {
        "source_token": state["source_token"],
        "allocation_version": state["version"],
        "currency": "AUD",
        "lines": [
            {
                "case_id": case["id"],
                "amount": "1000.00",
                "attribution": "Verified synthetic case attribution",
            }
        ],
        "reason": "Review test allocation",
    }
    saved = ops_a.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={"expected_version": 0, "operation_id": str(uuid4()), "fields": fields},
    )
    assert saved.status_code == 200, saved.text
    operation_id = str(uuid4())
    request = {"expected_draft_version": 1, "operation_id": operation_id}
    submitted = ops_a.post(f"/api/allocation-drafts/{draft_id}/proposals", json=request)
    assert submitted.status_code == 201, submitted.text
    fields["reason"] = "Edited separate working draft after submit"
    saved2 = ops_a.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={"expected_version": 1, "operation_id": str(uuid4()), "fields": fields},
    )
    assert saved2.status_code == 200, saved2.text
    retry = ops_a.post(f"/api/allocation-drafts/{draft_id}/proposals", json=request)
    print("REPRO submit retry", retry.status_code, retry.text)
    assert retry.status_code == 201
    assert retry.json() == submitted.json()
