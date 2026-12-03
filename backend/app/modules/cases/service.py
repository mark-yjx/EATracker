"""Business rules for payment cases.

Each write is ONE transaction with ONE commit. Authentication has already
opened it on the shared Session and holds the account and session locks; the
case change and its audit event are committed together with it, or nothing is.

Every write function builds its response first and commits last. Failures
before commit roll back the business change and history together. If a commit
acknowledgement is lost, callers must read current state before retrying. The
routes never commit after a write. This service decides commit and rollback
and never begins a second transaction.
"""

import hashlib
import json
from collections.abc import Iterable
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from sqlalchemy.orm.exc import StaleDataError

from app.core.deadlines import as_utc, utc_string
from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.accounts.locking import require_account_change_lock
from app.modules.audit import service as audit
from app.modules.audit.schemas import AuditEventOut
from app.modules.cases import late_payment, queries, workflow
from app.modules.cases.models import (
    ACTION_ACTIVE,
    ACTION_COMPLETED,
    Case,
    CaseAction,
    CaseBlocker,
    CaseBlockerResolution,
    IdempotencyKey,
    PaymentIdSequence,
)
from app.modules.cases.projections import (
    EDITABLE_FIELDS,
    SYDNEY,
    _history_out,
    action_out,
    blocker_out,
)
from app.modules.cases.schemas import (
    ActionComplete,
    ActionCreate,
    ActionOut,
    ActionUpdate,
    BlockerCreate,
    BlockerOut,
    BlockerReview,
    BlockerUpdate,
    BlockerWithdraw,
    CaseArchive,
    CaseCreate,
    CaseDeprecationReceipt,
    CaseOut,
    CaseOwnerOut,
    CaseRestore,
    CaseTransfer,
    CaseUpdate,
    HistoryEventOut,
)
from app.modules.cases.workflow import Stage
from app.modules.evidence.service import bind_evidence
from app.modules.imports.models import CaseImportReference
from app.modules.payments.assessment_refresh import commit_with_refresh, queue_refresh
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

CREATE_OPERATION = "cases.create"
ENTITY = "case"
CENT = Decimal("0.01")
HISTORY_PAGE = 200  # the shared audit service returns at most this many events per call

# These cannot be cleared by an update. Every other editable field is optional
# and is cleared by sending null.
REQUIRED_FIELDS = frozenset({"subject", "description"})


# ---------------- errors ----------------


def field_error(field: str, message: str) -> ApiError:
    """A 422 for one request body field. `message` must not contain submitted values."""
    return ApiError(
        422, "VALIDATION_ERROR", "Check the request fields.", fields={f"body.{field}": message}
    )


def _not_found() -> ApiError:
    # Also used for a case owned by another team, so its existence is not revealed.
    return ApiError(404, "NOT_FOUND", "The requested case was not found.")


def _version_conflict(db: Session, case: Case, now: datetime | None = None) -> ApiError:
    return ApiError(
        409,
        "CASE_VERSION_CONFLICT",
        "This case was changed by someone else. Review the latest version, then try again.",
        details={"current": case_out(db, case, now=now).model_dump(mode="json")},
    )


# ---------------- output helpers ----------------


def _display_names(db: Session, user_ids: Iterable[UUID]) -> dict[UUID, str]:
    return AccountReader(db).display_names(set(user_ids))


# ---------------- current action helpers (EA-48) ----------------


def _import_references(db: Session, case_ids: Iterable[int]) -> dict[int, str]:
    """The Payment Reference each imported Case was created from, as typed in the file."""
    ids = set(case_ids)
    if not ids:
        return {}
    rows = db.execute(
        select(CaseImportReference.case_id, CaseImportReference.payment_reference).where(
            CaseImportReference.case_id.in_(ids)
        )
    )
    return {case_id: reference for case_id, reference in rows}


def _active_actions(db: Session, case_ids: Iterable[int]) -> dict[int, CaseAction]:
    ids = set(case_ids)
    if not ids:
        return {}
    rows = db.scalars(
        select(CaseAction).where(CaseAction.case_id.in_(ids), CaseAction.status == ACTION_ACTIVE)
    )
    return {action.case_id: action for action in rows}


def case_out(
    db: Session,
    case: Case,
    names: dict[UUID, str] | None = None,
    owner_states: dict[UUID, bool] | None = None,
    *,
    now: datetime | None = None,
    active_actions: dict[int, CaseAction] | None = None,
    import_references: dict[int, str] | None = None,
    owner_eligibility: dict[UUID, bool] | None = None,
    late_policy: late_payment.Policy | None = None,
) -> CaseOut:
    """The case as the API shows it. `now` is the request's clock reading; it falls
    back to the wall clock only for error details built without a request time."""
    if names is None:
        names = _display_names(db, [case.owner_user_id])
    if owner_states is None:
        owner_states = AccountReader(db).active_states({case.owner_user_id})
    now = now or datetime.now(UTC)
    if active_actions is None:
        active_actions = _active_actions(db, [case.id])
    action = active_actions.get(case.id)
    if import_references is None:
        import_references = _import_references(db, [case.id])
    if owner_eligibility is None:
        owner_eligibility = queries.eligible_owners(
            db, case.operations_team_id, [case.owner_user_id]
        )
    open_blockers = case.open_blockers
    deprecated_by = case.deprecated_by_user_id
    if deprecated_by is not None and deprecated_by not in names:
        names = {**names, **_display_names(db, [deprecated_by])}
    return CaseOut(
        id=case.id,
        payment_id=case.payment_id,
        subject=case.subject,
        description=case.description,
        business_reference=case.business_reference,
        import_reference=import_references.get(case.id),
        approved_hours=case.approved_hours,
        agreed_rate=case.agreed_rate,
        work_start_date=case.work_start_date,
        work_end_date=case.work_end_date,
        expected_pay_cycle=case.expected_pay_cycle,
        ps_code=case.ps_code,
        chartfield=case.chartfield,
        stage=case.stage,
        allowed_next_stages=workflow.allowed_targets(Stage(case.stage)),
        owner_user_id=case.owner_user_id,
        owner_display_name=names.get(case.owner_user_id),
        owner_active=owner_states[case.owner_user_id],
        is_blocked=bool(open_blockers),
        open_blockers=[blocker_out(b, case, db=db) for b in open_blockers],
        source=case.source,
        created_by_user_id=case.created_by_user_id,
        created_at=case.created_at,
        updated_at=case.updated_at,
        version=case.version,
        current_action=action_out(case, action, now, names, owner_states) if action else None,
        deprecated=case.deprecated_at is not None,
        deprecated_at=case.deprecated_at,
        deprecated_by_user_id=deprecated_by,
        deprecated_by_display_name=names.get(deprecated_by) if deprecated_by else None,
        deprecation_reason=case.deprecation_reason,
        archived=case.deprecated_at is not None,
        archived_at=case.deprecated_at,
        archived_by_user_id=deprecated_by,
        archived_by_display_name=names.get(deprecated_by) if deprecated_by else None,
        archive_reason=case.deprecation_reason,
        owner_needs_assignment=not owner_eligibility.get(case.owner_user_id, False),
        paid_at=case.paid_at,
        actual_paid_on=case.actual_paid_on,
        financial_recheck_reason=case.financial_recheck_reason,
        expected_payment_date=case.expected_payment_date,
        expected_payment_date_source=case.expected_payment_date_source,
        late_payment=late_payment.evaluate(
            case, late_policy or late_payment.current_policy(db, now), now
        ),
    )


