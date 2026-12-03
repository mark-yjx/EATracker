"""Delayed-payment follow-up, separate from pre-cutoff payroll risk (Phase 3 R31, A27).

A Case is late when its evidenced expected payment date has passed by more than the
configured number of Australia/Sydney calendar days and payment is not confirmed.
The due date comes only from recorded evidence, never from an email receipt, an
import time or a task creation date; a missing date is a visible data gap. The
threshold is configurable; no number of days is asserted as the client's policy,
and until one is configured the follow-up state says so. Once paid, historical
lateness stays visible without asking for action.
"""

from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deadlines import SYDNEY
from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.audit.service import append_event
from app.modules.cases.models import Case, LatePaymentPolicy
from app.modules.cases.schemas import LatePaymentOut, LatePaymentPolicyIn, LatePaymentPolicyOut
from app.modules.review_policy.cutover import require_legacy_write_allowed
from app.modules.review_policy.effective import effective_row, require_no_pending_revision
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

DAY_BASIS = "sydney_calendar_days"
# Stages in which payment is expected soon enough that a missing date is a gap.
DUE_DATE_EXPECTED = {"Submitted to HR", "Payroll Processing"}
PAID = {"Paid", "Reconciled"}


@dataclass(frozen=True)
class Policy:
    version: int
    follow_up_after_days: int | None  # None: not configured


def current_policy(db: Session, now: datetime | None = None) -> Policy:
    row = effective_row(db, LatePaymentPolicy, now or datetime.now(UTC))
    return Policy(row.version, row.follow_up_after_days) if row else Policy(0, None)


def evaluate(case: Case, policy: Policy, now: datetime) -> LatePaymentOut:
    due = case.expected_payment_date
    base = {
        "expected_payment_date": due,
        "expected_payment_date_source": case.expected_payment_date_source,
        "follow_up_after_days": policy.follow_up_after_days,
        "day_basis": DAY_BASIS,
        "policy_version": policy.version,
    }
    if case.stage in PAID:
        paid_day = case.actual_paid_on
        late_by = (paid_day - due).days if paid_day and due else None
        state = (
            "paid_late"
            if late_by is not None and late_by > 0
            else "paid_on_time"
            if late_by is not None
            else "paid"
        )
        return LatePaymentOut(state=state, elapsed_days=late_by, **base)
    if due is None:
        state = "missing_due_date" if case.stage in DUE_DATE_EXPECTED else "not_applicable"
        return LatePaymentOut(state=state, elapsed_days=None, **base)
    elapsed = (now.astimezone(SYDNEY).date() - due).days
    if policy.follow_up_after_days is None:
        state = "not_configured"
    elif elapsed > policy.follow_up_after_days:
        state = "late"
    else:
        state = "not_late"
    return LatePaymentOut(state=state, elapsed_days=elapsed, **base)


def reason_text(result: LatePaymentOut) -> str | None:
    """The work-queue reason for a Case that needs delayed-payment follow-up."""
    if result.state == "late":
        return (
            f"Payment not confirmed {result.elapsed_days} Sydney day(s) after the expected "
            f"payment date {_label(result.expected_payment_date)} "
            f"(source: {result.expected_payment_date_source}); follow-up needed."
        )
    if result.state == "missing_due_date":
        return "No evidenced expected payment date; record it with its source."
    return None


def _label(day: date | None) -> str:
    return day.strftime("%d %b %Y") if day else "unknown"


# ---------------- configuration ----------------


def _policy_out(db: Session, row: LatePaymentPolicy | None) -> LatePaymentPolicyOut:
    if row is None:
        return LatePaymentPolicyOut(
            version=0,
            configured=False,
            follow_up_after_days=None,
            day_basis=DAY_BASIS,
            decision_reference=None,
            reason=None,
            updated_at=None,
            updated_by=None,
        )
    names = AccountReader(db).display_names({row.changed_by_user_id})
    return LatePaymentPolicyOut(
        version=row.version,
        configured=True,
        follow_up_after_days=row.follow_up_after_days,
        day_basis=row.day_basis,
        decision_reference=row.decision_reference,
        reason=row.reason,
        updated_at=row.created_at,
        updated_by=names.get(row.changed_by_user_id),
    )


