"""Batch reconciliation: every payment against every Case, exceptions first.

Client feedback (13 Nov 2026): Operations receive hundreds of payments and need the
few that do not match, with the reason, instead of opening payments one by one.

The overview only reads. The batch commands repeat the existing per-payment and
per-Case commands for each selected item, so every rule those commands enforce
(explicit identifiers, attribution evidence, balance, independent review, evidenced
final payment, completion eligibility) still decides each item on its own. Nothing
is inferred from equal amounts, names or dates.
"""

import hashlib
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deadlines import SYDNEY
from app.core.dependencies import get_db, get_operations_principal
from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.allocations import store
from app.modules.cases import late_payment
from app.modules.cases.models import Case
from app.modules.cases.router import get_now
from app.modules.imports.models import CaseImportReference
from app.modules.payments import workflow
from app.modules.payments.assessment_refresh import defer_refresh
from app.modules.payments.models import ActualPayment
from app.modules.payments.projections import (
    attribution_blockers,
    expected_money,
    source_identifiers,
)
from app.modules.payments.routine_commands import source_attribution
from app.modules.payments.source_views import effective_payment
from app.modules.review_policy import governance
from app.security.policies import require_operations
from app.security.principal import Principal

router = APIRouter(prefix="/api/payment-batch", tags=["Batch reconciliation"])

# Shown worst first. `investigate` statuses are the exceptions a person must look at.
STATUSES = (
    "unmatched",
    "needs_review",
    "source_issue",
    "difference",
    "ready",
    "unverified",
    "matched",
    "reconciled",
)
INVESTIGATE = frozenset({"unmatched", "needs_review", "source_issue", "difference"})
# The Above EA amount is approved before any payment (client process, week 1 flow).
APPROVED_STAGES = frozenset(
    {"Approved", "Submitted to HR", "Payroll Processing", "Paid", "Reconciled"}
)
AWAITING_PAYMENT_STAGES = frozenset({"Payroll Processing", "Paid"})
SOURCE_ISSUES = {
    "positive_payment_required": "The payment amount is missing or not positive.",
    "unsupported_precision": "The payment amount has more than two decimal places.",
    "unsupported_currency": "The payment currency is not AUD.",
    "unknown_amount_basis": "The file does not say whether amounts are Above EA or total pay.",
    "source_conflict": "A later delivery of this payment disagrees with the first one.",
}
BASIS_LABELS = {"total_pay": "total pay", "base_ea": "base EA pay"}
MAX_ITEMS = 500


def _paid_on(payment: ActualPayment) -> str | None:
    """The Sydney calendar day of the payment, as the file stated it."""
    stated = (payment.source_payload.get("business") or {}).get("payment_date")
    if isinstance(stated, str) and stated:
        return stated
    if payment.paid_at is None:
        return None
    paid_at = payment.paid_at if payment.paid_at.tzinfo else payment.paid_at.replace(tzinfo=UTC)
    return paid_at.astimezone(SYDNEY).date().isoformat()


def _money(value: Decimal | None) -> str | None:
    return None if value is None else format(value.quantize(Decimal("0.01")), "f")


def _expected(db: Session, case: Case) -> Decimal | None:
    value = expected_money(db, case)
    return Decimal(value["amount"]) if value else None


def _case_out(case: Case, expected: Decimal | None, allocated: Decimal | None) -> dict:
    difference = allocated - expected if allocated is not None and expected is not None else None
    return {
        "case_id": case.id,
        "payment_id": case.payment_id,
        "subject": case.subject,
        "stage": case.stage,
        "archived": case.deprecated_at is not None,
        "expected": _money(expected),
        "allocated": _money(allocated),
        "difference": _money(difference),
    }