def _audit_value(value: Any) -> Any:
    # Hours and rates are stored with two decimal places; history records them the same way.
    return value.quantize(CENT) if isinstance(value, Decimal) else value


def _request_hash(data: CaseCreate) -> str:
    canonical = json.dumps(data.model_dump(mode="json"), sort_keys=True)
    return hashlib.sha256(canonical.encode()).hexdigest()


# ---------------- shared write steps ----------------


def _load_current(
    db: Session, team_id: UUID, case_id: int, expected_version: int, now: datetime
) -> Case:
    case = queries.get_case(db, team_id, case_id)
    if case is None:
        raise _not_found()
    if case.version != expected_version:
        raise _version_conflict(db, case, now)
    return case


def _append_event(
    db: Session,
    principal: Principal,
    case: Case,
    event_type: str,
    now: datetime,
    *,
    before: dict,
    after: dict,
    reason: str | None = None,
) -> None:
    """Add one event to the shared audit history (EA-28), in this transaction.

    Snapshots hold only fields on the audit module's allow-list. `version` is
    always present, so each event states which case version it produced.
    """
    audit.append_event(
        db,
        principal,
        lambda: now,  # the request's clock reading, shared with the case row
        entity_kind=ENTITY,
        entity_id=str(case.id),
        event_type=event_type,
        operations_team_id=case.operations_team_id,
        before_values=before,
        after_values=after,
        reason=reason,
    )


def _save(
    db: Session,
    principal: Principal,
    case: Case,
    event_type: str,
    now: datetime,
    *,
    before: dict | None = None,
    after: dict | None = None,
    reason: str | None = None,
) -> None:
    """Flush the case change and its audit event. The caller commits, once."""
    case_id, team_id, version_before = case.id, case.operations_team_id, case.version
    case.updated_at = now
    # Always write the case row, even when only a blocker or an outcome was added and
    # the timestamp is unchanged, so the version increases on every recorded change.
    flag_modified(case, "updated_at")
    try:
        db.flush()  # UPDATE cases ... WHERE version = <loaded version>; version + 1
    except StaleDataError:
        # Another request committed between our read and our write.
        db.rollback()
        latest = queries.get_case(db, team_id, case_id)
        raise _version_conflict(db, latest, now) if latest else _not_found() from None
    _append_event(
        db,
        principal,
        case,
        event_type,
        now,
        before={**(before or {}), "version": version_before},
        after={**(after or {}), "version": case.version},
        reason=reason,
    )


def _move_stage(case: Case, target: Stage, reason: str | None) -> tuple[str, str]:
    """Move the stage if the policy allows it. Returns (old stage, new stage)."""
    current = Stage(case.stage)
    if target == current:
        raise field_error("stage", f"The case is already at '{current.value}'.")
    if not workflow.is_allowed(current, target):
        allowed = workflow.allowed_targets(current)
        hint = ", ".join(allowed) if allowed else "none (this stage is controlled elsewhere)"
        raise ApiError(
            422,
            "TRANSITION_NOT_ALLOWED",
            f"A case cannot move from '{current.value}' to '{target.value}'. "
            f"Allowed next stages: {hint}.",
            details={"allowed_next_stages": allowed},
        )
    if workflow.is_backward(current, target) and not reason:
        raise field_error("reason", "A reason is required to move a case back to an earlier stage.")
    case.stage = target.value
    return current.value, target.value


def _track_paid_at(case: Case, target: Stage, now: datetime) -> None:
    """Remember when the Case last moved into Paid; a correction to an earlier stage
    clears it, so completed-Case history never shows a payment that was undone."""
    if target == Stage.PAID:
        case.paid_at = now
    elif workflow.is_backward(Stage.PAID, target):
        case.paid_at = None


# ---------------- create (EA-22) ----------------


def validate_creation(data: CaseCreate) -> None:
    """Cross-field rules shared by manual and import creation."""
    if data.work_start_date and data.work_end_date and data.work_end_date < data.work_start_date:
        raise field_error("work_end_date", "The end date cannot be before the start date.")
    if bool(data.expected_payment_date) != bool(data.expected_payment_date_source):
        raise field_error(
            "expected_payment_date_source"
            if data.expected_payment_date
            else "expected_payment_date",
            "Enter the expected payment date together with its source.",
        )


