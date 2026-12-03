"""One read-only queue decision over the existing comparison and effective policy."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deadlines import SYDNEY
from app.modules.allocations.models import AllocationProposalLine
from app.modules.calculations.schemas import iso_utc
from app.modules.cases import late_payment
from app.modules.cases.models import Case
from app.modules.payments.projections import referenced_payments
from app.modules.payments.schemas import PaymentAssessmentOut, ReconciliationReadOut
from app.modules.review_policy import governance

UNCERTAIN = {
    "RECONCILIATION_STALE",
    "EXPECTED_AMOUNT_UNKNOWN",
    "ACTUAL_AMOUNT_UNKNOWN",
    "COVERAGE_INCOMPLETE",
    "CALCULATION_REVIEW_REQUIRED",
    "AMOUNT_BASIS_NOT_COMPARABLE",
    "CURRENCY_NOT_COMPARABLE",
}


# Stages at which Payroll has the Case, so payment evidence is expected to exist.
PAYMENT_CHECK_STAGES = frozenset({"Payroll Processing", "Paid", "Reconciled"})


def assess(
    case: Case,
    review: ReconciliationReadOut,
    policy: late_payment.Policy,
    now: datetime,
    db: Session,
):
    snapshot = review.snapshot
    freshness = "not_compared" if snapshot is None else "stale" if snapshot.stale else "current"
    reasons = []

    def add(code, message, kind):
        reasons.append({"code": code, "message": message, "kind": kind})

    # Payment can only be checked once Payroll has the Case. Before that, a missing
    # comparison is the normal state, not an exception (client feedback 13 Nov 2026:
    # every Case showed the same "Verify payment evidence" prompt).
    awaiting_payment = (
        snapshot is None
        and case.stage not in PAYMENT_CHECK_STAGES
        and not referenced_payments(db, case)
        # Money already allocated to the Case must still be checked, whatever the stage.
        and db.scalar(
            select(AllocationProposalLine.proposal_id)
            .where(AllocationProposalLine.case_id == case.id)
            .limit(1)
        )
        is None
    )
    if awaiting_payment:
        add(
            "PAYMENT_NOT_EXPECTED_YET",
            "The request is still before Payroll Processing. Record approval and HR/Payroll "
            "progress before checking for payment.",
            "information",
        )
    if freshness != "current" and not awaiting_payment:
        add(
            "ASSESSMENT_PENDING",
            "Payment evidence has not been compared."
            if snapshot is None
            else "Payment evidence changed; the previous comparison is awaiting refresh.",
            "pending",
        )
    elif snapshot is not None:
        for finding in snapshot.findings:
            if finding.blocking and finding.state == "open":
                add(
                    finding.id,
                    finding.explanation,
                    "pending" if finding.id in UNCERTAIN else "action",
                )

    late = late_payment.evaluate(case, policy, now)
    if late.state == "late":
        add("PAYMENT_LATE", late_payment.reason_text(late), "action")
    elif late.state == "missing_due_date":
        add("PAYMENT_DATE_MISSING", late_payment.reason_text(late), "pending")
    elif late.state == "not_configured":
        add(
            "LATE_POLICY_NOT_CONFIGURED",
            "The delayed-payment threshold is not configured.",
            "pending",
        )

    latest = review.investigation.entries[-1] if review.investigation.entries else None
    if latest and latest.status in {"awaiting_finance", "awaiting_payment"}:
        add(
            "FINANCE_FOLLOW_UP",
            "Awaiting finance feedback."
            if latest.status == "awaiting_finance"
            else "Awaiting supplementary payment.",
            "action",
        )

    # A reopened Case keeps its evidence, so nothing above need flag it. The recorded
    # reason is the open question until reconciliation is completed again.
    if case.financial_recheck_reason and case.stage != "Reconciled":
        add("RECHECK_REQUIRED", f"Reopened for recheck: {case.financial_recheck_reason}", "action")

    ps_policy = governance.evaluate_ps_code(db, case, now)
    if ps_policy["missing"]:
        add(
            "PS_CODE_REQUIRED",
            f"PS code is required from stage {ps_policy['required_from_stage']} by policy "
            f"version {ps_policy['policy_version']}; record the evidenced PS Code.",
            "action",
        )
    elif not case.ps_code:
        if ps_policy["policy_version"] == 0:
            add(
                "PS_CODE_NOT_RECORDED",
                "PS code is not recorded; no mandatory-stage policy is configured.",
                "information",
            )
        else:
            add(
                "PS_CODE_NOT_REQUIRED",
                "PS code is not recorded; the effective policy does not yet require it.",
                "information",
            )

    not_due = bool(
        snapshot
        and not snapshot.stale
        and snapshot.comparison.kind == "missing"
        and case.expected_payment_date
        and case.expected_payment_date_source
        and case.expected_payment_date > now.astimezone(SYDNEY).date()
        and not any(
            r["kind"] != "information"
            and r["code"] not in {"NO_PAYMENT_MATCH", "AMOUNT_DIFFERENCE"}
            for r in reasons
        )
    )
    if not_due:
        for reason in reasons:
            if reason["code"] in {"NO_PAYMENT_MATCH", "AMOUNT_DIFFERENCE"}:
                reason["kind"] = "information"
        state = "not_due"
    elif any(r["kind"] == "action" for r in reasons):
        state = "needs_action"
    elif any(r["kind"] == "pending" for r in reasons):
        state = "pending_verification"
    elif awaiting_payment:
        state = "not_due"
    else:
        state = "no_open_exception"

    next_action = None
    if state in {"needs_action", "pending_verification"}:
        next_action = {
            "code": "review_payment" if state == "needs_action" else "verify_evidence",
            "label": "Review payment exception"
            if state == "needs_action"
            else "Verify payment evidence",
            "href": f"/cases/{case.id}#case-payment-review",
        }
    return PaymentAssessmentOut(
        state=state,
        reasons=reasons,
        freshness=freshness,
        case_version=case.version,
        comparison_version=snapshot.run_version if snapshot else None,
        expected=snapshot.expected.amount if snapshot and not snapshot.stale else None,
        actual=snapshot.actual.amount if snapshot and not snapshot.stale else None,
        variance=snapshot.comparison.variance if snapshot and not snapshot.stale else None,
        amount_basis=snapshot.actual.basis if snapshot else None,
        policy_version=policy.version,
        policy_versions={
            **governance.effective_versions(db, now),
            # Report the exact policy rows used above if publication raced this read.
            "late_payment": policy.version,
            "ps_code": ps_policy["policy_version"],
        },
        late_payment=late.model_dump(mode="json"),
        next_action=next_action,
        evaluated_at=iso_utc(now),
    )