def _candidate_cases(db: Session, team_id: UUID, payment: ActualPayment) -> tuple[list[Case], str]:
    """Cases named by the payment's explicitly typed identifiers, and what it carried."""
    internal, external = source_identifiers(payment.source_payload, payment.payment_reference)
    found: dict[int, Case] = {}
    if internal:
        for case in db.scalars(
            select(Case).where(Case.operations_team_id == team_id, Case.payment_id.in_(internal))
        ):
            found[case.id] = case
    if external:
        for case in db.scalars(
            select(Case)
            .join(CaseImportReference, CaseImportReference.case_id == Case.id)
            .where(
                Case.operations_team_id == team_id,
                CaseImportReference.payment_reference.in_(external),
            )
        ):
            found[case.id] = case
    carried = ", ".join(
        [f"Payment ID {value}" for value in sorted(internal)]
        + [f"payment reference {value}" for value in sorted(external)]
    )
    return [found[key] for key in sorted(found)], carried


def _unallocated(
    db: Session, principal: Principal, team_id: UUID, payment: ActualPayment, snapshot, totals
) -> tuple[str, list[str], list[dict], int | None]:
    """Classify a payment that has no effective allocation yet."""
    if not snapshot.source.usable:
        return (
            "source_issue",
            [
                SOURCE_ISSUES.get(issue or "", issue or "Payment source is not usable.")
                for issue in snapshot.source.issues
            ],
            [],
            None,
        )
    candidates, carried = _candidate_cases(db, team_id, payment)
    if not carried:
        return (
            "unmatched",
            ["The payment row has no Payment ID or payment reference to identify a Case."],
            [],
            None,
        )
    if not candidates:
        return "unmatched", [f"No Case is recorded with {carried}."], [], None
    amount = snapshot.source.amount
    # Total pay or base EA cannot be set against the Above EA calculation, so no
    # difference is offered before a person has looked at the payment.
    comparable = payment.amount_basis == "above_ea_supplement"
    cases = [
        _case_out(
            case,
            _expected(db, case),
            totals.get(case.id, Decimal(0)) + amount if comparable else None,
        )
        for case in candidates
    ]
    if len(candidates) > 1:
        return (
            "needs_review",
            [f"The identifiers ({carried}) point to {len(candidates)} different Cases."],
            cases,
            None,
        )
    case = candidates[0]
    reasons = [
        workflow._attribution_issue(field) for field in attribution_blockers(db, case, [payment])
    ]
    if case.deprecated_at is not None:
        reasons.append("The matching Case is archived; a Supervisor must restore it first.")
    if case.stage not in APPROVED_STAGES:
        reasons.append(
            "Payment received before the Above EA amount was approved "
            f"(the Case is still at {case.stage})."
        )
    if not reasons and source_attribution(db, case, payment) is None:
        reasons.append("The payment's identifiers do not establish this Case on their own.")
    notes = []
    if not comparable:
        notes.append(
            f"The file gives {BASIS_LABELS.get(payment.amount_basis, 'another amount basis')}, "
            "not the Above EA supplement, so the amount cannot be checked against the "
            "calculation yet."
        )
    elif cases[0]["expected"] is None:
        notes.append("The Case has no current calculation, so the amount cannot be checked yet.")
    elif Decimal(cases[0]["difference"]) != 0:
        notes.append(_difference_text(Decimal(cases[0]["difference"])))
    if reasons:
        return "needs_review", reasons + notes, cases, None
    return "ready", notes, cases, case.id


def _difference_text(difference: Decimal) -> str:
    amount = _money(abs(difference))
    return (
        f"Paid ${amount} {'more' if difference > 0 else 'less'} than the expected Above EA amount."
    )


# A payment that has arrived is judged on the payment itself. Whether an expected
# payment date was recorded, or the delay threshold configured, is follow-up work
# shown on the Case, not a reason the payment does not match.
NOT_A_MATCH_PROBLEM = frozenset(
    {"PAYMENT_DATE_MISSING", "LATE_POLICY_NOT_CONFIGURED", "PAYMENT_LATE"}
)


