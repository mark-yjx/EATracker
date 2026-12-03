"""Recorded time in the current stage, independent of any business SLA."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deadlines import as_utc, utc_string
from app.modules.audit.models import AuditEvent
from app.modules.cases.service import SYDNEY
from app.modules.cases.workflow import REAPPROVAL_STAGES, Stage


def current_stage_times(
    db: Session, team: UUID, stages: dict[int, str], now: datetime
) -> dict[int, dict]:
    """Read the current stage entry. Edits and same-stage rechecks do not reset age.

    Version orders changes even when several are recorded at the same instant.
    Legacy records without a matching stage event remain unknown. These are
    recording times, not inferred dates of an approval in an external system.
    """
    if not stages:
        return {}
    before = AuditEvent.before_values["stage"].as_string()
    after = AuditEvent.after_values["stage"].as_string()
    changes = (
        select(
            AuditEvent.entity_id.label("case_id"),
            after.label("stage"),
            before.label("previous_stage"),
            AuditEvent.after_values,
            AuditEvent.occurred_at,
            func.row_number()
            .over(
                partition_by=AuditEvent.entity_id,
                order_by=(
                    AuditEvent.after_values["version"].as_integer().desc(),
                    AuditEvent.occurred_at.desc(),
                    AuditEvent.id.desc(),
                ),
            )
            .label("position"),
        )
        .where(
            AuditEvent.entity_kind == "case",
            AuditEvent.operations_team_id == team,
            AuditEvent.entity_id.in_([str(key) for key in stages]),
            after.is_not(None),
            or_(before != after, AuditEvent.event_type == "case.created"),
        )
        .subquery()
    )
    result = {}
    for entry in db.execute(select(changes).where(changes.c.position == 1)):
        case_id = int(entry.case_id)
        recorded_at = as_utc(entry.occurred_at)
        if entry.stage != stages[case_id] or recorded_at > as_utc(now):
            continue
        result[case_id] = {
            "stage_recorded_at": utc_string(recorded_at),
            "days_in_stage": (
                now.astimezone(SYDNEY).date() - recorded_at.astimezone(SYDNEY).date()
            ).days,
        }
        if entry.stage == Stage.REQUESTED and entry.previous_stage in REAPPROVAL_STAGES:
            fields = [
                label
                for key, label in (
                    ("approved_hours", "approved hours"),
                    ("agreed_rate", "agreed rate"),
                )
                if key in entry.after_values
            ]
            if fields:
                result[case_id]["reapproval_fields"] = fields
    return result
