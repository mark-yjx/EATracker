"""Regression checks of payment truth, exact intake and atomic financial lifecycle."""

import io
import zipfile
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from case_helpers import VALID, create
from openpyxl import Workbook
from sqlalchemy import func, select
from test_actual_payment_imports_api import allocate_payment_to_case, calculated_case
from test_payment_intake import confirm, csv_bytes, ok, payments, preview

from app.modules.accounts.models import UserCapability
from app.modules.allocations import store
from app.modules.allocations.models import AllocationProtection
from app.modules.cases.models import Case, CaseFinancialEvent
from app.security.principal import Principal


def source(runtime, payment_id):
    actor = Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"}))
    with runtime["factory"]() as db:
        return store.read_snapshot(db, actor, UUID(payment_id)).source


@pytest.mark.parametrize("stored_identity", ["TX-1", "txn:TX-1"])
def test_legacy_transaction_reuses_identity_and_does_not_enrich_immutable_source(
    ops_a, runtime, stored_identity
):
    old = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "source_name": "Synthetic payroll",
            "source_reference": "Above EA ledger",
            "source_kind": "synthetic",
            "amount_basis": "above_ea_supplement",
            "coverage_status": "partial",
            "rows": [
                {
                    "external_row_id": stored_identity,
                    "payment_reference": "Ref-a/1",
                    "amount": "1200.00",
                    "currency": "AUD",
                    "paid_at": "2026-10-04T13:00:00Z",
                }
            ],
        },
    )
    assert old.status_code == 201, old.text
    payment_id = old.json()["rows"][0]["actual_payment"]["id"]
    before = source(runtime, payment_id)
    batch = ok(preview(ops_a, csv_bytes("TX-1,Ref-a/1,z1234567,1200.00,AUD,2026-10-05,CF-A")))
    assert batch["rows"][0]["status"] == "repeat"
    result = ok(confirm(ops_a, batch), 200)
    assert result["rows"][0]["actual_payment_id"] == payment_id
    assert payments(runtime) == 1
    after = source(runtime, payment_id)
    assert after.usable and after.semantic_token == before.semantic_token


def test_duplicate_candidate_changes_require_new_preview(ops_a, ops_b, runtime):
    ok(
        confirm(ops_a, ok(preview(ops_a, csv_bytes("TX-1,,z1234567,1200.00,AUD,2026-10-05,CF-A")))),
        200,
    )
    pending = ok(preview(ops_a, csv_bytes(",,z1234567,1200.00,AUD,2026-10-05,CF-A")))
    row = pending["rows"][0]
    assert row["status"] == "possible_duplicate" and len(row["similar_payment_ids"]) == 1
    ok(
        confirm(ops_b, ok(preview(ops_b, csv_bytes("TX-2,,z1234567,1200.00,AUD,2026-10-05,CF-A")))),
        200,
    )
    response = confirm(ops_a, pending, rows=[row["row_id"]], keep=[row["row_id"]])
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "PAYMENT_PREVIEW_STALE"
    assert payments(runtime) == 2


@pytest.mark.parametrize(
    "literal,error", [("0.10000000000000001", True), ("9999999999999999.99", False)]
)
def test_xlsx_preserves_original_numeric_literal(ops_a, literal, error):
    book = Workbook()
    sheet = book.active
    sheet.title = "Payments"
    sheet.append(["Transaction ID", "Amount", "Currency", "Payment Date"])
    sheet.append(["TX-1", 0.1, "AUD", "2026-10-05"])
    original = io.BytesIO()
    book.save(original)
    changed = io.BytesIO()
    with (
        zipfile.ZipFile(io.BytesIO(original.getvalue())) as source_zip,
        zipfile.ZipFile(changed, "w") as target,
    ):
        for info in source_zip.infolist():
            raw = source_zip.read(info.filename)
            if info.filename == "xl/worksheets/sheet1.xml":
                raw = raw.replace(b"<v>0.1</v>", f"<v>{literal}</v>".encode())
            target.writestr(info, raw)
    result = ok(preview(ops_a, changed.getvalue(), name="literal.xlsx", file_format="xlsx"))[
        "rows"
    ][0]
    assert result["values"]["amount"] == literal
    assert ("amount" in result["errors"]) is error