def _case_state(
    db: Session, principal: Principal, case: Case, now: datetime
) -> tuple[str, list[str]]:
    """Where a Case with allocated money stands, from its own payment assessment."""
    from app.modules.payments.service import get_reconciliation

    if case.stage == "Reconciled":
        return "reconciled", []
    assessment = get_reconciliation(
        db, principal, case.id, commit=False, include_workflow=False, now=now
    ).assessment
    if assessment is None:
        return "unverified", ["Payment assessment is not available; refresh before continuing."]
    relevant = [r for r in assessment.reasons if r.code not in NOT_A_MATCH_PROBLEM]
    actions = [r for r in relevant if r.kind == "action"]
    pending = [r for r in relevant if r.kind == "pending"]
    messages = [
        _difference_text(Decimal(assessment.variance.amount))
        if r.code == "AMOUNT_DIFFERENCE" and assessment.variance is not None
        else r.message
        for r in [*actions, *pending]
    ]
    missing_final = False
    if case.stage == "Payroll Processing":
        from app.modules.cases import financial

        missing_final = not financial.financial_actions(db, principal, case.id)["record_paid"][
            "allowed"
        ]
        if missing_final:
            messages.append("No allocated payment is marked as the final payment for this Case.")
    if actions:
        status = (
            "difference" if any(r.code == "AMOUNT_DIFFERENCE" for r in actions) else "needs_review"
        )
        return status, messages
    if pending:
        return "unverified", messages
    if missing_final:
        return "needs_review", messages
    return "matched", []


def _allocated(
    db: Session,
    principal: Principal,
    cases: dict[int, Case],
    snapshot,
    totals,
    now: datetime,
    case_states: dict[int, tuple[str, list[str]]],
) -> tuple[str, list[str], list[dict]]:
    """Report a payment that is already allocated: the worst state among its Cases."""
    rank = {status: index for index, status in enumerate(STATUSES)}
    status, reasons, linked = "reconciled", [], []
    for line in snapshot.lines:
        case = cases.get(line.case_id)
        if case is None:
            continue
        linked.append(_case_out(case, _expected(db, case), totals.get(case.id)))
        # Several instalments can belong to the same Case. Its assessment is
        # identical throughout this read-only overview; evaluate it once.
        if case.id not in case_states:
            case_states[case.id] = _case_state(db, principal, case, now)
        current, found = case_states[case.id]
        reasons.extend(found)
        if rank[current] < rank[status]:
            status = current
    return status, list(dict.fromkeys(reasons)), linked


def _full_receipt_case(
    row: dict, payment: ActualPayment, snapshot, external_cases: dict[str, int]
) -> int | None:
    """Count distinct source identities, never presumed matches from equal amounts."""
    if (
        not snapshot.source.usable
        or row["currency"] != "AUD"
        or payment.amount_basis != "above_ea_supplement"
        or len(row["cases"]) != 1
    ):
        return None
    case = row["cases"][0]
    if row["amount"] is None or row["amount"] != case["expected"]:
        return None
    if not snapshot.lines:
        # Only the existing explicit and unambiguous attribution check sets this.
        return row["match_case_id"]
    # An existing full allocation counts as an earlier receipt only when its own
    # typed identifiers also identify the same Case. A manual/split allocation
    # alone must not make another source look like a repeat.
    if len(snapshot.lines) != 1 or snapshot.lines[0].amount != snapshot.source.amount:
        return None
    internal, external = source_identifiers(payment.source_payload, payment.payment_reference)
    if not (internal or external) or internal - {case["payment_id"]}:
        return None
    if any(external_cases.get(reference) != case["case_id"] for reference in external):
        return None
    return case["case_id"]


