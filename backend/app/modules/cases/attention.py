"""Filtered, team-wide attention list. Pagination never changes the counts.

By default only Cases with an attention reason are listed, newest update first.
The workspace list asks for every matching Case (include="all") and a sort order;
sorting happens here, after every Case's reasons are known, so pages stay correct.
"""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deadlines import as_utc, deadline_label, deadline_state, utc_string
from app.modules.accounts.access import AccountReader
from app.modules.cases import late_payment, queries, service
from app.modules.cases.models import Case
from app.modules.cases.schemas import iso_utc
from app.modules.cases.stage_timing import current_stage_times
from app.modules.cases.workflow import Stage
from app.modules.payments.service import get_reconciliation
from app.modules.payroll.models import CasePayrollCycle, PayrollCycle, PayrollSettings
from app.modules.payroll.service import evaluate
from app.modules.review_policy.effective import cached_policy_reads
from app.security.policies import require_operations
from app.security.principal import Principal

# Reasons break ties after urgent deadlines. Cases without an urgent deadline keep
# the previous reason order, with blocked/unowned work first and missing inputs last.
REASON_PRIORITY = (
    "blocked",
    "inactive_owner",
    "payroll_risk",
    "late_payment",
    "action_due",
    "payment_review",
    "payment_verification",
    "finance_follow_up",
    "reapproval_required",
    "missing_information",
)
SORTS = ("attention", "deadline", "updated", "stage", "stage_age")
PRIORITY_WINDOW_DAYS = 3
DEADLINE_PRIORITY = {"overdue": 0, "due_today": 1, "due_soon": 2}
STAGE_ORDER = {stage.value: index for index, stage in enumerate(Stage)}


def _rank(code: str) -> int:
    return REASON_PRIORITY.index(code) if code in REASON_PRIORITY else len(REASON_PRIORITY)


def read_attention(db: Session, principal: Principal, now: datetime, **filters) -> dict:
    # Every Case is assessed against the same policies at the same instant.
    with cached_policy_reads(db):
        return _read_attention(db, principal, now, **filters)