def grant_supervisor(runtime, name="ops-b"):
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=runtime["users"][name], capability="case_supervisor"))
        db.commit()


def processing(api, case):
    for stage in ("Approved", "Submitted to HR", "Payroll Processing"):
        response = api.patch(
            f"/api/cases/{case['id']}",
            json={
                "expected_version": case["version"],
                "stage": stage,
                "outcome": {"source": "Synthetic confirmation", "reference": f"SYN-{stage}"},
            },
        )
        assert response.status_code == 200, response.text
        case = response.json()
    return case


def setup_financial(
    api, runtime, *, completion="final", amount="2000.00", internal_reference=True, prepared=None
):
    case, calculation = prepared or calculated_case(api, runtime, str(uuid4()))
    case = processing(api, case)
    source_reference = case["payment_id"] if internal_reference else ""
    data = csv_bytes(
        f"TX-{case['id']},,{amount},AUD,2026-10-05,{completion},{source_reference},SOW-2026-014",
        header=(
            "Transaction ID,Payment Reference,Amount,Currency,Payment Date,"
            "Payment Completion,Internal Payment ID,SOW Reference"
        ),
    )
    batch = ok(
        preview(
            api,
            data,
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    recorded = ok(confirm(api, batch), 200)
    payment_id = recorded["rows"][0]["actual_payment_id"]
    allocate_payment_to_case(api, payment_id, case["id"], amount)
    current = api.get(f"/api/cases/{case['id']}").json()
    response = api.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": current["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": recorded["import_id"],
        },
    )
    assert response.status_code == 201, response.text
    return current, payment_id, recorded, calculation


def action(api, case_id, suffix, **extra):
    current = api.get(f"/api/cases/{case_id}").json()
    return api.post(
        f"/api/cases/{case_id}/{suffix}",
        json={
            "operation_id": str(uuid4()),
            "expected_version": current["version"],
            "reason": "Verified synthetic current evidence.",
            **extra,
        },
    )


def test_plain_patch_and_instalment_evidence_cannot_mark_paid(ops_a, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime, completion="instalment")
    direct = ops_a.patch(
        f"/api/cases/{case['id']}", json={"expected_version": case["version"], "stage": "Paid"}
    )
    assert (
        direct.status_code == 409 and direct.json()["error"]["code"] == "FINANCIAL_ACTION_REQUIRED"
    )
    response = action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id])
    assert response.status_code == 409
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Payroll Processing"


def test_explicit_final_payment_retains_actual_day_and_operation_replay(ops_a, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime, amount="1000.00")
    response = ops_a.patch(
        f"/api/cases/{case['id']}",
        json={
            "expected_version": case["version"],
            "expected_payment_date": "2026-10-01",
            "expected_payment_date_source": "Synthetic payroll deadline",
        },
    )
    assert response.status_code == 200
    body = {
        "operation_id": str(uuid4()),
        "expected_version": response.json()["version"],
        "evidence_ids": [payment_id],
        "reason": "Final source execution confirmed despite shortage.",
    }
    path = f"/api/cases/{case['id']}/payment-completion"
    paid = ops_a.post(path, json=body)
    assert paid.status_code == 200, paid.text
    assert ops_a.post(path, json=body).json() == paid.json()
    recovered = ops_a.get("/api/case-financial-operations/" + body["operation_id"])
    assert recovered.json() == paid.json()
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Paid" and current["actual_paid_on"] == "2026-10-05"
    assert current["late_payment"]["elapsed_days"] == 4
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409
    with runtime["factory"]() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(CaseFinancialEvent)
                .where(CaseFinancialEvent.kind == "payment_confirmed")
            )
            == 1
        )


