import json
import re
from collections.abc import Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.audit.chain import append_chain_entry
from app.modules.audit.models import AuditEvent
from app.modules.audit.schemas import AuditEventOut
from app.modules.auth.ports import Clock
from app.security.policies import require_capability, require_case_team
from app.security.principal import Principal

EntityKind = Literal[
    "case",
    "account",
    "ea_rule",
    "payment_import",
    "reconciliation",
    "payroll",
    "email_intake",
    "review_policy",
    "allocation",
    "late_policy",
    "ps_policy",
]
Value = str | int | bool | Decimal | date | datetime | UUID | None
Snapshot = Mapping[str, Value]
CASE_FIELDS = frozenset(
    {
        "subject",
        "description",
        "business_reference",
        "payment_id",
        "approved_hours",
        "agreed_rate",
        "work_start_date",
        "work_end_date",
        "expected_pay_cycle",
        "ps_code",
        "chartfield",
        "actual_paid_on",
        "financial_recheck_reason",
        "expected_payment_date",
        "expected_payment_date_source",
        "stage",
        "owner_user_id",
        "version",
        "external_outcome",
        "deprecated",
        "archived",
        "outcome_reference",
        "outcome_source",
        "blocker_id",
        "blocker_description",
        "resolved",
        "resolved_at",
        "resolution_note",
        "blocker_kind",
        "resolution_status",
        "evidence_reference",
        "evidence_ids",
        "note_format",
        "review_of_id",
        "review_note",
        "submission_id",
        "base_ea",
        "above_ea",
        "source",
        "import_id",
        "import_row_number",
        "import_row_id",
        "payment_reference",
        "file_format",
        "canonical_version",
        "action_id",
        "action_description",
        "action_deadline",
        "action_deadline_source",
        "action_status",
        "action_responsible_user_id",
        "payroll_cycle_id",
        "payroll_cycle_label",
        "evidence_id",
        "evidence_sha256",
        "evidence_filename",
        "evidence_media_type",
        "evidence_size_bytes",
        "evidence_version",
        "email_intake_id",
        "email_sha256",
        "email_part_id",
        "email_source_kind",
        "is_deprecated",
        "deprecated_at",
        "deprecated_by_user_id",
        "deprecation_reason",
        "restored_at",
        "restored_by_user_id",
        "restoration_reason",
    }
)
ACCOUNT_FIELDS = frozenset({"active", "version"})
EA_RULE_FIELDS = frozenset(
    {
        "rate",
        "effective_from",
        "effective_to",
        "source_reference",
        "formula_version",
        "rounding_version",
        "validation_status",
        "lifecycle_state",
        "supersedes_rule_id",
        "expected_lifecycle_version",
        "validation_evidence",
    }
)
PAYMENT_IMPORT_FIELDS = frozenset(
    {
        "source_name",
        "source_reference",
        "coverage_status",
        "row_count",
        "imported_count",
        "duplicate_count",
        "conflict_count",
    }
)
RECONCILIATION_FIELDS = frozenset(
    {
        "case_id",
        "run_version",
        "case_version",
        "calculation_result_id",
        "expected_basis",
        "expected_amount",
        "actual_amount",
        "variance",
        "match_status",
        "coverage_status",
        "aggregation_method",
        "actual_payment_ids",
        "submission_id",
        "investigation_version",
        "run_id",
        "status",
        "finance_contact",
        "evidence_reference",
        "evidence_ids",
        "note_format",
        "review_of_id",
    }
)
PAYROLL_FIELDS = frozenset(
    {
        "version",
        "warning_days",
        "escalation_contact",
        "special_deadline",
        "special_label",
        "special_source",
        "label",
        "period_start",
        "period_end",
        "cutoff",
        "pay_date",
        "source",
        "active",
    }
)
EMAIL_INTAKE_FIELDS = frozenset({"sha256", "size_bytes", "import_id", "part_id", "source_kind"})
ALLOCATION_FIELDS = frozenset(
    {
        "payment_id",
        "proposal_id",
        "source_token",
        "base_version",
        "ledger_version",
        "status",
        "changed_case_ids",
    }
)
REVIEW_POLICY_FIELDS = frozenset(
    {
        "version",
        "confirmed",
        "amount_basis",
        "currency",
        "threshold",
        "boundary",
        "confirmation_reference",
        "updated_at",
        "updated_by_user_id",
        "submission_id",
        "effective_at",
        "previous_version",
        "preview_id",
    }
)
LATE_POLICY_FIELDS = frozenset(
    {
        "version",
        "follow_up_after_days",
        "day_basis",
        "decision_reference",
        "updated_at",
        "updated_by_user_id",
        "effective_at",
        "previous_version",
        "preview_id",
    }
)
PS_POLICY_FIELDS = LATE_POLICY_FIELDS | {"required_from_stage"}
CRITICAL_FIELDS = frozenset(
    {"approved_hours", "agreed_rate", "base_ea", "above_ea", "is_deprecated"}
)


