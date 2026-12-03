from datetime import datetime, timedelta
from math import ceil
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deadlines import as_utc
from app.core.errors import ApiError
from app.modules.accounts.models import OperationsTeam
from app.modules.audit import service as audit
from app.modules.cases import queries as case_queries
from app.modules.cases import service as cases
from app.modules.payroll.models import CasePayrollCycle, PayrollCycle, PayrollSettings
from app.modules.payroll.schemas import (
    CasePayrollOut,
    CycleAssignment,
    CycleOut,
    CycleValues,
    CycleWrite,
    RiskReason,
    SettingsOut,
    SettingsValues,
    SettingsWrite,
)
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

SYDNEY = ZoneInfo("Australia/Sydney")


def settings_out(row: PayrollSettings | None) -> SettingsOut:
    values = {key: getattr(row, key) for key in SettingsValues.model_fields} if row else {}
    if values.get("special_deadline"):
        values["special_deadline"] = as_utc(values["special_deadline"])
    return SettingsOut.model_validate({"version": row.version if row else 0, **values})


def cycle_out(row: PayrollCycle) -> CycleOut:
    values = {key: getattr(row, key) for key in CycleValues.model_fields}
    values["cutoff"] = as_utc(values["cutoff"])
    return CycleOut.model_validate({"id": row.id, "version": row.version, **values})


def _conflict():
    return ApiError(
        409,
        "PAYROLL_VERSION_CONFLICT",
        "Payroll settings changed. Reload and review before saving.",
    )


def _lock_team(db: Session, principal: Principal) -> UUID:
    team = require_operations(principal)
    require_capability(principal, "case_supervisor")
    db.scalar(select(OperationsTeam).where(OperationsTeam.id == team).with_for_update())
    return team


def save_settings(
    db: Session, principal: Principal, data: SettingsWrite, now: datetime
) -> SettingsOut:
    try:
        team = _lock_team(db, principal)
        row = db.get(PayrollSettings, team)
        before = settings_out(row)
        if data.expected_version != before.version:
            raise _conflict()
        values = {key: getattr(data, key) for key in SettingsValues.model_fields}
        # Older clients do not send the optional contact when editing reminder days.
        if "escalation_contact" not in data.model_fields_set:
            values.pop("escalation_contact")
        if row is None:
            row = PayrollSettings(operations_team_id=team, version=1, **values)
            db.add(row)
        else:
            for key, value in values.items():
                setattr(row, key, value)
            row.version += 1
        db.flush()
        result = settings_out(row)
        audit.append_event(
            db,
            principal,
            lambda: now,
            entity_kind="payroll",
            entity_id=str(team),
            event_type="payroll.settings_updated",
            operations_team_id=team,
            before_values=before.model_dump(exclude={"timezone", "day_basis"}),
            after_values=result.model_dump(exclude={"timezone", "day_basis"}),
            reason=data.reason,
        )
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def save_cycle(
    db: Session, principal: Principal, cycle_id: UUID, data: CycleWrite, now: datetime
) -> CycleOut:
    try:
        team = _lock_team(db, principal)
        row = db.get(PayrollCycle, cycle_id)
        if row is not None and row.operations_team_id != team:
            raise ApiError(404, "NOT_FOUND", "Payroll cycle not found.")
        if data.expected_version != (row.version if row else 0):
            raise _conflict()
        before = cycle_out(row).model_dump(exclude={"id"}) if row else {}
        values = {key: getattr(data, key) for key in CycleValues.model_fields}
        if row is None:
            row = PayrollCycle(id=cycle_id, operations_team_id=team, version=1, **values)
            db.add(row)
        else:
            for key, value in values.items():
                setattr(row, key, value)
            row.version += 1
        db.flush()
        result = cycle_out(row)
        audit.append_event(
            db,
            principal,
            lambda: now,
            entity_kind="payroll",
            entity_id=str(cycle_id),
            event_type="payroll.cycle_updated",
            operations_team_id=team,
            before_values=before,
            after_values=result.model_dump(exclude={"id"}),
            reason=data.reason,
        )
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


# Stages at or after payroll receiving the Case: no submission cutoff left to meet.
REMINDER_INACTIVE_STAGES = frozenset({"Payroll Processing", "Paid", "Reconciled"})