def create_case_in_transaction(
    db: Session,
    principal: Principal,
    data: CaseCreate,
    *,
    now: datetime,
    payment_id_prefix: str,
    source: Literal["manual_entry", "csv_import", "email_import"] = "manual_entry",
    audit_context: audit.Snapshot | None = None,
) -> Case:
    """Flush a new Case and creation event; the caller owns commit/rollback.

    Source and optional audit context come only from the calling service, never
    from a request body. Batch import can call this repeatedly in one transaction.
    """
    team_id = require_operations(principal)
    validate_creation(data)
    sequence = PaymentIdSequence(created_at=now)
    db.add(sequence)
    db.flush()
    case = Case(
        payment_id=f"{payment_id_prefix}-{now.year}-{sequence.id:06d}",
        operations_team_id=team_id,
        **data.model_dump(),
        stage=workflow.INITIAL_STAGE.value,
        owner_user_id=principal.user_id,
        created_by_user_id=principal.user_id,
        created_at=now,
        updated_at=now,
        source=source,
    )
    db.add(case)
    db.flush()
    created = {
        field: _audit_value(getattr(case, field))
        for field in EDITABLE_FIELDS
        if getattr(case, field) is not None
    }
    created.update(
        payment_id=case.payment_id,
        stage=case.stage,
        owner_user_id=case.owner_user_id,
        version=case.version,
    )
    _append_event(
        db,
        principal,
        case,
        "case.created",
        now,
        before={},
        after={**(audit_context or {}), **created},
    )
    return case


def create_case(
    db: Session,
    principal: Principal,
    data: CaseCreate,
    idempotency_key: str,
    *,
    now: datetime,
    payment_id_prefix: str,
) -> tuple[CaseOut, bool]:
    """Create a case. Returns (case, created); created is False for a safe retry."""
    team_id = require_operations(principal)
    request_hash = _request_hash(data)
    validate_creation(data)

    def replay(record: IdempotencyKey) -> tuple[CaseOut, bool]:
        if record.request_hash != request_hash:
            raise ApiError(
                409,
                "IDEMPOTENCY_KEY_REUSED",
                "This Idempotency-Key was already used with different details. "
                "Use a new key for a new payment obligation.",
            )
        case = queries.get_case(db, team_id, record.resource_id) if record.resource_id else None
        if case is None:
            raise _not_found()
        result = case_out(db, case, now=now)
        db.commit()
        return result, False

    try:
        existing = queries.find_idempotency_key(
            db, principal.user_id, CREATE_OPERATION, idempotency_key
        )
        if existing:
            return replay(existing)

        # 1. Claim the idempotency key (unique per user + operation + key).
        claim = IdempotencyKey(
            user_id=principal.user_id,
            operation=CREATE_OPERATION,
            key=idempotency_key,
            request_hash=request_hash,
            created_at=now,
        )
        db.add(claim)
        db.flush()

        # 2. Build the Case and its audit event in this transaction.
        case = create_case_in_transaction(
            db, principal, data, now=now, payment_id_prefix=payment_id_prefix
        )
        claim.resource_id = case.id

        # 3. Build the response, then commit everything once.
        result = case_out(db, case, now=now)
        db.commit()
        return result, True
    except IntegrityError:
        # An identical request arrived at the same time and claimed the key first.
        db.rollback()
        existing = queries.find_idempotency_key(
            db, principal.user_id, CREATE_OPERATION, idempotency_key
        )
        if existing and existing.resource_id is not None:
            return replay(existing)
        raise
    except Exception:
        db.rollback()
        raise


# ---------------- read (EA-25) ----------------


def get_case(db: Session, principal: Principal, case_id: int, *, read_only: bool = False) -> Case:
    """A team Case. Reads by a Supervisor also reach Deprecated Cases; writes never do."""
    case = queries.get_case(
        db,
        require_operations(principal),
        case_id,
        include_deprecated=read_only and queries.can_view_deprecated(principal),
    )
    if case is None:
        raise _not_found()
    return case


def list_cases(
    db: Session, principal: Principal, *, now: datetime, **filters: Any
) -> tuple[list[CaseOut], int]:
    cases, total = queries.list_cases(db, require_operations(principal), **filters)
    names = _display_names(db, (c.owner_user_id for c in cases))
    owner_states = AccountReader(db).active_states({c.owner_user_id for c in cases})
    eligibility = queries.eligible_owners(
        db, require_operations(principal), {c.owner_user_id for c in cases}
    )
    actions = _active_actions(db, (c.id for c in cases))
    references = _import_references(db, (c.id for c in cases))
    return [
        case_out(
            db,
            c,
            names,
            owner_states,
            now=now,
            active_actions=actions,
            import_references=references,
            owner_eligibility=eligibility,
        )
        for c in cases
    ], total


def list_owners(db: Session, principal: Principal) -> list[CaseOwnerOut]:
    ids = queries.owner_ids(db, require_operations(principal))
    reader = AccountReader(db)
    names, active = reader.display_names(ids), reader.active_states(ids)
    return sorted(
        [CaseOwnerOut(user_id=uid, display_name=names.get(uid), active=active[uid]) for uid in ids],
        key=lambda owner: ((owner.display_name or "").casefold(), str(owner.user_id)),
    )


def summarize_cases(
    db: Session, principal: Principal, **filters: Any
) -> tuple[int, dict[str, int], int]:
    return queries.summarize_cases(db, require_operations(principal), **filters)


def get_history(db: Session, principal: Principal, case_id: int) -> list[HistoryEventOut]:
    case = get_case(db, principal, case_id, read_only=True)  # 404 unless visible to this team
    events: list[AuditEventOut] = []
    while True:
        page = audit.list_events(
            db,
            principal,
            entity_kind=ENTITY,
            entity_id=str(case.id),
            operations_team_id=case.operations_team_id,
            limit=HISTORY_PAGE,
            offset=len(events),
        )
        events.extend(page)
        if len(page) < HISTORY_PAGE:
            break
    # Uploading evidence does not invalidate an open resolution draft, so uploads
    # share the current Case version. Preserve deterministic event order within it.
    events.sort(
        key=lambda event: (event.after_values["version"], event.occurred_at, str(event.id)),
        reverse=True,
    )
    owners = {
        UUID(str(snapshot["owner_user_id"]))
        for event in events
        if event.event_type == "case.owner_transferred"
        for snapshot in (event.before_values, event.after_values)
    }
    names = _display_names(db, {*(event.actor_user_id for event in events), *owners})
    return [_history_out(event, names) for event in events]


# ---------------- versioned update (EA-27) ----------------


