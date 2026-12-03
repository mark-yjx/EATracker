"""Translate Case records and audit events into the responses shown to staff.

Blocker status is derived from the ordered review history, including withdrawn
requests. Deadline states use Sydney calendar dates and the supplied clock.
"""

from datetime import datetime
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from app.core.deadlines import as_utc, deadline_state
from app.modules.accounts.access import AccountReader
from app.modules.audit.schemas import AuditEventOut
from app.modules.cases.models import (
    ACTION_ACTIVE,
    Case,
    CaseAction,
    CaseBlocker,
    CaseBlockerResolution,
)
from app.modules.cases.schemas import (
    ActionOut,
    BlockerOut,
    BlockerResolutionOut,
    DueEvaluation,
    HistoryEventOut,
)

EDITABLE_FIELDS = (
    "subject",
    "description",
    "business_reference",
    "approved_hours",
    "agreed_rate",
    "work_start_date",
    "work_end_date",
    "expected_pay_cycle",
    "ps_code",
    "chartfield",
    "expected_payment_date",
    "expected_payment_date_source",
)


def blocker_out(blocker: CaseBlocker, case: Case, *, db: Session | None = None) -> BlockerOut:
    entries = sorted(blocker.resolution_entries, key=lambda entry: entry.case_version)
    names = (
        AccountReader(db).display_names({entry.actor_user_id for entry in entries}) if db else {}
    )
    latest = entries[-1] if entries else None
    request = next((entry for entry in reversed(entries) if entry.review_of_id is None), None)
    withdrawals = _withdrawal_ids(entries)
    withdrawn = latest is not None and latest.id in withdrawals
    reviewed = latest if latest and latest.review_of_id and not withdrawn else None
    return BlockerOut(
        id=blocker.id,
        case_id=blocker.case_id,
        description=blocker.description,
        created_by_user_id=blocker.created_by_user_id,
        created_at=blocker.created_at,
        updated_at=blocker.updated_at,
        resolved_at=blocker.resolved_at,
        resolved_by_user_id=blocker.resolved_by_user_id,
        resolution_note=request.note if request else blocker.resolution_note,
        kind=blocker.kind,
        resolution_status=("withdrawn" if withdrawn else latest.status)
        if latest
        else ("legacy_resolved" if blocker.resolved_at else "open"),
        evidence_reference=request.evidence_reference if request else None,
        evidence_ids=[UUID(value) for value in request.evidence_ids] if request else [],
        note_format=request.note_format if request else "plain",
        submitted_by_user_id=request.actor_user_id if request else None,
        submitted_by_name=names.get(request.actor_user_id, "Former colleague") if request else None,
        submitted_at=request.created_at if request else None,
        reviewed_by_user_id=reviewed.actor_user_id if reviewed else None,
        reviewed_by_name=names.get(reviewed.actor_user_id, "Former colleague")
        if reviewed
        else None,
        reviewed_at=reviewed.created_at if reviewed else None,
        review_note=reviewed.note if reviewed else None,
        resolution_entries=[
            BlockerResolutionOut(
                id=entry.id,
                submission_id=entry.submission_id,
                status="withdrawn" if entry.id in withdrawals else entry.status,
                note=entry.note,
                note_format=entry.note_format,
                evidence_reference=entry.evidence_reference,
                evidence_ids=[UUID(value) for value in entry.evidence_ids],
                actor_name=names.get(entry.actor_user_id, "Former colleague"),
                blocker_description=entry.blocker_description,
                actor_user_id=entry.actor_user_id,
                review_of_id=entry.review_of_id,
                created_at=entry.created_at,
            )
            for entry in entries
        ],
        is_resolved=blocker.resolved_at is not None,
        case_version=case.version,
    )


def _withdrawal_ids(entries: list[CaseBlockerResolution]) -> set[UUID]:
    """Entries by which a submitter took their own pending request back.

    A withdrawal is stored as the request's own author returning it for changes.
    Reviewers can never be the author (SELF_REVIEW_FORBIDDEN), so this pairing only
    ever means a withdrawal; it needs no new stored status.
    """
    authors = {entry.id: entry.actor_user_id for entry in entries}
    return {
        entry.id
        for entry in entries
        if entry.review_of_id is not None
        and entry.status == "changes_requested"
        and authors.get(entry.review_of_id) == entry.actor_user_id
    }


SYDNEY = ZoneInfo("Australia/Sydney")