def overview(db: Session, principal: Principal, now: datetime) -> dict:
    team_id = require_operations(principal)
    payments = list(
        db.scalars(
            select(ActualPayment)
            .where(ActualPayment.operations_team_id == team_id)
            .order_by(ActualPayment.created_at.desc(), ActualPayment.id)
        )
    )
    cases = {
        case.id: case for case in db.scalars(select(Case).where(Case.operations_team_id == team_id))
    }
    snapshots = {payment.id: store.read_snapshot(db, principal, payment.id) for payment in payments}
    # What every Case has received in total, so a split or instalment is compared as a whole.
    totals: dict[int, Decimal] = {}
    for snapshot in snapshots.values():
        if snapshot.source.usable and snapshot.source.currency == "AUD":
            for line in snapshot.lines:
                totals[line.case_id] = totals.get(line.case_id, Decimal(0)) + line.amount
    external_cases = {
        reference: case_id
        for reference, case_id in db.execute(
            select(CaseImportReference.payment_reference, CaseImportReference.case_id).where(
                CaseImportReference.operations_team_id == team_id
            )
        ).tuples()
    }
    full_receipts: dict[int, list[dict]] = {}
    rows = []
    case_states: dict[int, tuple[str, list[str]]] = {}
    for original in payments:
        payment = effective_payment(db, original)
        snapshot = snapshots[original.id]
        match_case_id = None
        if snapshot.lines:
            status, reasons, linked = _allocated(
                db, principal, cases, snapshot, totals, now, case_states
            )
        else:
            status, reasons, linked, match_case_id = _unallocated(
                db, principal, team_id, payment, snapshot, totals
            )
        business = payment.source_payload.get("business") or {}
        row = {
            "payment_id": str(original.id),
            "source_name": payment.source_name,
            "row": payment.external_row_id,
            "paid_on": _paid_on(payment),
            "amount": _money(snapshot.source.amount),
            "currency": snapshot.source.currency,
            "references": {
                key: str(business[key])
                for key in (
                    "payment_reference",
                    "internal_payment_id",
                    "recipient_zid",
                    "program",
                    "ps_code",
                    "chartfield",
                    "business_reference",
                )
                if business.get(key)
            },
            "status": status,
            "reasons": reasons,
            "cases": linked,
            "match_case_id": match_case_id,
        }
        rows.append(row)
        full_case = _full_receipt_case(row, payment, snapshot, external_cases)
        if full_case is not None:
            full_receipts.setdefault(full_case, []).append(row)

    for receipts in full_receipts.values():
        if len(receipts) < 2:
            continue
        case = receipts[0]["cases"][0]
        warning = (
            f"{len(receipts)} distinct receipts each equal the full expected Above EA amount "
            f"of AUD {case['expected']} for {case['payment_id']}. Check the source records "
            "before matching to rule out a repeated payment."
        )
        for row in receipts:
            if row["match_case_id"] is not None:
                row["duplicate_warning"] = warning

    rank = {status: index for index, status in enumerate(STATUSES)}
    rows.sort(key=lambda row: (rank[row["status"]], row["source_name"], row["row"]))

    summary = {status: {"count": 0, "amount": Decimal(0)} for status in STATUSES}
    for row in rows:
        summary[row["status"]]["count"] += 1
        if row["amount"] is not None:
            summary[row["status"]]["amount"] += Decimal(row["amount"])

    policy = late_payment.current_policy(db, now)
    # A Case named by a payment that is waiting to be matched or reviewed has a payment.
    named = {item["case_id"] for row in rows for item in row["cases"]}
    missing = []
    for case in cases.values():
        if (
            case.deprecated_at is not None
            or case.stage not in AWAITING_PAYMENT_STAGES
            or case.id in totals
            or case.id in named
        ):
            continue
        late = late_payment.evaluate(case, policy, now)
        expected = _expected(db, case)
        missing.append(
            {
                **_case_out(case, expected, None),
                "expected_payment_date": case.expected_payment_date.isoformat()
                if case.expected_payment_date
                else None,
                "late": late.state == "late",
                "days_since_expected": late.elapsed_days,
                "ps_code_missing": bool(governance.evaluate_ps_code(db, case, now)["missing"]),
            }
        )
    missing.sort(
        key=lambda item: (
            not item["late"],
            -(item["days_since_expected"] or 0),
            item["case_id"],
        )
    )
    return {
        "evaluated_at": now.isoformat(),
        "payments": rows,
        "summary": {
            status: {"count": value["count"], "amount": _money(value["amount"])}
            for status, value in summary.items()
        },
        "investigate_count": sum(summary[status]["count"] for status in INVESTIGATE),
        "cases_without_payment": missing,
        "cases_without_payment_expected": _money(
            sum((Decimal(item["expected"]) for item in missing if item["expected"]), Decimal(0))
        ),
    }


