"""Cross-module calculation/payment/policy checks against requirement invariants.

These verify the existing comparison path, not the final allocation-backed workflow.
"""

from decimal import Decimal
from uuid import uuid4

import pytest
from test_actual_payment_imports_api import calculated_case, payload
from test_phase3_acceptance_intake import import_payments
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only


def compare(
    ops,
    runtime,
    *,
    amount="2000.01",
    basis="above_ea_supplement",
    coverage="complete",
    currency="AUD",
    project=None,
):
    # These monetary scenarios use the legacy source, which cannot carry SOW evidence.
    # Do not inherit VALID's known SOW and accidentally create an identity evidence gap.
    # An explicit project below remains a deliberate missing-project gate scenario.
    case, calculation = calculated_case(
        ops,
        runtime,
        "PHASE3-COMPARISON-SYNTHETIC",
        case_fields={"business_reference": None},
    )
    if project is not None:
        updated = ops.patch(
            f"/api/cases/{case['id']}",
            json={
                "expected_version": case["version"],
                "chartfield": project,
            },
        )
        assert updated.status_code == 200, updated.text
        case = updated.json()
        recalculated = ops.post(
            f"/api/cases/{case['id']}/calculations",
            json={
                "expected_version": case["version"],
            },
        )
        assert recalculated.status_code == 201, recalculated.text
        calculation = recalculated.json()
    source = payload(amount=amount, coverage=coverage)
    source["amount_basis"] = basis
    source["currency"] = currency
    source["rows"][0]["currency"] = currency
    # Existing legacy route consumes the explicit generated internal Payment ID.
    # This does not certify external-reference matching in the Phase 3 intake adapter.
    source["rows"][0]["payment_reference"] = case["payment_id"]
    ledger_api = "/api/actual-payments/{payment_id}/allocation" in runtime["app"].openapi()["paths"]
    if ledger_api:
        source["rows"][0]["payment_reference_type"] = "internal_payment_id"
    imported = import_payments(ops, source, str(uuid4()))
    if ledger_api and basis == "above_ea_supplement" and currency == "AUD" and amount is not None:
        payment_id = imported["rows"][0]["actual_payment"]["id"]
        state = ops.get(f"/api/actual-payments/{payment_id}/allocation").json()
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
                    "reason": "Explicit synthetic comparison attribution",
                    "lines": [
                        {
                            "case_id": case["id"],
                            "amount": amount,
                            "attribution": "Synthetic saved calculation obligation",
                        }
                    ],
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
    response = ops.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": imported["id"],
            "reason": "Synthetic Phase 3 cross-module acceptance",
        },
    )
    assert response.status_code == 201, response.text
    return case, imported, response.json()


@pytest.mark.parametrize(
    "changes",
    [{"basis": "total_pay"}, {"currency": "USD"}, {"coverage": "partial"}, {"amount": None}],
    ids=["different-basis", "different-currency", "partial-coverage", "unknown-amount"],
)
def test_a05_noncomparable_inputs_never_become_authoritative_variance(ops_a, runtime, changes):
    case, imported, result = compare(ops_a, runtime, **changes)
    assert result["variance"] is None
    assert result["comparison_status"] != "equal"
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["comparison"]["variance"] is None
    actual = imported["rows"][0]["actual_payment"]["amount"]
    if changes.get("amount", "known") is None:
        assert actual is None
    else:
        assert Decimal(actual) == Decimal("2000.01")


@pytest.mark.parametrize(
    "boundary,requires_review",
    [
        ("greater_than", False),
        ("greater_than_or_equal", True),
    ],
)
def test_a06_a26_one_cent_stays_visible_across_policy_configuration(
    ops_a, admin, runtime, boundary, requires_review
):
    case, imported, comparison = compare(ops_a, runtime)
    assert Decimal(comparison["variance"]) == Decimal("0.01")
    url = f"/api/cases/{case['id']}/review-evaluation"
    pending = ops_a.get(url)
    assert pending.status_code == 200
    assert pending.json()["decision"] == "pending_confirmation"
    assert pending.json()["independent_reviewer"] is True
    before = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    response = admin.put(
        "/api/review-policy/confirmation",
        json={
            "expected_version": 0,
            "submission_id": str(uuid4()),
            "amount_basis": "absolute_variance",
            "currency": "AUD",
            "threshold": "0.01",
            "boundary": boundary,
            "confirmation_reference": "Synthetic acceptance policy, not client approval",
            "reason": "Exercise strict and inclusive comparator boundaries in a test environment",
        },
    )
    assert response.status_code == 200, response.text
    evaluation = ops_a.get(url).json()
    assert evaluation["decision"] == ("required" if requires_review else "not_required")
    assert evaluation["independent_reviewer"] is requires_review
    after = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert after["comparison"]["variance"] == before["comparison"]["variance"]
    assert after["findings"] == before["findings"]
    retained = ops_a.get(f"/api/actual-payment-imports/{imported['id']}").json()
    assert retained["rows"][0]["actual_payment"] == imported["rows"][0]["actual_payment"]
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] not in {"Paid", "Reconciled"}
