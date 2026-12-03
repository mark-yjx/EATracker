"""A12/A30 source adjudication uses immutable deliveries and exact affected Cases."""

from uuid import UUID, uuid4

from case_helpers import VALID, create
from sqlalchemy import select
from test_payment_intake import confirm, csv_bytes, ok, preview
from test_phase3_acceptance_workflow import apply, propose
from test_phase3_lifecycle_repairs import action, correction, grant_supervisor, setup_financial

from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment, PaymentSourceReview
from app.modules.payments.projections import referenced_payments


def source_api(api, payment_id):
    response = api.get(f"/api/actual-payments/{payment_id}/source-review")
    assert response.status_code == 200, response.text
    return response.json()


def conflict(api, case, *, amount="2100.00", chartfield="CF-CORRECTED"):
    batch = ok(
        preview(
            api,
            csv_bytes(
                f"TX-{case['id']},,{amount},AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,{chartfield}",
                header=(
                    "Transaction ID,Payment Reference,Amount,Currency,Payment Date,"
                    "Payment Completion,Internal Payment ID,SOW Reference,Chartfield"
                ),
            ),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    assert batch["rows"][0]["status"] == "source_conflict"
    return ok(confirm(api, batch, rows=[batch["rows"][0]["row_id"]]), 200)


def submit(api, payment_id):
    state = source_api(api, payment_id)
    row = next(row for row in state["rows"] if row["outcome"] == "conflict")
    response = api.post(
        f"/api/actual-payments/{payment_id}/source-review/proposals",
        json={
            "operation_id": str(uuid4()),
            "row_id": row["id"],
            "source_token": state["source_token"],
            "allocation_version": state["allocation_version"],
            "reason": "Verified replacement delivery with preserved original.",
        },
    )
    assert response.status_code == 200, response.text
    return source_api(api, payment_id)["proposals"][-1]


def decision(api, payment_id, proposal, **extra):
    return api.post(
        f"/api/actual-payments/{payment_id}/source-review/decisions",
        json={
            "operation_id": str(uuid4()),
            "proposal_id": proposal["id"],
            "expected_version": proposal["version"],
            "decision": "approve",
            "reason": "Independently verified retained replacement source.",
            **extra,
        },
    )


def test_a12_a30_approved_source_replaces_projection_not_original_and_revalidates_ledger(
    ops_a, ops_b, runtime
):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    other = create(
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
        f"/api/cases/{other['id']}/calculations", json={"expected_version": other["version"]}
    ).json()
    other, other_payment, _, _ = setup_financial(ops_a, runtime, prepared=(other, calculation))
    assert (
        action(ops_a, other["id"], "payment-completion", evidence_ids=[other_payment]).status_code
        == 200
    )
    completed = action(ops_a, other["id"], "reconciliation-completion")
    assert completed.status_code == 200, completed.text
    original = source_api(ops_a, payment_id)["effective"]
    conflict(ops_a, case)
    proposal = submit(ops_a, payment_id)
    assert decision(ops_a, payment_id, proposal).status_code == 403
    key = str(uuid4())
    result = decision(ops_b, payment_id, proposal, operation_id=key)
    assert result.status_code == 200, result.text
    assert decision(ops_b, payment_id, proposal, operation_id=key).status_code == 200
    state = source_api(ops_a, payment_id)
    assert state["issues"] == []
    assert {item["id"] for item in state["affected_cases"]} == {case["id"]}
    assert ops_a.get(f"/api/cases/{other['id']}").json()["stage"] == "Reconciled"
    with runtime["factory"]() as db:
        own = referenced_payments(db, db.get(Case, other["id"]))
        assert {str(item.id) for item in own} == {other_payment}
    assert state["effective"]["amount"] == "2100.00"
    assert state["effective"]["business"]["chartfield"] == "CF-CORRECTED"
    with runtime["factory"]() as db:
        assert db.get(ActualPayment, UUID(payment_id)).source_payload == original
        assert len(list(db.scalars(select(PaymentSourceReview)))) == 2
    # Unchanged allocation amounts can be explicitly revalidated on the new source.
    _, allocation = propose(ops_a, payment_id, {case["id"]: "2000.00"})
    applied = apply(ops_b, allocation)
    assert applied.status_code == 200, applied.text
    balance = ops_a.get(f"/api/actual-payments/{payment_id}/allocation").json()
    assert balance["allocated"] == "2000.00" and balance["remaining"] == "100.00"
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Paid"
    # Repeated reviewed content is not a new conflict or a new source version.
    token = state["source_token"]
    repeated = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-{case['id']},,{2100:.2f},AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014,CF-CORRECTED",
                header=(
                    "Transaction ID,Payment Reference,Amount,Currency,Payment Date,"
                    "Payment Completion,Internal Payment ID,SOW Reference,Chartfield"
                ),
            ),
            name="renamed.csv",
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    assert repeated["rows"][0]["status"] == "repeat"
    ok(confirm(ops_a, repeated), 200)
    assert source_api(ops_a, payment_id)["source_token"] == token


def test_a12_source_reject_preserves_conflict_and_underfunded_approval_rolls_back(
    ops_a, ops_b, foreign_ops, admin, runtime
):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    conflict(ops_a, case, amount="1900.00")
    proposal = submit(ops_a, payment_id)
    assert foreign_ops.get(f"/api/actual-payments/{payment_id}/source-review").status_code == 404
    assert admin.get(f"/api/actual-payments/{payment_id}/source-review").status_code == 403
    response = decision(ops_b, payment_id, proposal)
    assert response.status_code == 409, response.text
    assert source_api(ops_a, payment_id)["proposals"][-1]["status"] == "pending"
    assert decision(ops_b, payment_id, proposal, decision="reject").status_code == 200
    assert source_api(ops_a, payment_id)["effective"]["amount"] == "2000.00"
    assert "source_conflict" in source_api(ops_a, payment_id)["issues"]


def test_a12_source_changes_make_fixed_proposal_stale(ops_a, ops_b, runtime):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    conflict(ops_a, case)
    proposal = submit(ops_a, payment_id)
    conflict(ops_a, case, amount="2200.00")
    response = decision(ops_b, payment_id, proposal)
    assert response.status_code == 409 and response.json()["error"]["code"] == "SOURCE_CHANGED"


def test_a12_material_editor_of_rejected_delivery_cannot_approve_original_selection(
    ops_a, ops_b, runtime
):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    conflict(ops_b, case)
    state = source_api(ops_a, payment_id)
    original = next(row for row in state["rows"] if row["outcome"] == "imported")
    result = ops_a.post(
        f"/api/actual-payments/{payment_id}/source-review/proposals",
        json={
            "operation_id": str(uuid4()),
            "row_id": original["id"],
            "source_token": state["source_token"],
            "allocation_version": state["allocation_version"],
            "reason": "Verify original evidence instead of the later conflicting delivery.",
        },
    )
    assert result.status_code == 200, result.text
    proposal = source_api(ops_b, payment_id)["proposals"][-1]
    assert proposal["can_review"] is False
    assert decision(ops_b, payment_id, proposal).status_code == 403


def test_a30_unchanged_source_selection_cannot_reopen_completed_case(ops_a, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    state = source_api(ops_a, payment_id)
    result = ops_a.post(
        f"/api/actual-payments/{payment_id}/source-review/proposals",
        json={
            "operation_id": str(uuid4()),
            "row_id": state["rows"][0]["id"],
            "source_token": state["source_token"],
            "allocation_version": state["allocation_version"],
            "reason": "Unchanged evidence reviewed again.",
        },
    )
    assert result.status_code == 422 and result.json()["error"]["code"] == "SOURCE_NO_CHANGE"
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Reconciled"


def test_a13_a15_changed_coverage_releases_stale_fixed_proposal_for_linked_revision(
    ops_a, ops_b, runtime
):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    submitted = correction(ops_a, payment_id, case["id"])
    assert submitted.status_code == 201, submitted.text
    proposal_id = submitted.json()["resource_id"]
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-{case['id']},,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014",
                header=(
                    "Transaction ID,Payment Reference,Amount,Currency,Payment Date,"
                    "Payment Completion,Internal Payment ID,SOW Reference"
                ),
            ),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-07T00:00:00Z",
        )
    )
    assert batch["rows"][0]["status"] == "repeat"
    ok(confirm(ops_a, batch), 200)
    retained = ops_a.get(f"/api/allocation-proposals/{proposal_id}").json()
    assert retained["status"] == "needs_update"
    revision = correction(ops_a, payment_id, case["id"], based_on=proposal_id)
    assert revision.status_code == 201, revision.text
    assert revision.json()["resource_id"] != proposal_id
    assert (
        ops_a.get(f"/api/actual-payments/{payment_id}/allocation").json()["allocated"] == "2000.00"
    )