# ---------------- batch commands ----------------


class BatchMatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=8, max_length=64)
    payment_ids: list[UUID] = Field(min_length=1, max_length=MAX_ITEMS)


class BatchCompleteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=8, max_length=64)
    case_ids: list[int] = Field(min_length=1, max_length=MAX_ITEMS)


def _step(operation_id: str, item: object, step: str) -> str:
    """A stable identity for one item's step, so a retried batch never repeats work."""
    digest = hashlib.sha256(f"{operation_id}|{item}|{step}".encode()).hexdigest()
    return f"batch-{digest[:48]}"


def _still_active(db: Session, principal: Principal) -> None:
    """Each item commits on its own; re-check the account before every one."""
    account = AccountReader(db).read_access(principal.user_id, lock=True)
    if account is None or not account.active:
        raise ApiError(401, "UNAUTHENTICATED", "Sign in to continue.")
    if (
        "operations" not in account.capabilities
        or account.operations_team_id != principal.operations_team_id
    ):
        raise ApiError(
            403,
            "FORBIDDEN",
            "Your Operations access changed. Refresh your access before continuing.",
        )


def _failure(error: ApiError) -> str:
    return error.message


def match(db: Session, principal: Principal, data: BatchMatchIn, now: datetime) -> dict:
    with defer_refresh(db):
        return _match(db, principal, data, now)