def _read_attention(
    db: Session,
    principal: Principal,
    now: datetime,
    *,
    q: str | None,
    stage: str | None,
    owner_user_id: UUID | None,
    blocked: bool | None,
    kind: str | None,
    limit: int,
    offset: int,
    include: str = "attention",
    sort: str | None = None,
    cycle_id: UUID | None = None,
    active_only: bool = False,
    action_status: str | None = None,
    age_bucket: str | None = None,
) -> dict:
    team = require_operations(principal)
    records = list(
        db.scalars(
            select(Case)
            .where(
                *queries._case_conditions(
                    team, q=q, stage=None, owner_user_id=owner_user_id, blocked=blocked
                )
            )
            .order_by(Case.updated_at.desc(), Case.id.desc())
        )
    )
    ids = {case.id for case in records}
    actions = service._active_actions(db, ids)
    reader = AccountReader(db)
    owner_ids = {case.owner_user_id for case in records}
    names, active = reader.display_names(owner_ids), reader.active_states(owner_ids)
    # Phase 3 R29: an owner who left the team or lost Operations access also needs a
    # Supervisor handover, not only a deactivated account.
    eligible = queries.eligible_owners(db, team, owner_ids)
    late_policy = late_payment.current_policy(db, now)
    settings = db.get(PayrollSettings, team)
    cycles = {
        cycle.id: cycle
        for cycle in db.scalars(select(PayrollCycle).where(PayrollCycle.operations_team_id == team))
    }
    assigned = (
        {
            row.case_id: row.cycle_id
            for row in db.scalars(select(CasePayrollCycle).where(CasePayrollCycle.case_id.in_(ids)))
        }
        if ids
        else {}
    )
    today = now.astimezone(service.SYDNEY).date()
    records = [
        case
        for case in records
        if (not cycle_id or assigned.get(case.id) == cycle_id)
        and (not active_only or case.stage != Stage.RECONCILED)
        and (
            not action_status
            or (
                (action := actions.get(case.id)) is not None
                and action.deadline is not None
                and _due_state(action.deadline, now) == action_status
            )
        )
        and (not age_bucket or case_age_bucket(case.created_at, today) == age_bucket)
    ]
    # Facets retain all filters except the stage itself, matching the workspace convention.
    stage_counts = {value.value: 0 for value in Stage}
    for case in records:
        stage_counts[case.stage] = stage_counts.get(case.stage, 0) + 1
    # Recorded stage entry for every matching Case, before filtering and pagination:
    # re-approval returns, the waiting summary and the stage-age order all need it.
    timing = current_stage_times(db, team, {case.id: case.stage for case in records}, now)
    bottlenecks = _bottlenecks(records, timing)
    records = [case for case in records if not stage or case.stage == stage]
    counts = dict.fromkeys(REASON_PRIORITY, 0)
    items = []
    needs_attention = 0
    delayed_payments = 0
    unknown_payroll = 0
    unknown_payment = 0
    # Without a configured threshold no Case is called delayed; the dates that have
    # already passed are counted separately so the setup gap is visible.
    past_expected_unconfigured = 0
    for case in records:
        reasons: list[dict] = []

        def add(code: str, text: str, reasons=reasons):
            reasons.append({"code": code, "text": text})

        if case.open_blockers:
            add("blocked", "Open blocker: " + "; ".join(b.description for b in case.open_blockers))
        if not active.get(case.owner_user_id, False):
            add("inactive_owner", "Owner is inactive; a Supervisor handover is needed.")
        elif not eligible.get(case.owner_user_id, False):
            add(
                "inactive_owner",
                "Owner no longer has Operations access in this team; "
                "a Supervisor handover is needed.",
            )
        if case.stage not in {"Paid", "Reconciled"}:
            missing = [
                label
                for field, label in (
                    ("approved_hours", "hours"),
                    ("agreed_rate", "agreed rate"),
                    ("work_start_date", "work start"),
                    ("work_end_date", "work end"),
                )
                if getattr(case, field) is None
            ]
            if missing:
                add("missing_information", "Missing calculation inputs: " + ", ".join(missing))
        changed_terms = timing.get(case.id, {}).get("reapproval_fields")
        if changed_terms:
            add(
                "reapproval_required",
                f"Changed after approval: {' and '.join(changed_terms)}. "
                "Recalculate the Above EA amount and obtain a new approval before HR submission.",
            )
        late = late_payment.evaluate(case, late_policy, now)
        if late.state == "late":
            delayed_payments += 1
        elif late.state == "not_configured" and (late.elapsed_days or 0) > 0:
            past_expected_unconfigured += 1
        late_reason = late_payment.reason_text(late)
        if late_reason:
            add("late_payment", late_reason)
        action = actions.get(case.id)
        action_priority = _deadline_priority(action.deadline if action else None, now)
        if action and action_priority:
            add(
                "action_due",
                {
                    "overdue": "Action overdue: ",
                    "due_today": "Action due today: ",
                    "due_soon": f"Action due within {PRIORITY_WINDOW_DAYS} days: ",
                }[action_priority]
                + action.description,
            )
        cycle_id = assigned.get(case.id)
        risk = evaluate(case, cycles.get(cycle_id) if cycle_id else None, settings, now)
        if risk.state == "not_configured" or not risk.cycle or not risk.cycle.active:
            if risk.state != "not_applicable":
                unknown_payroll += 1
        for reason in risk.reasons:
            add(
                "payroll_risk",
                # Present the same Sydney deadline instant used in risk evaluation.
                f"{reason.label}: {reason.state.replace('_', ' ')} · "
                f"{deadline_label(reason.deadline)}. Source: {reason.source}",
            )
        # Only current, sourced commitments contribute to ordering. Submission
        # deadlines stop applying at Payroll Processing; completed actions are absent.
        dates: list[tuple[datetime, str]] = []
        payroll_dates = []
        if action and action.deadline:
            dates.append((as_utc(action.deadline), "Next action"))
        if risk.state != "not_applicable":
            if risk.cycle and risk.cycle.active:
                payroll_dates.append(
                    ("payroll_cutoff", risk.cycle.cutoff, risk.cycle.label, risk.cycle.source)
                )
            if settings and settings.special_deadline:
                payroll_dates.append(
                    (
                        "special_deadline",
                        settings.special_deadline,
                        settings.special_label or "Special deadline",
                        settings.special_source,
                    )
                )
        # Show a sourced cutoff even before a reminder threshold is configured.
        # Only the existing configured policy contributes urgency and list ordering.
        if settings and settings.warning_days is not None:
            dates.extend((as_utc(deadline), label) for _, deadline, label, _ in payroll_dates)
        # Keep the configured late-payment threshold authoritative. Historical
        # lateness on a paid Case and an unknown expected date are not overdue work.
        if late.state == "late" and late.expected_payment_date:
            dates.append((as_utc(late.expected_payment_date), "Expected payment date"))
        nearest = min(dates, key=lambda candidate: candidate[0]) if dates else None
        payroll_nearest = (
            min(payroll_dates, key=lambda candidate: as_utc(candidate[1]))
            if payroll_dates
            else None
        )
        priority = _deadline_priority(nearest[0] if nearest else None, now)
        review = get_reconciliation(
            db,
            principal,
            case.id,
            commit=False,
            include_workflow=False,
            now=now,
            loaded_case=case,
        )
        assessment = review.assessment
        if assessment is None:
            raise RuntimeError("A timed reconciliation read must include its assessment.")
        pending = [r.message for r in assessment.reasons if r.kind == "pending"]
        if pending:
            unknown_payment += 1
            for message in pending:
                add("payment_verification", message)
        for reason in assessment.reasons:
            if reason.kind == "action" and reason.code != "PAYMENT_LATE":
                add(
                    "finance_follow_up" if reason.code == "FINANCE_FOLLOW_UP" else "payment_review",
                    reason.message,
                )
        for category in {r["code"] for r in reasons}:
            counts[category] += 1
        if reasons:
            needs_attention += 1
        listed = bool(reasons) or (include == "all" and not kind)
        matches_kind = (
            late.state == "late"
            if kind == "confirmed_delay"
            else not kind or any(r["code"] == kind for r in reasons)
        )
        stage_time = timing.get(case.id, {})
        if listed and matches_kind:
            if sort:
                reasons.sort(key=lambda r: _rank(r["code"]))
            contacts = []
            if risk.reasons and risk.settings.escalation_contact:
                contacts.append(
                    {"label": "Payroll escalation", "value": risk.settings.escalation_contact}
                )
            if any(
                reason.code == "FINANCE_FOLLOW_UP" and reason.kind == "action"
                for reason in assessment.reasons
            ):
                entry = review.investigation.entries[-1]
                if entry.finance_contact:
                    contacts.append(
                        {"label": "Investigation contact", "value": entry.finance_contact}
                    )
            items.append(
                {
                    "case_id": case.id,
                    "payment_id": case.payment_id,
                    "subject": case.subject,
                    "stage": case.stage,
                    "owner": names.get(case.owner_user_id),
                    "follow_up_contacts": contacts,
                    "owner_user_id": str(case.owner_user_id),
                    "owner_active": active.get(case.owner_user_id, False),
                    "next_action": action.description if action else None,
                    "next_action_deadline": utc_string(action.deadline)
                    if action and action.deadline
                    else None,
                    "next_action_due_state": _due_state(action.deadline, now)
                    if action and action.deadline
                    else None,
                    "payroll_deadline": utc_string(payroll_nearest[1]) if payroll_nearest else None,
                    "payroll_deadline_label": payroll_nearest[2] if payroll_nearest else None,
                    "payroll_deadline_source": payroll_nearest[3] if payroll_nearest else None,
                    "payroll_state": risk.state,
                    "deadline": utc_string(nearest[0]) if nearest else None,
                    "deadline_label": nearest[1] if nearest else None,
                    "deadline_priority": priority,
                    "updated_at": iso_utc(case.updated_at),
                    "created_at": iso_utc(case.created_at),
                    "age_bucket": case_age_bucket(case.created_at, today),
                    "cycle_id": str(assigned[case.id]) if case.id in assigned else None,
                    "pay_cycle": case.expected_pay_cycle,
                    "stage_recorded_at": stage_time.get("stage_recorded_at"),
                    "days_in_stage": stage_time.get("days_in_stage"),
                    "reasons": reasons,
                    "payment_assessment": assessment.model_dump(mode="json"),
                    "_updated": case.updated_at,
                }
            )
    if sort:
        items.sort(key=_sort_key(sort))
    for item in items:
        item.pop("_updated")
    visible = items[offset : offset + limit]
    return {
        "items": visible,
        "total": len(items),
        "counts": counts,
        "needs_attention": needs_attention,
        "matching_cases": len(records),
        "stage_counts": stage_counts,
        "unknown_payroll": unknown_payroll,
        "delayed_payments": delayed_payments,
        "late_policy_configured": late_policy.follow_up_after_days is not None,
        "past_expected_unconfigured": past_expected_unconfigured,
        "bottlenecks": bottlenecks,
        "unknown_payment": unknown_payment,
        "limit": limit,
        "offset": offset,
        "evaluated_on": now.astimezone(service.SYDNEY).date().isoformat(),
        "evaluated_at": utc_string(now),
        "timezone": "Australia/Sydney",
        "priority_window_days": PRIORITY_WINDOW_DAYS,
    }