def update_case(
    db: Session, principal: Principal, case_id: int, data: CaseUpdate, *, now: datetime
) -> CaseOut:
    """Change fields, move the stage and/or record an external outcome.

    Recording an outcome only records it: no payment is executed and no account
    is created for the external approver. The case owner never changes here.
    """
    team_id = require_operations(principal)
    try:
        if data.model_fields_set & {
            "approved_hours",
            "agreed_rate",
            "work_start_date",
            "work_end_date",
            "chartfield",
            "ps_code",
            "business_reference",
        }:
            from app.modules.cases.financial import _lock_case_evidence

            _lock_case_evidence(db, principal, case_id)
        case = _load_current(db, team_id, case_id, data.expected_version, now)

        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        for field in EDITABLE_FIELDS:
            if field not in data.model_fields_set:
                continue
            new, old = getattr(data, field), getattr(case, field)
            if new is None and field in REQUIRED_FIELDS:
                raise field_error(field, "This field is required and cannot be cleared.")
            if new != old:
                before[field], after[field] = _audit_value(old), _audit_value(new)
                setattr(case, field, new)

        if (
            case.work_start_date
            and case.work_end_date
            and case.work_end_date < case.work_start_date
        ):
            raise field_error("work_end_date", "The end date cannot be before the start date.")
        _require_due_date_source(case)
        if workflow.CRITICAL_FIELDS & after.keys() and not data.reason:
            raise field_error("reason", "A reason is required when changing hours or rate.")
        if workflow.CRITICAL_FIELDS & after.keys() and case.stage in workflow.REAPPROVAL_STAGES:
            # The recorded approval covered the earlier hours and rate (review finding
            # P1-4): the Case returns to Requested to be calculated and approved again.
            if data.stage not in (None, Stage.REQUESTED):
                raise field_error(
                    "stage",
                    "Changing hours or rate returns the case to Requested for a new approval.",
                )
            before["stage"], after["stage"] = case.stage, Stage.REQUESTED.value
            case.stage = Stage.REQUESTED.value
            data = data.model_copy(update={"stage": None})
        if data.stage is not None:
            if data.stage in {Stage.PAID, Stage.RECONCILED} or case.stage in {
                Stage.PAID,
                Stage.RECONCILED,
            }:
                raise ApiError(
                    409,
                    "FINANCIAL_ACTION_REQUIRED",
                    "Use the explicit evidenced payment, reconciliation completion "
                    "or reopen action.",
                )
            origin = Stage(case.stage)
            before["stage"], after["stage"] = _move_stage(case, data.stage, data.reason)
            # A forward move records something that happened outside the system. It is
            # only accepted together with who or where it came from and a reference that
            # lets a colleague find that record again (review finding P0-1).
            if not workflow.is_backward(origin, data.stage) and (
                data.outcome is None or not data.outcome.reference
            ):
                raise field_error(
                    "outcome.reference" if data.outcome is not None else "outcome",
                    "Record the source and a reference for this confirmation "
                    "to move the case forward.",
                )
            _track_paid_at(case, data.stage, now)
        if not after and data.outcome is None:
            raise ApiError(400, "NO_CHANGES", "Nothing was changed.")

        if data.outcome is not None:
            event_type = "case.outcome_recorded"
            after.update(
                outcome_source=data.outcome.source,
                outcome_reference=data.outcome.reference,
                external_outcome=data.outcome.note,
            )
        elif set(after) == {"stage"}:
            event_type = "case.stage_changed"
        else:
            event_type = "case.updated"
        _save(db, principal, case, event_type, now, before=before, after=after, reason=data.reason)
        if set(after) & {
            "approved_hours",
            "agreed_rate",
            "work_start_date",
            "work_end_date",
            "chartfield",
            "ps_code",
            "business_reference",
        }:
            from app.modules.cases.financial import payment_impact

            payment_impact(
                db, principal, {case.id}, now, data.reason or "Material Case evidence changed."
            )
        result = case_out(db, case, now=now)
        queue_refresh(db, principal, {case_id}, now)
        commit_with_refresh(db)
        return result
    except Exception:
        db.rollback()
        raise


def _require_due_date_source(case: Case) -> None:
    """An expected payment date is only evidence together with its source (R31)."""
    if case.expected_payment_date and not case.expected_payment_date_source:
        raise field_error(
            "expected_payment_date_source", "Say where the expected payment date comes from."
        )
    if case.expected_payment_date_source and not case.expected_payment_date:
        raise field_error("expected_payment_date", "Enter the expected payment date.")


# ---------------- blockers (EA-27) ----------------
# A blocker never moves the lifecycle stage, and resolving one never advances it.


def _locked_case(
    db: Session,
    principal: Principal,
    case_id: int,
    expected_version: int | None,
    now: datetime | None = None,
) -> Case:
    case = queries.get_case(db, require_operations(principal), case_id, lock=True)
    if case is None:
        raise _not_found()
    if expected_version is not None and case.version != expected_version:
        raise _version_conflict(db, case, now)
    return case