def _latest(db: Session) -> LatePaymentPolicy | None:
    return db.scalar(select(LatePaymentPolicy).order_by(LatePaymentPolicy.version.desc()).limit(1))


def read_policy(
    db: Session, principal: Principal, now: datetime | None = None
) -> LatePaymentPolicyOut:
    if "account_admin" not in principal.capabilities:
        require_operations(principal)
    return _policy_out(db, effective_row(db, LatePaymentPolicy, now or datetime.now(UTC)))


def history(db: Session, principal: Principal) -> list[LatePaymentPolicyOut]:
    if "account_admin" not in principal.capabilities:
        require_operations(principal)
    rows = db.scalars(select(LatePaymentPolicy).order_by(LatePaymentPolicy.version))
    return [_policy_out(db, row) for row in rows]


def update_policy(
    db: Session,
    principal: Principal,
    data: LatePaymentPolicyIn,
    *,
    now: datetime,
    effective_at: datetime | None = None,
    preview_id: str | None = None,
    commit: bool = True,
    publication_required: bool = False,
) -> LatePaymentPolicyOut:
    """Append a new version. Configuration is not a business approval (R30/R31)."""
    require_capability(principal, "account_admin")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Application clock must return a timezone-aware timestamp.")
    now = now.astimezone(UTC)
    try:
        require_legacy_write_allowed(publication_required)
        if db.get_bind().dialect.name == "postgresql":
            from sqlalchemy import text

            db.execute(text("SELECT pg_advisory_xact_lock(724911, 31)"))
        latest = _latest(db)
        require_no_pending_revision(latest, now)
        current = latest.version if latest else 0
        if data.expected_version != current:
            raise ApiError(
                409,
                "VERSION_CONFLICT",
                "The delayed-payment policy changed. Refresh before trying again.",
                details={"current_version": current},
            )
        if latest and latest.follow_up_after_days == data.follow_up_after_days:
            raise ApiError(409, "POLICY_UNCHANGED", "The submitted threshold is already current.")
        row = LatePaymentPolicy(
            version=current + 1,
            follow_up_after_days=data.follow_up_after_days,
            day_basis=DAY_BASIS,
            decision_reference=data.decision_reference,
            reason=data.reason,
            changed_by_user_id=principal.user_id,
            created_at=now,
            effective_at=effective_at or now,
        )
        db.add(row)
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="late_policy",
            entity_id=str(row.version),
            event_type="late_policy.threshold_updated",
            before_values=_audit_snapshot(latest),
            after_values={
                **_audit_snapshot(row),
                "effective_at": effective_at or now,
                "previous_version": current,
                "preview_id": preview_id,
            },
            reason=data.reason,
        )
        result = _policy_out(db, row)
        if commit:
            db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def _audit_snapshot(row: LatePaymentPolicy | None) -> dict:
    """Preserve the stored actor and timestamp; never invent an old audit event."""
    if row is None:
        return {
            "version": 0,
            "follow_up_after_days": None,
            "day_basis": DAY_BASIS,
            "decision_reference": None,
            "updated_at": None,
            "updated_by_user_id": None,
        }
    created_at = row.created_at
    if created_at.tzinfo is None:
        # SQLite drops timezone information; this service writes UTC only.
        created_at = created_at.replace(tzinfo=UTC)
    return {
        "version": row.version,
        "follow_up_after_days": row.follow_up_after_days,
        "day_basis": row.day_basis,
        "decision_reference": row.decision_reference,
        "updated_at": created_at,
        "updated_by_user_id": row.changed_by_user_id,
    }
