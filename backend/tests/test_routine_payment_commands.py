"""Routine choices remove prose only when retained evidence supports the action."""

from uuid import uuid4

import pytest
from case_helpers import create, fetch
from sqlalchemy import select
from test_actual_payment_imports_api import calculated_case
from test_payment_workflow_api import confirm, inspect, source
from test_phase3_lifecycle_repairs import setup_financial

from app.modules.cases.models import CaseFinancialEvent
from app.modules.payments import routine_commands


def routine_draft(ops, payment, case, **changes):
    base = f"/api/actual-payments/{payment}/workflow"
    workspace = ops.get(base + "/workspace").json()
    body = {
        "operation_id": str(uuid4()),
        "expected_draft_version": 0,
        "source_version": workspace["source_version"],
        "allocation_version": workspace["allocation_version"],
        "action_code": "allocate_payment",
        "lines": [
            {"case_id": case["id"], "amount": "2000.00", "attribution_code": "source_identifier"}
        ],
        **changes,
    }
    return ops.put(base + "/draft", json=body), body


def test_source_backed_choice_needs_no_invented_note_or_manual_comparison(ops_a, runtime):
    case, _ = calculated_case(ops_a, runtime, "routine", case_fields={"business_reference": None})
    payment = source(ops_a, case)
    saved, body = routine_draft(ops_a, payment, case)
    assert saved.status_code == 200, saved.text
    draft = saved.json()
    assert "Source identifiers match" in draft["lines"][0]["attribution"]
    assert case["payment_id"] in draft["lines"][0]["attribution"]
    assert "Allocate retained payment evidence" in draft["reason"]
    assert ops_a.put(f"/api/actual-payments/{payment}/workflow/draft", json=body).json() == draft
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    result = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
    assert result["assessment"]["state"] == "no_open_exception"
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]


def test_source_choice_does_not_infer_unrelated_or_conflicting_attribution(ops_a):
    case = create(ops_a).json()
    unrelated = create(ops_a).json()
    payment = source(ops_a, case)
    denied, _ = routine_draft(ops_a, payment, unrelated)
    assert (
        denied.status_code == 422
        and denied.json()["error"]["code"] == "ATTRIBUTION_EVIDENCE_REQUIRED"
    )
    # Matching internal identity alone does not corroborate the Case's known SOW.
    missing_sow, _ = routine_draft(ops_a, payment, case)
    assert missing_sow.status_code == 422


def test_correction_still_requires_explanation_and_does_not_change_ledger(ops_a, runtime):
    case, _ = calculated_case(
        ops_a, runtime, "correction", case_fields={"business_reference": None}
    )
    payment = source(ops_a, case)
    saved, _ = routine_draft(ops_a, payment, case)
    draft = saved.json()
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    denied, _ = routine_draft(
        ops_a,
        payment,
        case,
        lines=[
            {
                "case_id": case["id"],
                "amount": "1999.99",
                "attribution_code": "source_identifier",
            }
        ],
    )
    assert (
        denied.status_code == 422 and denied.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    )
    carried, _ = routine_draft(
        ops_a,
        payment,
        case,
        reason=draft["reason"],
        lines=[
            {"case_id": case["id"], "amount": "1999.99", "attribution_code": "source_identifier"}
        ],
    )
    assert carried.status_code == 422
    assert ops_a.get(f"/api/actual-payments/{payment}/allocation").json()["allocated"] == "2000.00"


def test_completion_without_note_keeps_explicit_evidence_and_reopen_reason(ops_a, runtime):
    case, payment, _, _ = setup_financial(ops_a, runtime)
    current = fetch(ops_a, case["id"])
    body = {
        "operation_id": str(uuid4()),
        "expected_version": current["version"],
        "evidence_ids": [payment],
        "action_code": "record_final_payment",
    }
    paid = ops_a.post(f"/api/cases/{case['id']}/payment-completion", json=body)
    assert paid.status_code == 200, paid.text
    assert (
        ops_a.post(f"/api/cases/{case['id']}/payment-completion", json=body).json() == paid.json()
    )
    current = fetch(ops_a, case["id"])
    completed = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation-completion",
        json={
            "operation_id": str(uuid4()),
            "expected_version": current["version"],
            "action_code": "complete_reconciliation",
        },
    )
    assert completed.status_code == 200, completed.text
    current = fetch(ops_a, case["id"])
    reopen = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation-reopen",
        json={
            "operation_id": str(uuid4()),
            "expected_version": current["version"],
        },
    )
    assert reopen.status_code == 422
    with runtime["factory"]() as db:
        events = db.scalars(
            select(CaseFinancialEvent).where(CaseFinancialEvent.case_id == case["id"])
        ).all()
        assert any(
            e.kind == "payment_confirmed"
            and e.reason == "Final payment recorded with selected retained evidence."
            for e in events
        )
        assert any(
            e.kind == "reconciliation_completed"
            and e.reason == "Reconciliation completed against current retained evidence."
            for e in events
        )