def test_reconciliation_is_explicit_protects_ledger_and_requires_supervisor_to_invalidate_paid(
    ops_a, ops_b, runtime
):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    paid = action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id])
    assert paid.status_code == 200, paid.text
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Paid"
    complete = action(ops_a, case["id"], "reconciliation-completion")
    assert complete.status_code == 200, complete.text
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Reconciled"
    with runtime["factory"]() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(AllocationProtection)
                .where(AllocationProtection.case_id == case["id"])
            )
            == 1
        )
    assert (
        action(ops_a, case["id"], "reconciliation-reopen", payment_invalidated=True).status_code
        == 403
    )
    reopen = action(ops_a, case["id"], "reconciliation-reopen")
    assert reopen.status_code == 200, reopen.text
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Paid"
    invalid = action(ops_b, case["id"], "reconciliation-reopen", payment_invalidated=True)
    assert invalid.status_code == 200, invalid.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Payroll Processing" and current["actual_paid_on"] is None
    with runtime["factory"]() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(CaseFinancialEvent)
                .where(CaseFinancialEvent.kind == "reconciliation_completed")
            )
            == 1
        )


def correction(api, payment_id, case_id, amount="1900.00", *, based_on=None):
    state = api.get(f"/api/actual-payments/{payment_id}/allocation").json()
    draft_id = str(uuid4())
    saved = api.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "based_on_proposal_id": based_on,
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "lines": [
                    {
                        "case_id": case_id,
                        "amount": amount,
                        "attribution": "Corrected synthetic obligation attribution.",
                    }
                ],
                "reason": "Investigate original allocation with a fixed proposal.",
            },
        },
    )
    assert saved.status_code == 200, saved.text
    return api.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )


def test_reopened_case_needs_attention_until_reconciliation_is_completed_again(ops_a, runtime):
    """The evidence is unchanged on reopening, so the recorded reason is the only open signal."""
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    for step in ("payment-completion", "reconciliation-completion", "reconciliation-reopen"):
        extra = {"evidence_ids": [payment_id]} if step == "payment-completion" else {}
        assert action(ops_a, case["id"], step, **extra).status_code == 200

    def recheck():
        reasons = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["assessment"][
            "reasons"
        ]
        return [reason for reason in reasons if reason["code"] == "RECHECK_REQUIRED"]

    text = "Reopened for recheck: Verified synthetic current evidence."
    assert recheck() == [{"code": "RECHECK_REQUIRED", "message": text, "kind": "action"}]
    listed = ops_a.get("/api/cases/attention?limit=100").json()["items"]
    reasons = next(item for item in listed if item["case_id"] == case["id"])["reasons"]
    assert {"code": "payment_review", "text": text} in reasons
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    assert recheck() == []


def test_formal_correction_reopens_and_preserve_revalidates_original(ops_a, ops_b, runtime):
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    submitted = correction(ops_a, payment_id, case["id"])
    assert submitted.status_code == 201, submitted.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Paid" and current["financial_recheck_reason"]
    proposal_id = submitted.json()["resource_id"]
    result = ops_b.post(
        f"/api/allocation-proposals/{proposal_id}/review-outcomes",
        json={
            "expected_event_version": 1,
            "operation_id": str(uuid4()),
            "outcome": "rejected_original_preserved",
            "reason": "Original current source and amount were independently verified.",
        },
    )
    assert result.status_code == 200, result.text
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Reconciled"
    # A changed original calculation prevents restoration, even with the preserve outcome.
    submitted = correction(ops_a, payment_id, case["id"])
    assert submitted.status_code == 201, submitted.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    changed = ops_a.patch(
        f"/api/cases/{case['id']}",
        json={
            "expected_version": current["version"],
            "approved_hours": "21",
            "reason": "Corrected source timesheet.",
        },
    )
    assert changed.status_code == 200, changed.text
    result = ops_b.post(
        f"/api/allocation-proposals/{submitted.json()['resource_id']}/review-outcomes",
        json={
            "expected_event_version": 1,
            "operation_id": str(uuid4()),
            "outcome": "rejected_original_preserved",
            "reason": "Proposal rejected; original must still be rechecked.",
        },
    )
    assert result.status_code == 200, result.text
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Paid"