def _bottlenecks(records: list[Case], timing: dict[int, dict]) -> list[dict]:
    """Open Cases per stage with the longest recorded wait. Facts only: no SLA is implied."""
    result = []
    for value in Stage:
        if value == Stage.RECONCILED:
            continue
        waiting = [case for case in records if case.stage == value]
        days = [
            timing[case.id]["days_in_stage"]
            for case in waiting
            if timing.get(case.id, {}).get("days_in_stage") is not None
        ]
        result.append(
            {
                "stage": value.value,
                "count": len(waiting),
                "longest_days": max(days) if days else None,
                "unrecorded": len(waiting) - len(days),
            }
        )
    return result


def case_age_bucket(created_at: datetime, today: date) -> str:
    created = created_at if created_at.tzinfo else created_at.replace(tzinfo=UTC)
    age = max(0, (today - created.astimezone(service.SYDNEY).date()).days)
    return "0-7" if age <= 7 else "8-30" if age <= 30 else "31+"


def _due_state(deadline: datetime, now: datetime) -> str:
    return deadline_state(deadline, now)


def _deadline_priority(deadline: datetime | date | None, now: datetime) -> str | None:
    state = deadline_state(deadline, now)
    if state in {"overdue", "due_today"}:
        return state
    if deadline and as_utc(deadline).astimezone(service.SYDNEY).date() <= (
        now.astimezone(service.SYDNEY).date() + timedelta(days=PRIORITY_WINDOW_DAYS)
    ):
        return "due_soon"
    return None