def test_omitting_note_does_not_bypass_missing_final_evidence(ops_a):
    case = create(ops_a).json()
    response = ops_a.post(
        f"/api/cases/{case['id']}/payment-completion",
        json={
            "operation_id": str(uuid4()),
            "expected_version": case["version"],
            "evidence_ids": [],
        },
    )
    assert response.status_code == 422


@pytest.mark.parametrize("shape", ["omitted", "null"])
def test_correction_without_action_code_still_requires_a_fresh_explanation(ops_a, runtime, shape):
    """Review of b7db200: older clients omit action_code or send null. Whether the
    draft changes a retained allocation comes from the ledger, not from the code."""
    case, _ = calculated_case(
        ops_a, runtime, f"legacy-{shape}", case_fields={"business_reference": None}
    )
    payment = source(ops_a, case)
    saved, _ = routine_draft(ops_a, payment, case)
    draft = saved.json()
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    lines = [{"case_id": case["id"], "amount": "1999.99", "attribution_code": "source_identifier"}]
    changes = {"reason": draft["reason"], "lines": lines}
    _, body = routine_draft(ops_a, payment, case, **changes)
    if shape == "omitted":
        body.pop("action_code")
    else:
        body["action_code"] = None
    body["operation_id"] = str(uuid4())
    denied = ops_a.put(f"/api/actual-payments/{payment}/workflow/draft", json=body)
    assert (denied.status_code, denied.json()["error"]["code"]) == (
        422,
        "CORRECTION_REASON_REQUIRED",
    )
    body["reason"] = ""
    body["operation_id"] = str(uuid4())
    blank = ops_a.put(f"/api/actual-payments/{payment}/workflow/draft", json=body)
    assert blank.json()["error"]["code"] == "CORRECTION_REASON_REQUIRED"
    assert ops_a.get(f"/api/actual-payments/{payment}/allocation").json()["allocated"] == "2000.00"
    # With a person's explanation the old payload shape still works.
    body["reason"] = "HR confirmed one cent was refunded to the employee."
    body["operation_id"] = str(uuid4())
    explained = ops_a.put(f"/api/actual-payments/{payment}/workflow/draft", json=body)
    assert explained.status_code == 200, explained.text


def test_preview_refuses_a_saved_correction_with_the_automatic_note(ops_a, runtime, monkeypatch):
    """A draft saved without the check (an older build) cannot be previewed or confirmed."""
    case, _ = calculated_case(ops_a, runtime, "stored", case_fields={"business_reference": None})
    payment = source(ops_a, case)
    saved, _ = routine_draft(ops_a, payment, case)
    draft = saved.json()
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    with monkeypatch.context() as patched:
        patched.setattr(routine_commands, "require_correction_reason", lambda *_: None)
        changed, _ = routine_draft(
            ops_a,
            payment,
            case,
            reason=draft["reason"],
            lines=[
                {
                    "case_id": case["id"],
                    "amount": "1999.99",
                    "attribution_code": "source_identifier",
                }
            ],
        )
    assert changed.status_code == 200, changed.text
    stored = changed.json()
    denied = ops_a.post(
        f"/api/actual-payments/{payment}/workflow/preview",
        json={"draft_id": stored["id"], "expected_draft_version": stored["version"]},
    )
    assert (denied.status_code, denied.json()["error"]["code"]) == (
        422,
        "CORRECTION_REASON_REQUIRED",
    )
    assert ops_a.get(f"/api/actual-payments/{payment}/allocation").json()["allocated"] == "2000.00"


def test_direct_proposal_route_refuses_a_correction_with_the_automatic_note(ops_a, runtime):
    """The ledger itself asks for the explanation, whichever route submits the change."""
    case, _ = calculated_case(ops_a, runtime, "direct", case_fields={"business_reference": None})
    payment = source(ops_a, case)
    saved, _ = routine_draft(ops_a, payment, case)
    draft = saved.json()
    assert confirm(ops_a, payment, draft, inspect(ops_a, payment, draft))[0].status_code == 200
    state = ops_a.get(f"/api/actual-payments/{payment}/allocation").json()
    draft_id = str(uuid4())
    stored = ops_a.put(
        f"/api/actual-payments/{payment}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "lines": [{**state["lines"][0], "amount": "1999.99"}],
                "reason": draft["reason"],
            },
        },
    )
    assert stored.status_code == 200, stored.text
    denied = ops_a.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert (denied.status_code, denied.json()["error"]["code"]) == (
        422,
        "CORRECTION_REASON_REQUIRED",
    )
    assert ops_a.get(f"/api/actual-payments/{payment}/allocation").json()["allocated"] == "2000.00"