def test_legacy_paid_recording_timestamp_never_infers_actual_lateness(ops_a, runtime):
    case = create(ops_a).json()
    with runtime["factory"]() as db:
        row = db.get(Case, case["id"])
        row.stage = "Paid"
        row.paid_at = datetime(2026, 10, 7, tzinfo=UTC)
        row.expected_payment_date = date(2026, 10, 1)
        row.expected_payment_date_source = "Historical due evidence"
        db.commit()
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert (
        current["late_payment"]["state"] == "paid"
        and current["late_payment"]["elapsed_days"] is None
    )


def test_changed_source_reopens_reconciled_case_without_erasing_payment_history(ops_a, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    changed = ok(
        preview(
            ops_a,
            csv_bytes(f"TX-{case['id']},,z1234567,2000.00,AUD,2026-10-05,CF-CHANGED"),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    row = changed["rows"][0]
    assert row["status"] == "source_conflict"
    recorded = confirm(ops_a, changed, rows=[row["row_id"]])
    assert recorded.status_code == 200, recorded.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Paid" and current["actual_paid_on"] == "2026-10-05"
    assert current["financial_recheck_reason"]
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409


def test_return_or_reject_does_not_restore_completed_conclusion(ops_a, ops_b, runtime):
    grant_supervisor(runtime)
    case, payment_id, recorded, calculation = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    submitted = correction(ops_a, payment_id, case["id"])
    assert submitted.status_code == 201
    response = ops_b.post(
        f"/api/allocation-proposals/{submitted.json()['resource_id']}/review-outcomes",
        json={
            "expected_event_version": 1,
            "operation_id": str(uuid4()),
            "outcome": "rejected_issue_remains",
            "reason": "Proposal rejected, but source investigation remains open.",
        },
    )
    assert response.status_code == 200, response.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Paid" and current["financial_recheck_reason"]
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409

    runtime["clock"].advance(1)
    new_comparison = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": current["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": recorded["import_id"],
        },
    )
    assert new_comparison.status_code == 201, new_comparison.text
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409
    # A successor retains the original concern and a genuinely independent
    # preserve decision, unlike creating a run, resolves that exact concern.
    successor = correction(ops_a, payment_id, case["id"], based_on=submitted.json()["resource_id"])
    assert successor.status_code == 201, successor.text
    reviewed = ops_b.post(
        f"/api/allocation-proposals/{successor.json()['resource_id']}/review-outcomes",
        json={
            "expected_event_version": 1,
            "operation_id": str(uuid4()),
            "outcome": "rejected_original_preserved",
            "reason": "Independent investigation verifies the original evidence.",
        },
    )
    assert reviewed.status_code == 200, reviewed.text
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200


def test_completion_wrong_team_and_nonbusiness_roles_are_denied(ops_a, foreign_ops, admin, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    body = {
        "operation_id": str(uuid4()),
        "expected_version": case["version"],
        "evidence_ids": [payment_id],
        "reason": "Attempt with wrong scope.",
    }
    assert (
        foreign_ops.post(f"/api/cases/{case['id']}/payment-completion", json=body).status_code
        == 404
    )
    assert admin.post(f"/api/cases/{case['id']}/payment-completion", json=body).status_code == 403


def propose_lines(api, payment_id, lines):
    state = api.get(f"/api/actual-payments/{payment_id}/allocation").json()
    draft_id = str(uuid4())
    saved = api.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "lines": lines,
                "reason": "Explicit synthetic full allocation.",
            },
        },
    )
    assert saved.status_code == 200, saved.text
    submitted = api.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert submitted.status_code == 201, submitted.text
    return submitted.json()["resource_id"]


def compare(api, case_id, calculation, recorded):
    case = api.get(f"/api/cases/{case_id}").json()
    result = api.post(
        f"/api/cases/{case_id}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": case["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": recorded["import_id"],
        },
    )
    assert result.status_code == 201, result.text