def _snapshot(value: Snapshot, allowed: frozenset[str]) -> dict:
    if set(value) - allowed:
        raise ValueError("Audit snapshot contains unsupported fields.")
    result = {}
    for key, item in value.items():
        if isinstance(item, Decimal):
            if not item.is_finite():
                raise ValueError("Audit decimals must be finite.")
            item = str(item)
        elif isinstance(item, UUID):
            item = str(item)
        elif isinstance(item, datetime):
            if item.tzinfo is None or item.utcoffset() is None:
                raise ValueError("Audit snapshot timestamps must be timezone-aware.")
            item = item.astimezone(UTC).isoformat(timespec="microseconds")
        elif isinstance(item, date):
            item = item.isoformat()
        elif item is not None and not isinstance(item, (str, int, bool)):
            raise ValueError("Audit snapshots accept only business scalar values.")
        result[key] = item
    if len(json.dumps(result, ensure_ascii=False).encode()) > 16384:
        raise ValueError("Audit snapshot is too large.")
    return result


def _scope(principal: Principal, entity_kind: EntityKind, team_id: UUID | None) -> None:
    if entity_kind == "case":
        if team_id is None:
            raise ValueError("Case history requires the case's trusted team ID.")
        require_case_team(principal, team_id)
    elif entity_kind == "account":
        require_capability(principal, "account_admin")
        if team_id is not None:
            raise ValueError("Account administration history has no case team scope.")
    elif entity_kind == "ea_rule":
        require_capability(principal, "ea_rule_admin")
    elif entity_kind in {"review_policy", "late_policy", "ps_policy"}:
        require_capability(principal, "account_admin")
        if team_id is not None:
            raise ValueError("Policy administration history has no case team scope.")
    elif entity_kind == "payment_import":
        if team_id is None:
            raise ValueError("Payment import history requires its trusted team ID.")
        require_case_team(principal, team_id)
    elif entity_kind in {"reconciliation", "payroll", "email_intake", "allocation"}:
        if team_id is None:
            raise ValueError("Reconciliation history requires its trusted team ID.")
        require_case_team(principal, team_id)
    else:
        raise ValueError("Unsupported audit entity kind.")


def append_event(
    db: Session,
    principal: Principal,
    clock: Clock,
    *,
    entity_kind: EntityKind,
    entity_id: str,
    event_type: str,
    before_values: Snapshot,
    after_values: Snapshot,
    operations_team_id: UUID | None = None,
    reason: str | None = None,
) -> AuditEventOut:
    """Flush in the caller's transaction; never begin/commit a separate transaction.

    Principal/clock/entity/team/snapshots come from server dependencies and loaded
    business records. The business service checks its expected version before this
    call, then commits business changes and this event together. Do not catch an
    audit failure and subsequently commit the business changes.
    """
    _scope(principal, entity_kind, operations_team_id)
    if not entity_id or len(entity_id) > 128 or entity_id != entity_id.strip():
        raise ValueError("Invalid audit entity ID.")
    if (
        len(event_type) > 64
        or re.fullmatch(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+", event_type) is None
        or not event_type.startswith(entity_kind + ".")
    ):
        raise ValueError("Invalid audit event type.")
    allowed = {
        "case": CASE_FIELDS,
        "account": ACCOUNT_FIELDS,
        "ea_rule": EA_RULE_FIELDS,
        "payment_import": PAYMENT_IMPORT_FIELDS,
        "reconciliation": RECONCILIATION_FIELDS,
        "payroll": PAYROLL_FIELDS,
        "email_intake": EMAIL_INTAKE_FIELDS,
        "review_policy": REVIEW_POLICY_FIELDS,
        "late_policy": LATE_POLICY_FIELDS,
        "ps_policy": PS_POLICY_FIELDS,
        "allocation": ALLOCATION_FIELDS,
    }[entity_kind]
    before, after = _snapshot(before_values, allowed), _snapshot(after_values, allowed)
    if before == after:
        raise ValueError("An audit change must contain different before/after values.")
    reason = reason.strip() if reason else None
    if reason and len(reason) > 2000:
        raise ValueError("Audit reason is too long.")
    critical = (
        entity_kind in {"account", "ea_rule", "review_policy", "late_policy", "ps_policy"}
        or event_type in {"case.deprecated", "case.archived", "case.restored"}
        or bool(before)
        and any(before.get(field) != after.get(field) for field in CRITICAL_FIELDS)
    )
    if critical and not reason:
        raise ApiError(422, "AUDIT_REASON_REQUIRED", "A reason is required for this change.")
    now = clock()
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Audit clock must return a timezone-aware server timestamp.")
    event = AuditEvent(
        entity_kind=entity_kind,
        entity_id=entity_id,
        event_type=event_type,
        actor_user_id=principal.user_id,
        operations_team_id=operations_team_id,
        occurred_at=now.astimezone(UTC),
        before_values=before,
        after_values=after,
        reason=reason,
    )
    db.add(event)
    db.flush()
    append_chain_entry(db, event)
    return AuditEventOut.model_validate(event)


def list_events(
    db: Session,
    principal: Principal,
    *,
    entity_kind: EntityKind,
    entity_id: str,
    operations_team_id: UUID | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[AuditEventOut]:
    """Business route must first load/authorise the target entity, including its team."""
    _scope(principal, entity_kind, operations_team_id)
    if not 1 <= limit <= 200 or offset < 0:
        raise ValueError("Invalid history pagination.")
    query = select(AuditEvent).where(
        AuditEvent.entity_kind == entity_kind,
        AuditEvent.entity_id == entity_id,
        AuditEvent.operations_team_id == operations_team_id,
    )
    query = query.order_by(AuditEvent.occurred_at, AuditEvent.id).limit(limit).offset(offset)
    return [AuditEventOut.model_validate(event) for event in db.scalars(query)]
