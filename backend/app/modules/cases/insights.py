"""Insights combine a current-work snapshot with retained historical metrics.

The workload snapshot shares the exact risk rules and filters used by the work
queue: it excludes Reconciled and Deprecated Cases, includes Paid Cases until
they are Reconciled, and does not change with the selected historical period.
Activity and completion instead use retained audit events and Case history, so
events for Deprecated Cases remain visible in their historical date range.
"""

from datetime import UTC, date, datetime, time, timedelta
from math import ceil
from statistics import mean, median
from typing import Literal
from uuid import UUID

from sqlalchemy import String, cast, func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.audit.models import AuditEvent
from app.modules.cases.attention import REASON_PRIORITY, read_attention
from app.modules.cases.models import Case
from app.modules.cases.service import SYDNEY
from app.modules.cases.workflow import Stage
from app.modules.payroll.models import CasePayrollCycle
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal


def report_period(
    now: datetime, days: int, start_date: date | None, end_date: date | None
) -> tuple[date, date]:
    """Inclusive Sydney calendar dates; presets remain backwards compatible."""
    today = now.astimezone(SYDNEY).date()
    if start_date is None and end_date is None:
        return today - timedelta(days=days - 1), today
    fields: dict[str, str] = {}
    if start_date is None:
        fields["query.start_date"] = "Choose a start date."
    if end_date is None:
        fields["query.end_date"] = "Choose an end date."
    if start_date is not None and end_date is not None:
        if start_date > end_date:
            fields["query.end_date"] = "End date must be on or after start date."
        elif (end_date - start_date).days >= 366:
            fields["query.end_date"] = "Choose a range of up to 366 calendar days."
        if end_date > today:
            fields["query.end_date"] = "End date cannot be after today in Sydney."
    if fields or start_date is None or end_date is None:
        raise ApiError(422, "VALIDATION_ERROR", "Check the report dates.", fields=fields)
    return start_date, end_date


def read_insights(
    db: Session,
    principal: Principal,
    now: datetime,
    *,
    cycle_id: UUID | None = None,
    days: int = 30,
    scope: Literal["me", "team"] | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> dict:
    """Return a current workload snapshot plus period-scoped history.

    ``cycle_id`` scopes both parts by the Case's current payroll-cycle
    assignment. ``start_date``/``end_date`` (or ``days``) scope only activity
    and completion; they never turn the current workload into a historical
    snapshot.
    """
    team = require_operations(principal)
    scope = scope or ("team" if "case_supervisor" in principal.capabilities else "me")
    if scope == "team":
        require_capability(principal, "case_supervisor")
    start, end = report_period(now, days, start_date, end_date)
    person = principal.user_id if scope == "me" else None
    # The list service already evaluates all matching records before paging. Request its
    # complete team-sized slice so aggregates cannot depend on a UI page size.
    maximum = (
        db.scalar(select(func.count()).select_from(Case).where(Case.operations_team_id == team))
        or 0
    )
    page = read_attention(
        db,
        principal,
        now,
        q=None,
        stage=None,
        owner_user_id=person,
        blocked=None,
        kind=None,
        limit=maximum,
        offset=0,
        include="all",
        sort="attention",
        cycle_id=cycle_id,
        active_only=True,
    )
    owners: dict[str, dict] = {}
    ages = {"0-7": 0, "8-30": 0, "31+": 0}
    open_ages: list[float] = []
    invalid_open_ages = 0
    overdue = due_today = 0
    for row in page["items"]:
        created_at = datetime.fromisoformat(row["created_at"])
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=UTC)
        elapsed = (now.astimezone(UTC) - created_at.astimezone(UTC)).total_seconds()
        if elapsed >= 0:
            open_ages.append(elapsed)
        else:
            invalid_open_ages += 1
        owner = owners.setdefault(
            row["owner_user_id"],
            {
                "user_id": row["owner_user_id"],
                "display_name": row["owner"] or "Former colleague",
                "active": row["owner_active"],
                "total": 0,
                "needs_attention": 0,
                "overdue": 0,
                "due_today": 0,
                "risks": {key: 0 for key in REASON_PRIORITY},
                "stages": {stage.value: 0 for stage in Stage},
                "ages": {key: 0 for key in ages},
            },
        )
        owner["total"] += 1
        owner["stages"][row["stage"]] += 1
        owner["ages"][row["age_bucket"]] += 1
        ages[row["age_bucket"]] += 1
        codes = {reason["code"] for reason in row["reasons"]}
        if codes:
            owner["needs_attention"] += 1
        for code in codes:
            owner["risks"][code] += 1
        if row["next_action_due_state"] == "overdue":
            owner["overdue"] += 1
            overdue += 1
        elif row["next_action_due_state"] == "due_today":
            owner["due_today"] += 1
            due_today += 1
    return {
        "scope": scope,
        "scope_user_id": str(person) if person else None,
        "evaluated_on": page["evaluated_on"],
        "evaluated_at": page["evaluated_at"],
        "timezone": page["timezone"],
        "cycle_id": str(cycle_id) if cycle_id else None,
        "total": page["matching_cases"],
        "needs_attention": page["needs_attention"],
        "overdue": overdue,
        "due_today": due_today,
        "risks": page["counts"],
        "ages": ages,
        "average_open_age_seconds": round(mean(open_ages), 2) if open_ages else None,
        "open_age_sample_count": len(open_ages),
        "open_age_excluded_count": invalid_open_ages,
        "stages": page["stage_counts"],
        "unknown_payroll": page["unknown_payroll"],
        "unknown_payment": page["unknown_payment"],
        "activity": read_activity(
            db, team, now, cycle_id=cycle_id, start=start, end=end, actor_id=person
        ),
        "completion": read_completion(
            db, team, now, cycle_id=cycle_id, start=start, end=end, actor_id=person
        ),
        "owners": sorted(
            owners.values(),
            key=lambda owner: (-owner["total"], owner["display_name"], owner["user_id"]),
        ),
    }