def add_blocker(
    db: Session, principal: Principal, case_id: int, data: BlockerCreate, *, now: datetime
) -> BlockerOut:
    try:
        case = _locked_case(db, principal, case_id, data.expected_version, now)
        blocker = CaseBlocker(
            description=data.description,
            kind=data.kind,
            created_by_user_id=principal.user_id,
            created_at=now,
            updated_at=now,
        )
        case.blockers.append(blocker)
        db.flush()
        _save(
            db,
            principal,
            case,
            "case.blocker_added",
            now,
            after={
                "blocker_id": blocker.id,
                "blocker_description": blocker.description,
                "blocker_kind": blocker.kind,
                "resolved": False,
            },
        )
        result = blocker_out(blocker, case, db=db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def update_blocker(
    db: Session,
    principal: Principal,
    case_id: int,
    blocker_id: int,
    data: BlockerUpdate,
    *,
    now: datetime,
) -> BlockerOut:
    try:
        case = _locked_case(db, principal, case_id, None, now)
        blocker = queries.get_blocker(db, case_id, blocker_id)
        if blocker is None:
            raise ApiError(404, "NOT_FOUND", "The requested blocker was not found.")
        request_hash = _resolution_hash(principal, blocker_id, "submit", data)
        if data.resolved:
            if not data.resolution_note:
                raise field_error("resolution_note", "Explain how the blocker was resolved.")
            if not data.evidence_reference and not data.evidence_ids:
                raise field_error(
                    "evidence_reference", "Attach evidence or provide a traceable reference."
                )
            if not data.submission_id:
                raise field_error("submission_id", "A submission identifier is required.")
            if data.expected_version is None:
                raise field_error("expected_version", "The current case version is required.")
            if _resolution_replay(db, principal, data.submission_id, request_hash):
                result = blocker_out(blocker, case, db=db)
                db.commit()
                return result
        if data.expected_version is not None and case.version != data.expected_version:
            raise _version_conflict(db, case, now)
        if blocker.resolved_at is not None:
            raise ApiError(
                409,
                "BLOCKER_ALREADY_RESOLVED",
                "This blocker is already resolved. Add a new blocker if needed.",
            )
        if data.resolved is False:
            raise field_error("resolved", "Only true is accepted, to resolve the blocker.")
        latest = max(blocker.resolution_entries, key=lambda entry: entry.case_version, default=None)
        if latest and latest.status == "pending_review":
            raise ApiError(
                409, "RESOLUTION_PENDING_REVIEW", "A supervisor must review this request first."
            )

        revised = data.description is not None and data.description != blocker.description
        if not revised and not data.resolved:
            raise ApiError(400, "NO_CHANGES", "Nothing was changed.")
        # Snapshot the text before changing the mutable blocker row. History must
        # remain readable after later edits and resolution, without a live-row lookup.
        before: dict[str, Any] = {
            "blocker_id": blocker.id,
            "blocker_description": blocker.description,
        }
        if data.description is not None:
            blocker.description = data.description
        after: dict[str, Any] = {
            "blocker_id": blocker.id,
            "blocker_description": blocker.description,
        }
        event_type = "case.blocker_updated"
        if data.resolved:
            evidence_ids = bind_evidence(db, principal, case_id, data.evidence_ids)
            blocker.resolution_note = data.resolution_note
            status = "pending_review" if blocker.kind == "business_exception" else "resolved"
            entry = CaseBlockerResolution(
                operations_team_id=case.operations_team_id,
                submission_id=data.submission_id,
                request_sha256=request_hash,
                status=status,
                note=data.resolution_note,
                note_format=data.note_format,
                evidence_reference=data.evidence_reference or "",
                evidence_ids=evidence_ids,
                blocker_description=blocker.description,
                actor_user_id=principal.user_id,
                case_version=case.version + 1,
                created_at=now,
            )
            blocker.resolution_entries.append(entry)
            if status == "resolved":
                blocker.resolved_at = now
                blocker.resolved_by_user_id = principal.user_id
            event_type = (
                "case.blocker_resolved" if status == "resolved" else "case.blocker_review_requested"
            )
            before["resolved"] = False
            after.update(
                resolved=status == "resolved",
                resolved_at=blocker.resolved_at,
                resolution_note=data.resolution_note,
                resolution_status=status,
                evidence_reference=data.evidence_reference or "",
                evidence_ids=json.dumps(evidence_ids),
                note_format=data.note_format,
                blocker_kind=blocker.kind,
                submission_id=data.submission_id,
            )

        blocker.updated_at = now
        _save(
            db,
            principal,
            case,
            event_type,
            now,
            before=before,
            after=after,
            reason=data.resolution_note if data.resolved else None,
        )
        result = blocker_out(blocker, case, db=db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def _resolution_hash(principal: Principal, blocker_id: int, operation: str, data) -> str:
    return hashlib.sha256(
        json.dumps(
            {
                "actor": str(principal.user_id),
                "blocker_id": blocker_id,
                "operation": operation,
                **data.model_dump(mode="json"),
            },
            sort_keys=True,
        ).encode()
    ).hexdigest()


def _resolution_replay(
    db: Session, principal: Principal, submission_id: str, request_hash: str
) -> bool:
    if db.get_bind().dialect.name == "postgresql":
        db.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": f"blocker-resolution:{principal.operations_team_id}:{submission_id}"},
        )
    existing = db.scalar(
        select(CaseBlockerResolution).where(
            CaseBlockerResolution.operations_team_id == principal.operations_team_id,
            CaseBlockerResolution.submission_id == submission_id,
        )
    )
    if existing and existing.request_sha256 != request_hash:
        raise ApiError(
            409,
            "SUBMISSION_ID_REUSED",
            "The submission identifier was used with different content.",
        )
    return existing is not None


def review_blocker(
    db: Session,
    principal: Principal,
    case_id: int,
    blocker_id: int,
    data: BlockerReview,
    *,
    now: datetime,
) -> BlockerOut:
    try:
        require_capability(principal, "case_supervisor")
        case = _locked_case(db, principal, case_id, None, now)
        blocker = queries.get_blocker(db, case_id, blocker_id)
        if blocker is None:
            raise ApiError(404, "NOT_FOUND", "The requested blocker was not found.")
        request_hash = _resolution_hash(principal, blocker_id, "review", data)
        if _resolution_replay(db, principal, data.submission_id, request_hash):
            result = blocker_out(blocker, case, db=db)
            db.commit()
            return result
        if case.version != data.expected_version:
            raise _version_conflict(db, case, now)
        request = max(
            blocker.resolution_entries, key=lambda entry: entry.case_version, default=None
        )
        if (
            blocker.resolved_at
            or blocker.kind != "business_exception"
            or not request
            or request.status != "pending_review"
        ):
            raise ApiError(
                409, "NO_PENDING_RESOLUTION", "There is no pending resolution to review."
            )
        if request.actor_user_id == principal.user_id:
            raise ApiError(
                403, "SELF_REVIEW_FORBIDDEN", "Another supervisor must review this request."
            )
        status = "approved" if data.decision == "approve" else "changes_requested"
        entry = CaseBlockerResolution(
            operations_team_id=case.operations_team_id,
            submission_id=data.submission_id,
            request_sha256=request_hash,
            status=status,
            note=data.note,
            note_format=data.note_format,
            evidence_reference=request.evidence_reference,
            evidence_ids=bind_evidence(db, principal, case_id, request.evidence_ids),
            blocker_description=request.blocker_description,
            review_of_id=request.id,
            actor_user_id=principal.user_id,
            case_version=case.version + 1,
            created_at=now,
        )
        blocker.resolution_entries.append(entry)
        if status == "approved":
            blocker.resolved_at, blocker.resolved_by_user_id = now, principal.user_id
        blocker.updated_at = now
        _save(
            db,
            principal,
            case,
            "case.blocker_reviewed",
            now,
            before={
                "blocker_id": blocker.id,
                "resolution_status": "pending_review",
                "resolved": False,
            },
            after={
                "blocker_id": blocker.id,
                "blocker_description": request.blocker_description,
                "blocker_kind": blocker.kind,
                "resolution_status": status,
                "resolved": status == "approved",
                "resolved_at": blocker.resolved_at,
                "evidence_reference": request.evidence_reference,
                "evidence_ids": json.dumps(entry.evidence_ids),
                "review_of_id": request.id,
                "submission_id": data.submission_id,
                "note_format": data.note_format,
            },
            reason=data.note,
        )
        result = blocker_out(blocker, case, db=db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def withdraw_blocker_resolution(
    db: Session,
    principal: Principal,
    case_id: int,
    blocker_id: int,
    data: BlockerWithdraw,
    *,
    now: datetime,
) -> BlockerOut:
    """Let the submitter take back a resolution that is still waiting for review.

    Without this a mistaken or stranded request could only be released by another
    Supervisor (review finding P1-6). The request and this withdrawal both stay in
    the append-only history; the blocker remains open and can be edited or
    resubmitted like one returned for changes.
    """
    try:
        case = _locked_case(db, principal, case_id, None, now)
        blocker = queries.get_blocker(db, case_id, blocker_id)
        if blocker is None:
            raise ApiError(404, "NOT_FOUND", "The requested blocker was not found.")
        request_hash = _resolution_hash(principal, blocker_id, "withdraw", data)
        if _resolution_replay(db, principal, data.submission_id, request_hash):
            result = blocker_out(blocker, case, db=db)
            db.commit()
            return result
        if case.version != data.expected_version:
            raise _version_conflict(db, case, now)
        request = max(
            blocker.resolution_entries, key=lambda entry: entry.case_version, default=None
        )
        if blocker.resolved_at or not request or request.status != "pending_review":
            raise ApiError(
                409, "NO_PENDING_RESOLUTION", "There is no pending resolution to withdraw."
            )
        if request.actor_user_id != principal.user_id:
            raise ApiError(
                403,
                "WITHDRAW_NOT_SUBMITTER",
                "Only the person who submitted this resolution can withdraw it.",
            )
        entry = CaseBlockerResolution(
            operations_team_id=case.operations_team_id,
            submission_id=data.submission_id,
            request_sha256=request_hash,
            status="changes_requested",
            note=data.note,
            note_format=data.note_format,
            evidence_reference=request.evidence_reference,
            evidence_ids=list(request.evidence_ids),
            blocker_description=request.blocker_description,
            review_of_id=request.id,
            actor_user_id=principal.user_id,
            case_version=case.version + 1,
            created_at=now,
        )
        blocker.resolution_entries.append(entry)
        blocker.updated_at = now
        _save(
            db,
            principal,
            case,
            "case.blocker_resolution_withdrawn",
            now,
            before={
                "blocker_id": blocker.id,
                "resolution_status": "pending_review",
                "resolved": False,
            },
            after={
                "blocker_id": blocker.id,
                "blocker_description": request.blocker_description,
                "blocker_kind": blocker.kind,
                "resolution_status": "withdrawn",
                "resolved": False,
                "review_of_id": request.id,
                "submission_id": data.submission_id,
                "note_format": data.note_format,
            },
            reason=data.note,
        )
        result = blocker_out(blocker, case, db=db)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


# ---------------- handover (EA-48) ----------------
# Formal transfer of responsibility. Visibility never changes: every colleague in
# the team keeps seeing the case. Stage and blockers are not touched.

# Supervisor transfer authority is its own capability: account administration or
# EA rule administration never implies it, and no account receives it automatically.
TRANSFER_CAPABILITY = "case_supervisor"
TRANSFER_ELIGIBILITY = "Choose an active Operations colleague in your team."


def transfer_case(
    db: Session, principal: Principal, case_id: int, data: CaseTransfer, *, now: datetime
) -> CaseOut:
    """Change the case owner, with a reason, in one transaction with its history event.

    Only a supervisor (the case_supervisor capability) who also works in the case's
    Operations team may hand a case over. The new owner must be an active Operations
    colleague in the same team. Ineligible, unknown and other-team users get the
    same answer, so the response never reveals accounts outside the team.
    """
    team_id = require_operations(principal)
    require_capability(principal, TRANSFER_CAPABILITY)
    require_account_change_lock(db)
    try:
        # Lock the recipient's account row first, so a concurrent deactivation either
        # finishes first (and is seen here) or waits until this transfer commits.
        # Taking it before the case lock means a recipient whose own request is
        # waiting for this case cannot deadlock with the transfer.
        recipient = AccountReader(db).read_access(data.new_owner_user_id, lock=True)
        case = _locked_case(db, principal, case_id, data.expected_version, now)
        if data.new_owner_user_id == case.owner_user_id:
            raise ApiError(400, "NO_CHANGES", "The case already belongs to this colleague.")
        if (
            recipient is None
            or not recipient.active
            or recipient.operations_team_id != team_id
            or "operations" not in recipient.capabilities
        ):
            raise field_error("new_owner_user_id", TRANSFER_ELIGIBILITY)
        if not data.reason.strip():
            raise field_error("reason", "A reason is required to hand a case over.")

        previous = case.owner_user_id
        case.owner_user_id = recipient.user_id
        _save(
            db,
            principal,
            case,
            "case.owner_transferred",
            now,
            before={"owner_user_id": previous},
            after={"owner_user_id": recipient.user_id},
            reason=data.reason.strip(),
        )
        result = case_out(db, case, now=now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


# ---------------- Archive / Restore (EA-57, Phase 3 R27-R29) ----------------
# Archive is the product name for the retained soft deletion. There is no purge.

# Phase 3 R27: Archive needs no special capability. The legacy capability remains
# grantable so existing accounts keep working, but it no longer gates anything.
DEPRECATE_CAPABILITY = "case_deprecator"


def archive_case(
    db: Session, principal: Principal, case_id: int, data: CaseArchive, *, now: datetime
) -> CaseDeprecationReceipt:
    """Archive a Case, keeping its stage, money, evidence, tasks and history (R27).

    Any Operations user of the team may archive, at any stage including Paid and
    Reconciled; no Supervisor approval or special capability is needed. Archive
    releases no allocated money, cancels no obligation and accepts no difference.
    Repeating the request returns the same receipt without another history event.
    The receipt never discloses the retained Case contents.
    """
    team_id = require_operations(principal)
    try:
        case = queries.get_case(db, team_id, case_id, lock=True, include_deprecated=True)
        if case is None:
            raise _not_found()
        if case.deprecated_at is None:
            if case.version != data.expected_version:
                raise _version_conflict(db, case, now)
            case.deprecated_at = now
            case.deprecated_by_user_id = principal.user_id
            case.deprecation_reason = data.reason
            _save(
                db,
                principal,
                case,
                "case.archived",
                now,
                before={"archived": False},
                after={"archived": True},
                reason=case.deprecation_reason,
            )
        result = CaseDeprecationReceipt(id=case.id)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


# Legacy name kept for the /deprecate alias and existing callers.
deprecate_case = archive_case


def restore_case(
    db: Session, principal: Principal, case_id: int, data: CaseRestore, *, now: datetime
) -> CaseOut:
    """Restore an Archived Case. Same-team Supervisors only (R27, R29).

    Restore resumes the current truth: action deadlines are not reset, so overdue
    status is recomputed from the original deadline; no task is duplicated or
    completed; the owner is not reassigned to the restoring Supervisor. A recorded
    owner who is no longer an active Operations user of the team is reported as
    `owner_needs_assignment` for an explicit handover. Restore approves no
    financial proposal. Restoring a Case that is not archived changes nothing.
    """
    require_operations(principal)
    require_capability(principal, TRANSFER_CAPABILITY)
    try:
        from app.modules.cases.financial import _lock_case_evidence

        case = _lock_case_evidence(db, principal, case_id, archived=True)
        if case is None:
            raise _not_found()
        if case.deprecated_at is not None:
            if case.version != data.expected_version:
                raise _version_conflict(db, case, now)
            case.deprecated_at = None
            case.deprecated_by_user_id = None
            case.deprecation_reason = None
            _save(
                db,
                principal,
                case,
                "case.restored",
                now,
                before={"archived": True},
                after={"archived": False},
                reason=data.reason,
            )
            from app.modules.cases.financial import payment_impact

            payment_impact(
                db,
                principal,
                {case.id},
                now,
                "Revalidated financial evidence when restoring the Case.",
                preserve_original=True,
            )
        result = case_out(db, case, now=now)
        queue_refresh(db, principal, {case_id}, now)
        commit_with_refresh(db)
        return result
    except Exception:
        db.rollback()
        raise


def list_deprecated(
    db: Session,
    principal: Principal,
    *,
    now: datetime,
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[CaseOut], int]:
    """Archived Cases of the caller's team, most recently archived first."""
    team_id = require_operations(principal)
    require_capability(principal, TRANSFER_CAPABILITY)
    cases, total = queries.list_deprecated(db, team_id, q=q, limit=limit, offset=offset)
    return _cases_out(db, cases, now), total


COMPLETED_STAGES = (Stage.PAID.value, Stage.RECONCILED.value)


def _sydney_midnight(day: date) -> datetime:
    return datetime.combine(day, time.min, SYDNEY).astimezone(UTC)


def list_completed(
    db: Session,
    principal: Principal,
    *,
    now: datetime,
    paid_from: date | None = None,
    paid_to: date | None = None,
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[CaseOut], int]:
    """Completed (Paid or Reconciled) Cases of the team for Supervisors.

    Filters on `paid_at`, the last move into Paid, using inclusive Australia/Sydney
    calendar dates. With a date filter, Cases whose paid date is unknown are left
    out; without one they are listed after the dated ones. Deprecated Cases are
    excluded; they have their own list.
    """
    team_id = require_operations(principal)
    require_capability(principal, TRANSFER_CAPABILITY)
    if paid_from and paid_to and paid_from > paid_to:
        raise field_error("paid_to", "The end date cannot be before the start date.")
    # Sydney midnights converted to UTC, so daylight saving changes are exact.
    try:
        start = _sydney_midnight(paid_from) if paid_from else None
        end = _sydney_midnight(paid_to + timedelta(days=1)) if paid_to else None
    except (OverflowError, ValueError):
        raise field_error("paid_to", "Choose dates between 0001-01-02 and 9999-12-30.") from None
    cases, total = queries.list_completed(
        db,
        team_id,
        stages=COMPLETED_STAGES,
        paid_from=start,
        paid_before=end,
        q=q,
        limit=limit,
        offset=offset,
    )
    return _cases_out(db, cases, now), total


def _cases_out(db: Session, cases: list[Case], now: datetime) -> list[CaseOut]:
    names = _display_names(
        db,
        {c.owner_user_id for c in cases}
        | {c.deprecated_by_user_id for c in cases if c.deprecated_by_user_id},
    )
    owner_states = AccountReader(db).active_states({c.owner_user_id for c in cases})
    eligibility = (
        queries.eligible_owners(db, cases[0].operations_team_id, {c.owner_user_id for c in cases})
        if cases
        else {}
    )
    actions = _active_actions(db, (c.id for c in cases))
    references = _import_references(db, (c.id for c in cases))
    return [
        case_out(
            db,
            c,
            names,
            owner_states,
            now=now,
            active_actions=actions,
            import_references=references,
            owner_eligibility=eligibility,
        )
        for c in cases
    ]


# ---------------- current next action (EA-48) ----------------
# Any Operations colleague in the case's team may maintain the action. Each write
# locks the case, bumps its version and adds a case history event, like blockers.


def _action_snapshot(action: CaseAction, case: Case) -> dict[str, Any]:
    return {
        "action_id": action.id,
        "action_description": action.description,
        "action_deadline": utc_string(action.deadline),
        "action_deadline_source": action.deadline_source,
        "action_status": action.status,
        "action_responsible_user_id": case.owner_user_id,
    }


def _check_sourced(deadline: datetime | None, source: str | None) -> None:
    if deadline is not None and source is None:
        raise field_error("deadline_source", "Say where this deadline comes from.")
    if deadline is None and source is not None:
        raise field_error("deadline", "Enter the deadline this source refers to.")


def _single_action_out(db: Session, case: Case, action: CaseAction, now: datetime) -> ActionOut:
    ids = {case.owner_user_id}
    if action.responsible_user_id_at_completion:
        ids.add(action.responsible_user_id_at_completion)
    reader = AccountReader(db)
    return action_out(case, action, now, reader.display_names(ids), reader.active_states(ids))


def _already_active(db: Session, case: Case, active: CaseAction, now: datetime) -> ApiError:
    return ApiError(
        409,
        "ACTION_ALREADY_ACTIVE",
        "This case already has a current action. Complete or edit it instead.",
        details={"current": _single_action_out(db, case, active, now).model_dump(mode="json")},
    )


def list_actions(
    db: Session, principal: Principal, case_id: int, *, now: datetime
) -> list[ActionOut]:
    """The active action first, then completed ones, newest first."""
    case = get_case(db, principal, case_id, read_only=True)
    actions = list(
        db.scalars(
            select(CaseAction)
            .where(CaseAction.case_id == case.id)
            .order_by(CaseAction.status, CaseAction.id.desc())
        )
    )
    ids = {case.owner_user_id} | {
        a.responsible_user_id_at_completion for a in actions if a.responsible_user_id_at_completion
    }
    reader = AccountReader(db)
    names, states = reader.display_names(ids), reader.active_states(ids)
    return [action_out(case, a, now, names, states) for a in actions]


def add_action(
    db: Session, principal: Principal, case_id: int, data: ActionCreate, *, now: datetime
) -> ActionOut:
    try:
        case = _locked_case(db, principal, case_id, data.expected_version, now)
        _check_sourced(data.deadline, data.deadline_source)
        active = _active_actions(db, [case.id]).get(case.id)
        if active is not None:
            raise _already_active(db, case, active, now)
        action = CaseAction(
            case_id=case.id,
            description=data.description,
            deadline=data.deadline,
            deadline_source=data.deadline_source,
            status=ACTION_ACTIVE,
            created_by_user_id=principal.user_id,
            created_at=now,
            updated_by_user_id=principal.user_id,
            updated_at=now,
        )
        db.add(action)
        try:
            db.flush()
        except IntegrityError:
            # Backstop for the one-active-action index; the case lock normally prevents it.
            db.rollback()
            latest = queries.get_case(db, require_operations(principal), case_id)
            current = _active_actions(db, [case_id]).get(case_id) if latest else None
            if latest is None or current is None:
                raise
            raise _already_active(db, latest, current, now) from None
        _save(
            db, principal, case, "case.action_recorded", now, after=_action_snapshot(action, case)
        )
        result = _single_action_out(db, case, action, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def _load_action(db: Session, case: Case, action_id: int) -> CaseAction:
    action = db.scalar(
        select(CaseAction).where(CaseAction.id == action_id, CaseAction.case_id == case.id)
    )
    if action is None:
        raise ApiError(404, "NOT_FOUND", "The requested action was not found.")
    return action


def update_action(
    db: Session,
    principal: Principal,
    case_id: int,
    action_id: int,
    data: ActionUpdate,
    *,
    now: datetime,
) -> ActionOut:
    try:
        case = _locked_case(db, principal, case_id, data.expected_version, now)
        action = _load_action(db, case, action_id)
        if action.status != ACTION_ACTIVE:
            raise ApiError(
                409, "ACTION_COMPLETED", "A completed action cannot be changed. Add a new one."
            )
        fields = data.model_fields_set - {"expected_version"}
        if "description" in fields and data.description is None:
            raise field_error("description", "This field is required and cannot be cleared.")
        new = {
            "description": data.description if "description" in fields else action.description,
            "deadline": data.deadline
            if "deadline" in fields
            else (as_utc(action.deadline) if action.deadline else None),
            "deadline_source": (
                data.deadline_source if "deadline_source" in fields else action.deadline_source
            ),
        }
        _check_sourced(new["deadline"], new["deadline_source"])
        old = {
            f: (as_utc(value) if f == "deadline" and value else value)
            for f in new
            for value in [getattr(action, f)]
        }
        if new == old:
            raise ApiError(400, "NO_CHANGES", "Nothing was changed.")
        before = _action_snapshot(action, case)
        for field, value in new.items():
            setattr(action, field, value)
        action.updated_by_user_id = principal.user_id
        action.updated_at = now
        _save(
            db,
            principal,
            case,
            "case.action_updated",
            now,
            before=before,
            after=_action_snapshot(action, case),
        )
        result = _single_action_out(db, case, action, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def complete_action(
    db: Session,
    principal: Principal,
    case_id: int,
    action_id: int,
    data: ActionComplete,
    *,
    now: datetime,
) -> ActionOut:
    """End the action's due indication. Stage, amounts and findings are not touched."""
    try:
        case = _locked_case(db, principal, case_id, data.expected_version, now)
        action = _load_action(db, case, action_id)
        if action.status != ACTION_ACTIVE:
            raise ApiError(
                409,
                "ACTION_ALREADY_COMPLETED",
                "This action is already completed.",
                details={
                    "current": _single_action_out(db, case, action, now).model_dump(mode="json")
                },
            )
        before = _action_snapshot(action, case)
        action.status = ACTION_COMPLETED
        action.completed_by_user_id = principal.user_id
        action.completed_at = now
        action.completion_note = data.note
        action.responsible_user_id_at_completion = case.owner_user_id
        action.updated_by_user_id = principal.user_id
        action.updated_at = now
        _save(
            db,
            principal,
            case,
            "case.action_completed",
            now,
            before=before,
            after=_action_snapshot(action, case),
            reason=data.note,
        )
        result = _single_action_out(db, case, action, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