def test_group_correction_and_ledger_roll_back_together_and_preserve_unchanged_case(
    ops_a, ops_b, runtime, monkeypatch
):
    from app.modules.cases import service as case_service

    grant_supervisor(runtime)
    cases = [calculated_case(ops_a, runtime, str(uuid4()))]
    for _ in range(2):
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
        calculated = ops_a.post(
            f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
        )
        assert calculated.status_code == 201, calculated.text
        cases.append((case, calculated.json()))
    cases = [(processing(ops_a, case), calculation) for case, calculation in cases]
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                "TX-GROUP,6000.00,AUD,2026-10-05,final,SOW-2026-014",
                header=(
                    "Transaction ID,Amount,Currency,Payment Date,Payment Completion,SOW Reference"
                ),
            ),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    recorded = ok(confirm(ops_a, batch), 200)
    payment_id = recorded["rows"][0]["actual_payment_id"]
    lines = [
        {"case_id": case["id"], "amount": "2000.00", "attribution": f"Case {case['id']}"}
        for case, _ in cases
    ]
    proposal = propose_lines(ops_a, payment_id, lines)
    assert (
        ops_a.post(
            f"/api/allocation-proposals/{proposal}/apply",
            json={"expected_event_version": 1, "operation_id": str(uuid4())},
        ).status_code
        == 200
    )
    for case, calculation in cases:
        compare(ops_a, case["id"], calculation, recorded)
        assert (
            action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
            == 200
        )
        completed = action(ops_a, case["id"], "reconciliation-completion")
        assert completed.status_code == 200, completed.text
    untouched = ops_a.get(f"/api/cases/{cases[2][0]['id']}").json()
    amended = [
        {**line, "amount": amount}
        for line, amount in zip(lines, ("1000.00", "3000.00", "2000.00"), strict=True)
    ]
    proposal = propose_lines(ops_a, payment_id, amended)
    before = [ops_a.get(f"/api/cases/{case['id']}").json() for case, _ in cases]
    assert [case["stage"] for case in before] == ["Paid", "Paid", "Reconciled"]
    original_save = case_service._save

    def injected_failure(db, principal, case, event_type, *args, **kwargs):
        if case.id == cases[1][0]["id"] and event_type == "case.reconciliation_recheck":
            raise RuntimeError("synthetic second Case failure")
        return original_save(db, principal, case, event_type, *args, **kwargs)

    body = {"expected_event_version": 1, "operation_id": str(uuid4())}
    with monkeypatch.context() as patch:
        patch.setattr(case_service, "_save", injected_failure)
        with pytest.raises(RuntimeError, match="synthetic second Case failure"):
            ops_b.post(f"/api/allocation-proposals/{proposal}/apply", json=body)
    state = ops_a.get(f"/api/actual-payments/{payment_id}/allocation").json()
    assert state["version"] == 1 and [line["amount"] for line in state["lines"]] == ["2000.00"] * 3
    assert [ops_a.get(f"/api/cases/{case['id']}").json()["version"] for case, _ in cases] == [
        case["version"] for case in before
    ]
    applied = ops_b.post(f"/api/allocation-proposals/{proposal}/apply", json=body)
    assert applied.status_code == 200, applied.text
    current = ops_a.get(f"/api/cases/{cases[2][0]['id']}").json()
    assert current["stage"] == "Reconciled" and current["version"] == untouched["version"]
    for index, (case, _) in enumerate(cases):
        result = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()
        assert not result["snapshot"]["stale"]
        assert result["snapshot"]["actual"]["amount"]["amount"] == amended[index]["amount"]
        if index < 2:
            assert not result["snapshot"]["financial_completion_eligible"]