ACTIVITY_KINDS = {
    "case.created": "created",
    "case.action_completed": "completed",
    "case.owner_transferred": "transferred",
}


def read_activity(
    db: Session,
    team: UUID,
    now: datetime,
    *,
    cycle_id: UUID | None,
    start: date,
    end: date,
    actor_id: UUID | None = None,
):
    days = (end - start).days + 1
    until = datetime.combine(end + timedelta(days=1), time.min, SYDNEY).astimezone(UTC)
    statement = (
        select(AuditEvent)
        .join(Case, cast(Case.id, String) == AuditEvent.entity_id)
        .where(
            AuditEvent.operations_team_id == team,
            Case.operations_team_id == team,
            AuditEvent.entity_kind == "case",
            AuditEvent.event_type.in_(ACTIVITY_KINDS),
            AuditEvent.occurred_at >= datetime.combine(start, time.min, SYDNEY).astimezone(UTC),
            AuditEvent.occurred_at < until,
            AuditEvent.occurred_at <= now.astimezone(UTC),
        )
    )
    if cycle_id:
        statement = statement.join(CasePayrollCycle, CasePayrollCycle.case_id == Case.id).where(
            CasePayrollCycle.cycle_id == cycle_id
        )
    if actor_id:
        statement = statement.where(AuditEvent.actor_user_id == actor_id)
    events = list(db.scalars(statement.order_by(AuditEvent.occurred_at)))
    daily = {
        (start + timedelta(days=index)).isoformat(): {
            "created": 0,
            "completed": 0,
            "transferred": 0,
        }
        for index in range(days)
    }
    names = AccountReader(db).display_names({event.actor_user_id for event in events})
    contributors = {}
    totals = {key: 0 for key in ACTIVITY_KINDS.values()}
    for event in events:
        occurred = event.occurred_at
        if occurred.tzinfo is None:
            occurred = occurred.replace(tzinfo=UTC)
        day = occurred.astimezone(SYDNEY).date().isoformat()
        if day not in daily:
            continue
        kind = ACTIVITY_KINDS[event.event_type]
        daily[day][kind] += 1
        totals[kind] += 1
        person = contributors.setdefault(
            str(event.actor_user_id),
            {
                "user_id": str(event.actor_user_id),
                "display_name": names.get(event.actor_user_id) or "Former colleague",
                "created": 0,
                "completed": 0,
                "transferred": 0,
            },
        )
        person[kind] += 1
    return {
        "start": start.isoformat(),
        "end": end.isoformat(),
        "days": days,
        "totals": totals,
        "daily": [{"date": day, **counts} for day, counts in daily.items()],
        "contributors": sorted(
            contributors.values(),
            key=lambda person: (
                -sum(person[key] for key in ACTIVITY_KINDS.values()),
                person["display_name"],
            ),
        ),
    }


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def read_completion(
    db: Session,
    team: UUID,
    now: datetime,
    *,
    cycle_id: UUID | None,
    start: date,
    end: date,
    actor_id: UUID | None = None,
) -> dict:
    """Elapsed calendar time, never inferred working hours or an individual performance score.

    A completion needs a real transition in audit history. Attribution follows its
    actor, not today's owner. Only cases still Reconciled contribute; reopening and
    missing/invalid history remain visible rather than being treated as zero time.
    Cycle membership is the case's current assignment, matching the workload report.
    """
    first = datetime.combine(start, time.min, SYDNEY).astimezone(UTC)
    until = datetime.combine(end + timedelta(days=1), time.min, SYDNEY).astimezone(UTC)
    last = now.astimezone(UTC)
    cases_query = select(Case.id, Case.created_at, Case.stage, Case.owner_user_id).where(
        Case.operations_team_id == team
    )
    events_query = (
        select(AuditEvent)
        .join(Case, cast(Case.id, String) == AuditEvent.entity_id)
        .where(
            Case.operations_team_id == team,
            AuditEvent.operations_team_id == team,
            AuditEvent.entity_kind == "case",
            AuditEvent.after_values["stage"].as_string() == Stage.RECONCILED.value,
        )
    )
    if cycle_id:
        cases_query = cases_query.join(CasePayrollCycle, CasePayrollCycle.case_id == Case.id).where(
            CasePayrollCycle.cycle_id == cycle_id
        )
        events_query = events_query.join(
            CasePayrollCycle, CasePayrollCycle.case_id == Case.id
        ).where(CasePayrollCycle.cycle_id == cycle_id)
    cases = {str(row.id): row for row in db.execute(cases_query)}
    latest: dict[str, AuditEvent] = {}
    for event in db.scalars(events_query):
        if event.before_values.get("stage") not in {
            stage.value for stage in Stage if stage != Stage.RECONCILED
        }:
            continue  # An initial/repeated snapshot is not a traceable completion transition.
        previous = latest.get(event.entity_id)
        key = (event.after_values.get("version", 0), _utc(event.occurred_at), str(event.id))
        if previous is None or key > (
            previous.after_values.get("version", 0),
            _utc(previous.occurred_at),
            str(previous.id),
        ):
            latest[event.entity_id] = event
    exclusions = {"reopened": 0, "invalid_timestamps": 0}
    samples: list[float] = []
    for case_id, event in latest.items():
        if actor_id and event.actor_user_id != actor_id:
            continue
        ended = _utc(event.occurred_at)
        if not (first <= ended < until and ended <= last):
            continue
        case = cases[case_id]
        if case.stage != Stage.RECONCILED.value:
            exclusions["reopened"] += 1
            continue
        elapsed = (ended - _utc(case.created_at)).total_seconds()
        if elapsed < 0:
            exclusions["invalid_timestamps"] += 1
            continue
        samples.append(elapsed)
    samples.sort()
    missing = sum(
        row.stage == Stage.RECONCILED.value
        and case_id not in latest
        and (actor_id is None or row.owner_user_id == actor_id)
        for case_id, row in cases.items()
    )
    return {
        "average_seconds": round(mean(samples), 2) if samples else None,
        "median_seconds": round(median(samples), 2) if samples else None,
        "p90_seconds": round(samples[ceil(len(samples) * 0.9) - 1], 2) if samples else None,
        "sample_count": len(samples),
        "excluded_count": sum(exclusions.values()),
        "missing_history_count": missing,
        "exclusions": exclusions,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "attribution": "completed_by_you" if actor_id else "team",
        "definition": (
            "Elapsed calendar time from case creation to its latest recorded transition "
            "to Reconciled, "
            "for cases still Reconciled whose completion falls in the selected Sydney-date period. "
            "Includes waiting time; not working hours. P90 uses nearest-rank. Personal results use "
            "the completion actor; cycle filters use current assignment. Excluded counts cover "
            "reopened cases and invalid durations in this period. Missing history counts currently "
            "Reconciled cases with no recorded transition (personally owned cases in My insights); "
            "these cannot be assigned to a completion period."
        ),
    }
