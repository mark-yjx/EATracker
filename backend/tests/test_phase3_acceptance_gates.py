"""Opt-in delivery gates: expected business behavior, including known missing features.

Run PHASE3_CHECK_DELIVERY=1 to expose blockers; these are never acceptance passes when skipped.
Do not weaken these assertions to make an incomplete feature baseline green.
"""

import os

import pytest
from case_helpers import MINIMAL, create
from test_phase3_acceptance_extended import advance_to_processing
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only


@pytest.fixture(autouse=True)
def complete_delivery_mode():
    if os.environ.get("PHASE3_CHECK_DELIVERY") != "1":
        pytest.skip("Full delivery gates run in the explicit Phase 3 acceptance job")


def test_a04_equal_money_with_missing_source_project_cannot_be_financially_complete(ops_a, runtime):
    from decimal import Decimal

    from test_phase3_acceptance_comparison import compare

    case, _, compared = compare(ops_a, runtime, amount="2000.00", project="SYN-EXPECTED-PROJECT")
    assert Decimal(compared["variance"]) == 0
    snapshot = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert snapshot["financial_completion_eligible"] is False, (
        "A04: money agrees but the source has no project/Chartfield evidence matching "
        "SYN-EXPECTED-PROJECT; identity remains unresolved and completion must be blocked"
    )


def test_a18_no_evidence_cannot_mark_obligation_paid(ops_a):
    case = advance_to_processing(ops_a, create(ops_a, MINIMAL).json())
    response = ops_a.patch(
        f"/api/cases/{case['id']}",
        json={
            "expected_version": case["version"],
            "stage": "Paid",
        },
    )
    assert response.status_code in {409, 422}, (
        "A18/R20: an obligation without actual-payment evidence must not become Paid; "
        f"observed HTTP {response.status_code}"
    )
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Payroll Processing"


def test_a19_a20_evidenced_completion_and_reopen_contract_is_delivered(runtime):
    paths = runtime["app"].openapi()["paths"]
    for path in (
        "/api/cases/{case_id}/payment-completion",
        "/api/cases/{case_id}/reconciliation-completion",
    ):
        assert path in paths and "post" in paths[path], (
            "A19/A20: package 03's documented completion contract is not published: "
            + path
            + ". If owners agree a different contract, update this gate "
            "and add the full behavior tests."
        )


def test_a21_a24_retained_payment_source_work_queue_is_delivered(ops_a):
    response = ops_a.get("/api/payment-sources?limit=20&offset=0")
    assert response.status_code == 200, (
        "A21/A24: package 05's production source queue requires a real backend; "
        f"observed HTTP {response.status_code}"
    )
    assert isinstance(response.json().get("items"), list)


def test_a28_real_detail_advertises_connected_financial_workflow(ops_a, runtime):
    from test_phase3_acceptance_comparison import compare

    # A workspace is payment-specific: create and allocate retained evidence
    # before requiring its advertisement, then follow the advertised real route.
    case, imported, _ = compare(ops_a, runtime, amount="2000.00")
    response = ops_a.get(f"/api/cases/{case['id']}/reconciliation")
    assert response.status_code == 200, response.text
    workflow = response.json().get("workflow")
    assert workflow and workflow.get("version") == "phase3-v1", (
        "A28/R09: package 04's financial controls require package 02 to publish the agreed "
        "workflow adapter. A mocked component preview is not live financial acceptance."
    )
    payment_id = imported["rows"][0]["actual_payment"]["id"]
    assert workflow["workspace"] == f"/api/actual-payments/{payment_id}/workflow/workspace"
    workspace = ops_a.get(workflow["workspace"])
    assert workspace.status_code == 200, workspace.text
    assert workspace.json()["payment_id"] == payment_id
    assert workspace.json()["allocated"] == {"amount": "2000.00", "currency": "AUD"}