def evaluate(
    case, cycle: PayrollCycle | None, settings: PayrollSettings | None, now: datetime
) -> CasePayrollOut:
    now = as_utc(now)
    today = now.astimezone(SYDNEY).date()
    result = CasePayrollOut(
        case_id=case.id,
        case_version=case.version,
        cycle=cycle_out(cycle) if cycle else None,
        settings=settings_out(settings),
        state="not_configured",
        explanation="Select a sourced payroll cycle and configure the team's reminder days.",
        evaluated_on=today,
        evaluated_at=now,
        reasons=[],
    )
    if case.stage in REMINDER_INACTIVE_STAGES:
        # The cutoff is a submission deadline. Once payroll has the Case (Payroll
        # Processing) or it is recorded as Paid/Reconciled, the reminder no longer
        # helps Operations act in time and only adds noise to "Needs attention".
        result.state = "not_applicable"
        result.explanation = (
            f"Case is recorded as {case.stage}; submission deadline reminders "
            "are not active. This does not verify payment."
        )
        return result
    if settings is None or settings.warning_days is None:
        return result
    dates = []
    if cycle is not None and cycle.active:
        dates.append(("payroll_cutoff", cycle.label, cycle.cutoff, cycle.source))
    if settings.special_deadline:
        dates.append(
            (
                "special_deadline",
                settings.special_label or "Special deadline",
                settings.special_deadline,
                settings.special_source or "",
            )
        )
    for code, label, deadline, source in dates:
        deadline = as_utc(deadline)
        local_deadline = deadline.astimezone(SYDNEY)
        days = (local_deadline.date() - today).days
        # Calendar-day warning: preserve local wall time across DST changes.
        warning_begins = local_deadline - timedelta(days=settings.warning_days)
        if now >= warning_begins:
            result.reasons.append(
                RiskReason(
                    code=code,
                    label=label,
                    deadline=deadline,
                    source=source,
                    state="past_cutoff"
                    if now >= deadline
                    else "cutoff_today"
                    if days == 0
                    else "approaching_cutoff",
                    days_remaining=days,
                    minutes_remaining=ceil((deadline - now).total_seconds() / 60),
                )
            )
    if result.reasons:
        result.state = "attention"
        result.explanation = (
            "A configured deadline needs attention. This is not evidence of missed payment."
        )
    elif cycle is not None and cycle.active:
        result.state = "scheduled"
        result.explanation = "The selected cutoff is outside the configured reminder window."
    if not cycle or not cycle.active:
        result.explanation += " No active payroll cycle is selected; its risk remains unknown."
    return result


def read_case(db: Session, principal: Principal, case_id: int, now: datetime) -> CasePayrollOut:
    team = require_operations(principal)
    case = cases.get_case(db, principal, case_id, read_only=True)
    assignment = db.get(CasePayrollCycle, case_id)
    cycle = (
        db.get(PayrollCycle, assignment.cycle_id) if assignment and assignment.cycle_id else None
    )
    if cycle is not None and cycle.operations_team_id != team:
        cycle = None
    return evaluate(case, cycle, db.get(PayrollSettings, team), now)


def assign_cycle(
    db: Session, principal: Principal, case_id: int, data: CycleAssignment, now: datetime
) -> CasePayrollOut:
    team = require_operations(principal)
    try:
        # Same team lock order as configuration; prevents assigning a concurrently disabled cycle.
        db.scalar(select(OperationsTeam).where(OperationsTeam.id == team).with_for_update())
        case = case_queries.get_case(db, team, case_id, lock=True)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "Case not found.")
        if case.version != data.expected_case_version:
            raise cases._version_conflict(db, case, now)
        cycle = db.get(PayrollCycle, data.cycle_id) if data.cycle_id else None
        if data.cycle_id and (not cycle or cycle.operations_team_id != team or not cycle.active):
            raise ApiError(422, "VALIDATION_ERROR", "Choose an active payroll cycle in your team.")
        row = db.get(CasePayrollCycle, case.id)
        previous = row.cycle_id if row else None
        if previous == data.cycle_id:
            raise ApiError(400, "NO_CHANGES", "This payroll cycle is already selected.")
        if row is None:
            row = CasePayrollCycle(case_id=case.id, cycle_id=data.cycle_id)
            db.add(row)
        else:
            row.cycle_id = data.cycle_id
        previous_cycle = db.get(PayrollCycle, previous) if previous else None
        cases._save(
            db,
            principal,
            case,
            "case.payroll_cycle_selected",
            now,
            before={
                "payroll_cycle_id": previous,
                "payroll_cycle_label": previous_cycle.label if previous_cycle else None,
            },
            after={
                "payroll_cycle_id": data.cycle_id,
                "payroll_cycle_label": cycle.label if cycle else None,
            },
            reason=data.reason,
        )
        result = read_case(db, principal, case_id, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
