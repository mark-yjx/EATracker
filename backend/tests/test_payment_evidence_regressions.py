"""Payment identity, source-basis and conflict regressions."""

from copy import deepcopy
from decimal import Decimal

import pytest
from case_helpers import VALID, create
from test_actual_payment_imports_api import allocate_payment_to_case, calculated_case, payload


def source(api, body, key):
    response = api.post("/api/actual-payment-imports", headers={"Idempotency-Key": key}, json=body)
    assert response.status_code == 201, response.text
    return response.json()


def run(api, case, calculation, batch, key):
    response = api.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": key},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": batch["id"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.parametrize("reverse", [False, True])
def test_excluded_row_does_not_prevent_its_own_case_matching(ops_a, runtime, reverse):
    a, ca = calculated_case(ops_a, runtime, "REVIEW-MULTI-CASE")
    b = create(
        ops_a,
        {
            **VALID,
            "subject": "Second obligation",
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
        },
    ).json()
    cb = ops_a.post(
        f"/api/cases/{b['id']}/calculations", json={"expected_version": b["version"]}
    ).json()
    body = payload(amount="2000.00")
    body["rows"][0]["payment_reference"] = a["payment_id"]
    body["rows"][0]["payment_reference_type"] = "internal_payment_id"
    body["rows"].append(
        {
            **body["rows"][0],
            "external_row_id": "second-row",
            "payment_reference": b["payment_id"],
            "payment_reference_type": "internal_payment_id",
        }
    )
    batch = source(ops_a, body, "multi-case-source")
    for row in batch["rows"]:
        if row["actual_payment"] is not None:
            target = a if row["actual_payment"]["payment_reference"] == a["payment_id"] else b
            allocate_payment_to_case(ops_a, row["actual_payment"]["id"], target["id"], "2000.00")
    if reverse:
        a, b, ca, cb = b, a, cb, ca
    run(ops_a, a, ca, batch, "first-case")
    second = run(ops_a, b, cb, batch, "second-case")
    assert second["actual_amount"] == "2000.00", second
    assert Decimal(second["variance"]) == 0, second


def test_duplicate_cannot_relabel_total_pay_as_supplement(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "REVIEW-BASIS")
    body = payload(amount="6000.00")
    body["amount_basis"] = "total_pay"
    body["rows"][0]["payment_reference"] = case["payment_id"]
    body["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source(ops_a, body, "total-pay-source")
    changed = deepcopy(body)
    changed["amount_basis"] = "above_ea_supplement"
    replay = source(ops_a, changed, "basis-changed-source")
    assert replay["rows"][0]["outcome"] == "conflict"
    result = run(ops_a, case, calculation, replay, "basis-relabel")
    assert result["variance"] is None, result


def test_conflicting_source_amount_blocks_definitive_variance(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "REVIEW-CONFLICT")
    body = payload(amount="2000.00")
    body["rows"][0]["payment_reference"] = case["payment_id"]
    body["rows"][0]["payment_reference_type"] = "internal_payment_id"
    source(ops_a, body, "original-source")
    body["rows"][0]["amount"] = "1999.00"
    changed = source(ops_a, body, "corrected-source")
    assert changed["rows"][0]["outcome"] == "conflict"
    result = run(ops_a, case, calculation, changed, "conflicting-run")
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "ambiguous"
    assert snapshot["comparison"]["variance"] is None
    assert result["variance"] is None, result


def test_conflict_for_another_reference_does_not_block_this_case(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "UNRELATED-CONFLICT")
    body = payload(amount="2000.00")
    body["rows"][0]["payment_reference"] = case["payment_id"]
    body["rows"][0]["payment_reference_type"] = "internal_payment_id"
    body["rows"].append(
        {
            **body["rows"][0],
            "external_row_id": "other",
            "payment_reference": "OTHER-CASE",
            "payment_reference_type": "internal_payment_id",
        }
    )
    imported = source(ops_a, body, "first-unrelated")
    allocate_payment_to_case(
        ops_a,
        imported["rows"][0]["actual_payment"]["id"],
        case["id"],
        "2000.00",
    )
    body["rows"][1]["amount"] = "1999.00"
    changed = source(ops_a, body, "second-unrelated")
    result = run(ops_a, case, calculation, changed, "unrelated-run")
    assert Decimal(result["variance"]) == 0
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["kind"] == "equal"
    assert not any(f["id"].endswith("SOURCE_ROW_CONFLICT") for f in snapshot["findings"])


def test_changed_reference_is_not_treated_as_proof_of_missing_payment(ops_a, runtime):
    case, calculation = calculated_case(ops_a, runtime, "REFERENCE-CONFLICT")
    body = payload(amount="2000.00")
    body["rows"][0]["payment_reference"] = "OLD-REFERENCE"
    source(ops_a, body, "old-reference-source")
    body["rows"][0]["payment_reference"] = case["payment_id"]
    body["rows"][0]["payment_reference_type"] = "internal_payment_id"
    changed = source(ops_a, body, "new-reference-source")
    result = run(ops_a, case, calculation, changed, "reference-conflict-run")
    assert result["match_status"] == "ambiguous"
    assert result["variance"] is None