DUE_RULE_VERSION = "due-v2-minute"  # exact instant, Sydney calendar grouping


ACTION_HISTORY_FIELDS = ("action_description", "action_deadline", "action_deadline_source")


def due_state(deadline: datetime | None, now: datetime) -> str:
    return deadline_state(deadline, now)


def action_out(
    case: Case,
    action: CaseAction,
    now: datetime,
    names: dict[UUID, str],
    states: dict[UUID, bool],
) -> ActionOut:
    """Present one action. `names` and `states` must cover the responsible user."""
    active = action.status == ACTION_ACTIVE
    responsible = case.owner_user_id if active else action.responsible_user_id_at_completion
    if responsible is None:  # pragma: no cover - the completion check constraint forbids it
        raise RuntimeError("A completed action must record who was responsible.")
    today = now.astimezone(SYDNEY).date()
    return ActionOut(
        id=action.id,
        case_id=action.case_id,
        description=action.description,
        deadline=as_utc(action.deadline) if action.deadline else None,
        deadline_source=action.deadline_source,
        status=action.status,
        due_state=due_state(action.deadline, now) if active else None,
        due_evaluation=DueEvaluation(
            evaluated_on=today, evaluated_at=now, timezone=SYDNEY.key, rule_version=DUE_RULE_VERSION
        )
        if active
        else None,
        responsible_user_id=responsible,
        responsible_display_name=names.get(responsible),
        responsible_active=states.get(responsible, False),
        created_by_user_id=action.created_by_user_id,
        created_at=action.created_at,
        updated_by_user_id=action.updated_by_user_id,
        updated_at=action.updated_at,
        completed_by_user_id=action.completed_by_user_id,
        completed_at=action.completed_at,
        completion_note=action.completion_note,
        case_version=case.version,
    )


def _history_out(event: AuditEventOut, names: dict[UUID, str]) -> HistoryEventOut:
    """Present one shared audit event in the case history format."""
    before, after = event.before_values, event.after_values
    changes: dict[str, dict] = {}
    if event.event_type != "case.created":
        for field in (
            *EDITABLE_FIELDS,
            "stage",
            "owner_user_id",
            "payroll_cycle_id",
            "blocker_description",
            *ACTION_HISTORY_FIELDS,
            "deprecated",
            "archived",
        ):
            if field in after and before.get(field) != after[field]:
                changes[field] = {"old": before.get(field), "new": after[field]}
        if after.get("resolved") is True:
            changes["blocker_resolved"] = {"old": False, "new": True}
    details: dict[str, Any] = {}
    if "outcome_source" in after:
        details = {
            "source": after["outcome_source"],
            "reference": after.get("outcome_reference"),
            "note": after.get("external_outcome"),
        }
    elif "blocker_id" in after:
        details = {
            key: after[key]
            for key in (
                "blocker_id",
                "blocker_kind",
                "resolution_status",
                "evidence_reference",
                "evidence_ids",
                "note_format",
                "review_of_id",
                "submission_id",
            )
            if key in after
        }
    elif "evidence_id" in after:
        details = {key: value for key, value in after.items() if key.startswith("evidence_")}
    elif "action_id" in after:
        details = {
            "action_id": after["action_id"],
            "responsible_user_id": after.get("action_responsible_user_id"),
        }
    elif event.event_type == "case.owner_transferred":
        details = {
            "previous_owner_display_name": names.get(UUID(str(before["owner_user_id"]))),
            "new_owner_display_name": names.get(UUID(str(after["owner_user_id"]))),
        }
    elif event.event_type == "case.payroll_cycle_selected":
        details = {
            "previous_cycle_label": before.get("payroll_cycle_label"),
            "new_cycle_label": after.get("payroll_cycle_label"),
        }
    elif event.event_type == "case.created" and after.get("source") in {
        "csv_import",
        "email_import",
    }:
        details = {
            field: after[field]
            for field in (
                "source",
                "import_id",
                "import_row_number",
                "import_row_id",
                "payment_reference",
                "file_format",
                "canonical_version",
                "email_intake_id",
                "email_sha256",
                "email_part_id",
                "email_source_kind",
            )
            if field in after
        }
    return HistoryEventOut(
        id=event.id,
        event_type=event.event_type,
        actor_user_id=event.actor_user_id,
        actor_display_name=names.get(event.actor_user_id),
        occurred_at=event.occurred_at,
        case_version=after["version"],
        changes=changes,
        reason=event.reason,
        details=details,
    )