def test_conflict_on_removed_source_does_not_reopen_new_completed_conclusion(ops_a, ops_b, runtime):
    grant_supervisor(runtime)
    # This source depends on the Case only through its manual allocation. An
    # explicit source identifier would correctly remain a current dependency
    # after removal and require separate review, as the next-source test asserts.
    case, old_payment, _, calculation = setup_financial(ops_a, runtime, internal_reference=False)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[old_payment]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    removed = propose_lines(ops_a, old_payment, [])
    applied = ops_b.post(
        f"/api/allocation-proposals/{removed}/apply",
        json={"expected_event_version": 1, "operation_id": str(uuid4())},
    )
    assert applied.status_code == 200, applied.text
    replacement = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-REPLACEMENT,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014",
                header=(
                    "Transaction ID,Amount,Currency,Payment Date,Payment Completion,"
                    "Internal Payment ID,SOW Reference"
                ),
            ),
            source_context="Replacement ledger",
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    recorded = ok(confirm(ops_a, replacement), 200)
    new_payment = recorded["rows"][0]["actual_payment_id"]
    allocate_payment_to_case(ops_a, new_payment, case["id"], "2000.00")
    compare(ops_a, case["id"], calculation, recorded)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[new_payment]).status_code
        == 200
    )
    completed = action(ops_a, case["id"], "reconciliation-completion")
    assert completed.status_code == 200, completed.text
    before = ops_a.get(f"/api/cases/{case['id']}").json()
    conflict = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-{case['id']},1999.00,AUD,2026-10-05,final,,SOW-2026-014",
                header=(
                    "Transaction ID,Amount,Currency,Payment Date,Payment Completion,"
                    "Internal Payment ID,SOW Reference"
                ),
            ),
            currency="AUD",
            coverage_status="complete",
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    assert conflict["rows"][0]["status"] == "source_conflict"
    response = confirm(ops_a, conflict, rows=[conflict["rows"][0]["row_id"]])
    assert response.status_code == 200, response.text
    after = ops_a.get(f"/api/cases/{case['id']}").json()
    assert after["stage"] == "Reconciled" and after["version"] == before["version"]


def test_concurrent_payment_confirmation_has_one_version_winner(ops_a, ops_b, runtime):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    barrier = Barrier(2)

    def submit(api):
        barrier.wait(timeout=5)
        return api.post(
            f"/api/cases/{case['id']}/payment-completion",
            json={
                "operation_id": str(uuid4()),
                "expected_version": case["version"],
                "reason": "Concurrent final evidence confirmation",
                "evidence_ids": [payment_id],
            },
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(submit, (ops_a, ops_b)))
    assert sorted(result.status_code for result in results) == [200, 409]
    with runtime["factory"]() as db:
        assert (
            db.scalar(
                select(func.count())
                .select_from(CaseFinancialEvent)
                .where(
                    CaseFinancialEvent.case_id == case["id"],
                    CaseFinancialEvent.kind == "payment_confirmed",
                )
            )
            == 1
        )


def test_concurrent_allocation_replay_runs_case_effects_once(
    ops_a, ops_b, runtime, sign_in, monkeypatch
):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event, Lock

    from app.modules.cases import financial
    from app.modules.payments import allocation

    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL transaction advisory locks")
    grant_supervisor(runtime)
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    proposal = correction(ops_a, payment_id, case["id"]).json()["resource_id"]
    actor = Principal(
        runtime["users"]["ops-b"], runtime["team_id"], frozenset({"operations", "case_supervisor"})
    )
    attempts = 0
    effects = 0
    counter_lock, second_attempt = Lock(), Event()
    original_lock, original_impact = allocation.lock_operation, financial.payment_impact

    def observe_lock(*args, **kwargs):
        nonlocal attempts
        with counter_lock:
            attempts += 1
            if attempts == 2:
                second_attempt.set()
        return original_lock(*args, **kwargs)

    def observe_impact(*args, **kwargs):
        nonlocal effects
        effects += 1
        assert second_attempt.wait(5), "Replay never attempted the same operation lock"
        return original_impact(*args, **kwargs)

    monkeypatch.setattr(allocation, "lock_operation", observe_lock)
    monkeypatch.setattr(financial, "payment_impact", observe_impact)
    body = {"expected_event_version": 1, "operation_id": str(uuid4())}

    def apply():
        with runtime["factory"]() as db:
            return allocation.apply_allocation_proposal(
                db,
                actor,
                UUID(proposal),
                expected_event_version=1,
                operation_id=body["operation_id"],
                now=runtime["clock"](),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(apply) for _ in range(2)]
        results = [future.result(timeout=15) for future in futures]
    assert results[0] == results[1] and effects == 1