def _sort_key(sort: str):
    """Order the listed Cases. Ties fall back to the newest update, then the Case number."""

    def newest(item: dict) -> tuple[float, int]:
        updated = item["_updated"]
        if updated.tzinfo is None:  # SQLite returns naive UTC
            updated = updated.replace(tzinfo=UTC)
        return (-updated.timestamp(), -item["case_id"])

    def deadline(item: dict) -> tuple[bool, str]:
        return (item["deadline"] is None, item["deadline"] or "")

    if sort == "attention":
        return lambda item: (
            DEADLINE_PRIORITY.get(item["deadline_priority"], len(DEADLINE_PRIORITY)),
            item["deadline"] if item["deadline_priority"] else "",
            not item["reasons"],
            min((_rank(r["code"]) for r in item["reasons"]), default=len(REASON_PRIORITY)),
            *deadline(item),
            *newest(item),
        )
    if sort == "deadline":
        return lambda item: (*deadline(item), *newest(item))
    if sort == "stage_age":
        # Longest recorded wait first; unknown stage starts last, never treated as zero.
        return lambda item: (
            item["days_in_stage"] is None,
            -(item["days_in_stage"] or 0),
            *newest(item),
        )
    if sort == "stage":
        return lambda item: (STAGE_ORDER.get(item["stage"], len(STAGE_ORDER)), *newest(item))
    return newest