def _match(db: Session, principal: Principal, data: BatchMatchIn, now: datetime) -> dict:
    """Allocate each selected ready payment to its one identified Case, then compare.

    A payment that is no longer ready when its turn comes is reported and skipped.
    """
    team_id = require_operations(principal)
    results = []
    comparisons: dict[int, list[dict]] = {}
    recovered_cases: set[int] = set()
    for payment_id in dict.fromkeys(data.payment_ids):
        outcome: dict = {"payment_id": str(payment_id), "outcome": "skipped", "message": ""}
        results.append(outcome)
        try:
            _still_active(db, principal)
            original = store._payment(db, principal, payment_id)
            snapshot = store.read_snapshot(db, principal, payment_id)
            if snapshot.lines:
                if len(snapshot.lines) != 1:
                    outcome["message"] = "Already allocated across several Cases."
                    db.rollback()
                    continue
                case = db.get(Case, snapshot.lines[0].case_id, populate_existing=True)
                if case is None:
                    raise ApiError(
                        404, "CASE_NOT_FOUND", "The allocated Case is no longer available."
                    )
                outcome["case_id"] = case.id
                comparison_id = _step(data.operation_id, case.id, "compare-case")
                if case.id in recovered_cases or store.load_operation(db, principal, comparison_id):
                    recovered_cases.add(case.id)
                    outcome["retained"] = True
                    outcome["message"] = "Already compared by this batch."
                    db.rollback()
                    continue
                if (
                    case.id not in comparisons
                    and _case_state(db, principal, case, now)[0] != "unverified"
                ):
                    outcome["retained"] = True
                    outcome["message"] = "Already allocated."
                    db.rollback()
                    continue
                outcome["case_id"] = case.id
                comparisons.setdefault(case.id, []).append(outcome)
                db.rollback()
                continue
            totals: dict[int, Decimal] = {}
            status, reasons, _, case_id = _unallocated(
                db, principal, team_id, effective_payment(db, original), snapshot, totals
            )
            if status != "ready" or case_id is None:
                outcome["message"] = " ".join(reasons) or "Not ready to match."
                db.rollback()
                continue
            outcome["case_id"] = case_id
            draft = workflow.save_draft(
                db,
                principal,
                payment_id,
                workflow.SaveDraft(
                    operation_id=_step(data.operation_id, payment_id, "draft"),
                    expected_draft_version=0,
                    source_version=snapshot.source.semantic_token,
                    allocation_version=snapshot.version,
                    lines=[
                        {
                            "case_id": case_id,
                            "amount": _money(snapshot.source.amount),
                            "attribution_code": "source_identifier",
                        }
                    ],
                    action_code="allocate_payment",
                ),
                now,
            )
            _still_active(db, principal)
            impact = workflow.preview(
                db,
                principal,
                payment_id,
                workflow.Preview(draft_id=draft["id"], expected_draft_version=draft["version"]),
            )
            if not impact["can_confirm"]:
                outcome["message"] = " ".join(impact["issues"])
                db.rollback()
                continue
            workflow.confirm(
                db,
                principal,
                payment_id,
                workflow.Confirm(
                    operation_id=_step(data.operation_id, payment_id, "confirm"),
                    preview_id=impact["id"],
                    draft_id=draft["id"],
                    expected_draft_version=draft["version"],
                ),
                now,
            )
            outcome["outcome"] = "allocated"
            comparisons.setdefault(case_id, []).append(outcome)
        except ApiError as error:
            db.rollback()
            if error.status == 401:
                raise
            outcome["message"] = _failure(error)
    # Reconcile a Case once after all selected instalments have been allocated.
    # Each allocation still uses its own versioned preview/confirm and audit trail.
    # Comparing after every instalment repeatedly scanned the same source file.
    for case_id, outcomes in comparisons.items():
        try:
            _still_active(db, principal)
            case = db.get(Case, case_id, populate_existing=True)
            if case is None:
                raise ApiError(404, "CASE_NOT_FOUND", "The allocated Case is no longer available.")
            payment_id = UUID(outcomes[0]["payment_id"])
            workflow.compare(
                db,
                principal,
                case_id,
                payment_id,
                workflow.Compare(
                    operation_id=_step(data.operation_id, case_id, "compare-case"),
                    expected_case_version=case.version,
                    reason="Batch match: compare the allocated payments with the calculation.",
                ),
                now,
            )
            for outcome in outcomes:
                outcome["outcome"] = "compared"
        except ApiError as error:
            db.rollback()
            if error.status == 401:
                raise
            for outcome in outcomes:
                outcome["message"] = _failure(error)
    db.rollback()
    return {
        "results": results,
        "allocated": sum(1 for item in results if item["outcome"] == "compared"),
        "skipped": sum(1 for item in results if item["outcome"] != "compared"),
    }