def test_financial_recovery_waits_for_inflight_receipt(ops_a, runtime, sign_in, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event, Lock

    from app.modules.cases import financial

    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL transaction advisory locks")
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    actor = Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"}))
    operation_id = str(uuid4())
    entered, lookup_attempt = Event(), Event()
    count_lock, attempts = Lock(), 0
    original_lock, original_receipt = financial.lock_keys, financial._receipt

    def observe_lock(db, keys):
        nonlocal attempts
        if any(key.endswith(operation_id) for key in keys):
            with count_lock:
                attempts += 1
                if attempts == 2:
                    lookup_attempt.set()
        return original_lock(db, keys)

    def pending_receipt(*args, **kwargs):
        result = original_receipt(*args, **kwargs)
        entered.set()
        assert lookup_attempt.wait(5), "Recovery never attempted the financial operation lock"
        return result

    monkeypatch.setattr(financial, "lock_keys", observe_lock)
    monkeypatch.setattr(financial, "_receipt", pending_receipt)
    body = {
        "expected_version": case["version"],
        "operation_id": operation_id,
        "reason": "Final source verification",
        "evidence_ids": [payment_id],
    }

    def write_operation():
        with runtime["factory"]() as db:
            return financial.perform(
                db,
                actor,
                case["id"],
                "payment_confirmed",
                financial.PaymentCompletionIn(**body),
                runtime["clock"](),
            )

    def read_operation():
        with runtime["factory"]() as db:
            return financial.load_financial_operation(db, actor, operation_id)

    with ThreadPoolExecutor(max_workers=2) as pool:
        write = pool.submit(write_operation)
        assert entered.wait(5)
        read = pool.submit(read_operation)
        written, recovered = write.result(timeout=15), read.result(timeout=15)
    assert written["state"] == "succeeded" and written == recovered


@pytest.mark.parametrize(
    "coverage, expected_stage", [("complete", "Reconciled"), ("partial", "Paid")]
)
def test_repeat_only_reopens_when_coverage_semantics_change(
    ops_a, runtime, coverage, expected_stage
):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    before = ops_a.get(f"/api/cases/{case['id']}").json()
    repeated = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-{case['id']},,2000.00,AUD,2026-10-05,final,{case['payment_id']},SOW-2026-014",
                header=(
                    "Transaction ID,Payment Reference,Amount,Currency,Payment Date,"
                    "Payment Completion,Internal Payment ID,SOW Reference"
                ),
            ),
            name="renamed-repeat.csv",
            currency="AUD",
            coverage_status=coverage,
            period_start="2026-02-01",
            period_end="2026-02-28",
            cutoff_at="2026-10-06T00:00:00Z",
        )
    )
    assert repeated["rows"][0]["status"] == "repeat"
    result = confirm(ops_a, repeated)
    assert result.status_code == 200, result.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == expected_stage
    assert (current["version"] == before["version"]) is (coverage == "complete")


def test_new_unallocated_nested_reference_blocks_recompletion(ops_a, runtime):
    """A source in another context still belongs to this Case and must be reviewed."""
    case, payment_id, original_import, calculation = setup_financial(ops_a, runtime)
    assert (
        action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id]).status_code
        == 200
    )
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 200
    extra_preview = ok(
        preview(
            ops_a,
            csv_bytes(
                f"EXTRA,{case['payment_id']},10.00,AUD,2026-10-05,instalment,SOW-2026-014",
                header=(
                    "Transaction ID,Internal Payment ID,Amount,Currency,Payment Date,"
                    "Payment Completion,SOW Reference"
                ),
            ),
            source_context="Different additional ledger",
            coverage_status="partial",
        )
    )
    extra = ok(confirm(ops_a, extra_preview), 200)
    extra_id = extra["rows"][0]["actual_payment_id"]
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Paid"
    stale = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not stale["stale"] and not stale["financial_completion_eligible"]
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409
    # Repeating the comparison with the original complete source cannot hide the
    # additional, explicitly identified payment simply because it is unallocated.
    compare(ops_a, case["id"], calculation, original_import)
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert not current["stale"]
    assert any(
        row["id"] == extra_id and row["allocation"] == "candidate" for row in current["sources"]
    )
    assert not current["financial_completion_eligible"]
    assert action(ops_a, case["id"], "reconciliation-completion").status_code == 409