def complete(db: Session, principal: Principal, data: BatchCompleteIn, now: datetime) -> dict:
    """Record the evidenced final payment and complete reconciliation for clean Cases.

    Each Case goes through the same two explicit commands as on its own page; a Case
    that is not eligible keeps its state and reports the command's own explanation.
    """
    from app.modules.cases import financial

    require_operations(principal)
    results = []
    for case_id in dict.fromkeys(data.case_ids):
        outcome = {"case_id": case_id, "outcome": "skipped", "message": ""}
        results.append(outcome)
        try:
            _still_active(db, principal)
            actions = financial.financial_actions(db, principal, case_id)
            case = financial._case(db, principal, case_id)
            state, reasons = _case_state(db, principal, case, now)
            if state != "matched":
                outcome["message"] = " ".join(reasons) or (
                    "Already reconciled." if state == "reconciled" else "Not ready to complete."
                )
                db.rollback()
                continue
            if case.stage == "Payroll Processing":
                if not actions["record_paid"]["allowed"]:
                    outcome["message"] = (
                        "No allocated payment is marked as the final payment for this Case."
                    )
                    db.rollback()
                    continue
                if len(actions["record_paid"]["evidence"]) > MAX_ITEMS:
                    outcome["message"] = (
                        "This Case has more than 500 payment records. "
                        "Open the Case to review its final-payment evidence."
                    )
                    db.rollback()
                    continue
                financial.perform(
                    db,
                    principal,
                    case_id,
                    "payment_confirmed",
                    financial.PaymentCompletionIn(
                        operation_id=_step(data.operation_id, case_id, "paid"),
                        expected_version=case.version,
                        evidence_ids=[
                            UUID(item["id"]) for item in actions["record_paid"]["evidence"]
                        ],
                    ),
                    now,
                )
                outcome["outcome"] = "paid"
                _still_active(db, principal)
                actions = financial.financial_actions(db, principal, case_id)
                case = financial._case(db, principal, case_id)
            if case.stage != "Paid":
                outcome["message"] = (
                    f"The Case is at {case.stage}; record Payroll's processing confirmation first."
                    if case.stage != "Reconciled"
                    else "Already reconciled."
                )
                db.rollback()
                continue
            if not actions["complete"]["allowed"]:
                outcome["message"] = actions["complete"]["explanation"]
                db.rollback()
                continue
            financial.perform(
                db,
                principal,
                case_id,
                "reconciliation_completed",
                financial.ReconciliationCompletionIn(
                    operation_id=_step(data.operation_id, case_id, "complete"),
                    expected_version=case.version,
                ),
                now,
            )
            outcome["outcome"] = "reconciled"
        except ApiError as error:
            db.rollback()
            if error.status == 401:
                raise
            outcome["message"] = _failure(error)
    db.rollback()
    return {
        "results": results,
        "reconciled": sum(1 for item in results if item["outcome"] == "reconciled"),
        "skipped": sum(1 for item in results if item["outcome"] != "reconciled"),
    }


def reconcile(db: Session, principal: Principal, data: BatchMatchIn, now: datetime) -> dict:
    """Match a reviewed batch and finish its clean Cases without a second approval.

    Finish only after every selected instalment has been processed and deferred
    assessments refreshed. Existing completion commands recheck current evidence,
    permissions, versions and unresolved reviews. A failed completion leaves the
    comparison intact and reports the reason; retry resumes the same operations.
    """
    matching = match(db, principal, data, now)
    case_ids = list(
        dict.fromkeys(item["case_id"] for item in matching["results"] if item.get("case_id"))
    )
    already = []
    pending = []
    for case_id in case_ids:
        _still_active(db, principal)
        case = db.get(Case, case_id, populate_existing=True)
        if case is not None and case.operations_team_id == principal.operations_team_id:
            if case.stage == "Reconciled":
                already.append(case_id)
            else:
                pending.append(case_id)
        db.rollback()
    completion = (
        complete(
            db,
            principal,
            BatchCompleteIn(operation_id=data.operation_id, case_ids=pending),
            now,
        )
        if pending
        else {"results": [], "reconciled": 0, "skipped": 0}
    )
    return {"matching": matching, "completion": completion, "already_reconciled": already}


@router.get("")
def read_overview(
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> dict:
    """All team payments against all Cases, worst first, with the Cases still unpaid."""
    result = overview(db, principal, now)
    db.commit()
    return result


@router.post("/match")
def match_payments(
    data: BatchMatchIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> dict:
    """Allocate and compare the selected payments that identify exactly one Case."""
    return match(db, principal, data, now)


@router.post("/complete")
def complete_cases(
    data: BatchCompleteIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> dict:
    """Record final payment and complete reconciliation for the selected clean Cases."""
    return complete(db, principal, data, now)


@router.post("/reconcile")
def reconcile_payments(
    data: BatchMatchIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> dict:
    """Compare selected payments and automatically finish eligible Cases."""
    return reconcile(db, principal, data, now)
