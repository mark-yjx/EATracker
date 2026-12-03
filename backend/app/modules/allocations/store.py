"""Transactional primitives for the payment and Case packages.

No function commits. Callers commit these writes with Case lifecycle effects, or
roll back the entire transaction on any error. Business services own matching,
review-policy selection, comparison/completion gates and HTTP routes. They must
record protect_ledger_in_transaction when a conclusion relies on an allocation.
"""

from datetime import UTC, datetime
from decimal import Decimal, localcontext
from uuid import UUID, uuid4

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.allocations.contracts import (
    AllocationLine,
    AllocationSnapshot,
    DraftContent,
    DraftPayload,
    OperationResult,
    ProposalStatus,
    ReviewOutcome,
)
from app.modules.allocations.invariants import (
    changed_cases,
    require_balance,
    require_correction_reason,
    total,
)
from app.modules.allocations.locking import begin_write, lock_keys, lock_operation, lock_payments
from app.modules.allocations.models import (
    AllocationDraftRevision,
    AllocationLedgerEntry,
    AllocationOperation,
    AllocationProposal,
    AllocationProposalEvent,
    AllocationProposalLine,
    AllocationProtection,
)
from app.modules.allocations.permissions import require_independent_reviewer
from app.modules.allocations.sources import digest, read_source
from app.modules.audit.service import append_event
from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment
from app.modules.payments.source_views import effective_payment
from app.security.policies import require_case_team, require_operations
from app.security.principal import Principal

ACTIVE = {ProposalStatus.READY, ProposalStatus.PENDING_REVIEW}


def _now(now: datetime) -> datetime:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Allocation timestamps must be timezone-aware.")
    return now.astimezone(UTC)


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "The requested allocation record was not found.")


def _payment(db: Session, principal: Principal, payment_id: UUID) -> ActualPayment:
    team_id = require_operations(principal)
    payment = db.scalar(
        select(ActualPayment).where(
            ActualPayment.id == payment_id, ActualPayment.operations_team_id == team_id
        )
    )
    if payment is None:
        raise _not_found()
    return effective_payment(db, payment)


def _head(db: Session, payment_id: UUID) -> AllocationLedgerEntry | None:
    return db.scalar(
        select(AllocationLedgerEntry)
        .where(AllocationLedgerEntry.payment_id == payment_id)
        .order_by(AllocationLedgerEntry.version.desc())
        .limit(1)
    )


def _lines(db: Session, proposal_id: UUID) -> tuple[AllocationLine, ...]:
    return tuple(
        AllocationLine(
            case_id=row.case_id,
            amount=Decimal(row.amount_minor).scaleb(-2),
            attribution=row.attribution,
        )
        for row in db.scalars(
            select(AllocationProposalLine)
            .where(AllocationProposalLine.proposal_id == proposal_id)
            .order_by(AllocationProposalLine.case_id)
        )
    )


def read_snapshot(db: Session, principal: Principal, payment_id: UUID) -> AllocationSnapshot:
    payment = _payment(db, principal, payment_id)
    head = _head(db, payment_id)
    lines = _lines(db, head.proposal_id) if head else ()
    source = read_source(db, payment)
    allocated = total(lines)
    with localcontext() as context:
        context.prec = 120
        remaining = source.amount - allocated if source.amount is not None else None
    return AllocationSnapshot(
        payment_id=payment_id,
        version=head.version if head else 0,
        source=source,
        lines=lines,
        allocated=allocated,
        remaining=remaining,
    )


def load_operation(db: Session, principal: Principal, operation_id: str) -> OperationResult | None:
    row = db.scalar(
        select(AllocationOperation).where(
            AllocationOperation.operations_team_id == require_operations(principal),
            AllocationOperation.operation_id == operation_id,
        )
    )
    if row is None:
        return None
    if row.actor_user_id != principal.user_id:
        raise _not_found()
    return OperationResult.model_validate(row.result)


def _start(
    db: Session, principal: Principal, operation_id: str, kind: str, payload: dict
) -> tuple[str, OperationResult | None]:
    if not operation_id.strip() or operation_id != operation_id.strip() or len(operation_id) > 100:
        raise ApiError(422, "OPERATION_ID_INVALID", "Provide a stable operation identifier.")
    team_id = require_operations(principal)
    lock_operation(db, team_id, operation_id)
    request_hash = digest({"kind": kind, "actor": str(principal.user_id), "payload": payload})
    previous = db.scalar(
        select(AllocationOperation).where(
            AllocationOperation.operations_team_id == team_id,
            AllocationOperation.operation_id == operation_id,
        )
    )
    if previous:
        if previous.request_sha256 != request_hash:
            raise ApiError(
                409, "IDEMPOTENCY_KEY_REUSED", "This operation identifier has different content."
            )
        return request_hash, OperationResult.model_validate(previous.result)
    return request_hash, None


def _finish(
    db: Session,
    principal: Principal,
    request_hash: str,
    result: OperationResult,
    now: datetime,
) -> OperationResult:
    db.add(
        AllocationOperation(
            operations_team_id=require_operations(principal),
            operation_id=result.operation_id,
            kind=result.kind,
            request_sha256=request_hash,
            actor_user_id=principal.user_id,
            result=result.model_dump(mode="json"),
            created_at=_now(now),
        )
    )
    db.flush()
    return result


def _cases(
    db: Session, principal: Principal, case_ids: set[int], *, editing: set[int]
) -> dict[int, Case]:
    rows = {
        row.id: row
        for row in db.scalars(
            select(Case)
            .where(Case.id.in_(case_ids))
            .order_by(Case.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }
    if set(rows) != case_ids:
        raise _not_found()
    for case in rows.values():
        require_case_team(principal, case.operations_team_id)
        if case.id in editing and case.deprecated_at is not None:
            raise ApiError(
                409, "ALLOCATION_CASE_ARCHIVED", "Restore each affected Case before this operation."
            )
    return rows


def _draft(db: Session, principal: Principal, draft_id: UUID) -> AllocationDraftRevision:
    row = db.scalar(
        select(AllocationDraftRevision)
        .where(AllocationDraftRevision.draft_id == draft_id)
        .order_by(AllocationDraftRevision.version.desc())
        .limit(1)
    )
    if row is None or row.owner_user_id != principal.user_id:
        raise _not_found()
    require_case_team(principal, row.operations_team_id)
    return row


def read_draft(db: Session, principal: Principal, draft_id: UUID) -> AllocationDraftRevision:
    """Private draft recovery always rechecks current team access and ownership."""
    return _draft(db, principal, draft_id)


def save_draft_in_transaction(
    db: Session,
    principal: Principal,
    content: DraftContent | DraftPayload,
    *,
    draft_id: UUID,
    expected_version: int,
    operation_id: str,
    now: datetime,
    based_on_proposal_id: UUID | None = None,
) -> OperationResult:
    """Persist a private draft without checking/reserving the current balance.

    An incomplete form is retained verbatim within the bounded draft contract.
    Contributors come only from authenticated saves and retained parent proposals;
    no caller-supplied editor list can erase an earlier material editor.
    """
    stored_content = (
        {"payment_id": str(content.payment_id), **content.fields}
        if isinstance(content, DraftPayload)
        else content.model_dump(mode="json")
    )
    payload = {
        "draft_id": str(draft_id),
        "expected_version": expected_version,
        "content": stored_content,
        "based_on_proposal_id": str(based_on_proposal_id) if based_on_proposal_id else None,
    }
    request_hash, replay = _start(db, principal, operation_id, "save_draft", payload)
    if replay:
        return replay
    _payment(db, principal, content.payment_id)
    lock_keys(db, [f"allocation-draft:{draft_id}"])
    previous = db.scalar(
        select(AllocationDraftRevision)
        .where(AllocationDraftRevision.draft_id == draft_id)
        .order_by(AllocationDraftRevision.version.desc())
        .limit(1)
    )
    editors: set[str] = set()
    previous_lines = []
    if previous:
        if previous.owner_user_id != principal.user_id:
            raise _not_found()
        require_case_team(principal, previous.operations_team_id)
        if previous.payment_id != content.payment_id:
            raise ApiError(409, "DRAFT_PAYMENT_CONFLICT", "A draft keeps its original payment.")
        editors.update(previous.material_editor_ids)
        previous_lines = previous.content.get("lines", [])
    if expected_version != (previous.version if previous else 0):
        raise ApiError(409, "DRAFT_VERSION_CONFLICT", "Reload the saved draft before editing it.")
    if previous is not None and previous.based_on_proposal_id is not None:
        if based_on_proposal_id not in {None, previous.based_on_proposal_id}:
            raise ApiError(409, "DRAFT_PARENT_CONFLICT", "A revision retains its original concern.")
        based_on_proposal_id = previous.based_on_proposal_id
    if based_on_proposal_id:
        parent = _proposal(db, principal, based_on_proposal_id)
        if parent.payment_id != content.payment_id:
            raise ApiError(409, "DRAFT_PAYMENT_CONFLICT", "The parent uses a different payment.")
        editors.update(parent.material_editor_ids)
        editors.add(str(parent.submitted_by_user_id))
        if previous is None:
            previous_lines = [line.model_dump(mode="json") for line in _lines(db, parent.id)]
    if stored_content.get("lines", []) != previous_lines:
        editors.add(str(principal.user_id))
    # Check authorization for any completed Case selection while still allowing
    # empty/incomplete rows to survive refresh. Full row validation is at submit.
    raw_lines = stored_content.get("lines", [])
    selected_cases = (
        {
            row["case_id"]
            for row in raw_lines
            if isinstance(row, dict) and type(row.get("case_id")) is int
        }
        if isinstance(raw_lines, (list, tuple))
        else set()
    )
    _cases(db, principal, selected_cases, editing=set())
    revision = AllocationDraftRevision(
        id=uuid4(),
        draft_id=draft_id,
        version=expected_version + 1,
        operations_team_id=require_operations(principal),
        owner_user_id=principal.user_id,
        payment_id=content.payment_id,
        content=stored_content,
        based_on_proposal_id=based_on_proposal_id,
        material_editor_ids=sorted(editors),
        saved_by_user_id=principal.user_id,
        created_at=_now(now),
    )
    db.add(revision)
    return _finish(
        db,
        principal,
        request_hash,
        OperationResult(
            operation_id=operation_id,
            kind="save_draft",
            resource_id=draft_id,
            version=revision.version,
        ),
        now,
    )


def _check_basis(snapshot: AllocationSnapshot, source_token: str, version: int) -> None:
    if snapshot.source.semantic_token != source_token:
        raise ApiError(
            409,
            "SOURCE_VERSION_CONFLICT",
            "Payment evidence changed. Refresh the preview and confirm again.",
            details={"current_source_token": snapshot.source.semantic_token},
        )
    if snapshot.version != version:
        raise ApiError(
            409,
            "ALLOCATION_VERSION_CONFLICT",
            "Effective allocations changed. Refresh the preview and confirm again.",
            details={"current_allocation_version": snapshot.version},
        )


def _latest_event(db: Session, proposal_id: UUID) -> AllocationProposalEvent:
    row = db.scalar(
        select(AllocationProposalEvent)
        .where(AllocationProposalEvent.proposal_id == proposal_id)
        .order_by(AllocationProposalEvent.version.desc())
        .limit(1)
    )
    if row is None:
        raise _not_found()
    return row


def _event(
    db: Session,
    proposal: AllocationProposal,
    principal: Principal,
    status: str,
    version: int,
    reason: str,
    now: datetime,
) -> None:
    db.add(
        AllocationProposalEvent(
            proposal_id=proposal.id,
            version=version,
            status=status,
            actor_user_id=principal.user_id,
            reason=reason,
            created_at=_now(now),
        )
    )


def _audit(
    db: Session,
    principal: Principal,
    proposal: AllocationProposal,
    status: str,
    now: datetime,
    *,
    ledger_version: int | None = None,
    reason: str | None = None,
) -> None:
    append_event(
        db,
        principal,
        lambda: _now(now),
        entity_kind="allocation",
        entity_id=str(proposal.id),
        event_type=f"allocation.{status}",
        before_values={},
        after_values={
            "payment_id": proposal.payment_id,
            "proposal_id": proposal.id,
            "source_token": proposal.source_token,
            "base_version": proposal.base_version,
            "ledger_version": ledger_version,
            "status": status,
            "changed_case_ids": ",".join(map(str, proposal.changed_case_ids)),
        },
        operations_team_id=proposal.operations_team_id,
        reason=proposal.reason if reason is None else reason,
    )


def _proposals(db: Session, payment_id: UUID) -> list[AllocationProposal]:
    return list(
        db.scalars(select(AllocationProposal).where(AllocationProposal.payment_id == payment_id))
    )


def allocation_changes(db, snapshot, lines):
    changed = set(changed_cases(snapshot.lines, lines))
    head = _head(db, snapshot.payment_id)
    if head is not None and head.source_token != snapshot.source.semantic_token:
        changed.update(line.case_id for line in snapshot.lines + tuple(lines))
    return tuple(sorted(changed))


def invalidate_stale_proposals(db, principal, payment_ids, now):
    """Retain fixed versions while releasing stale overlapping review work."""
    for payment_id in sorted(payment_ids, key=str):
        snapshot = read_snapshot(db, principal, payment_id)
        for proposal in _proposals(db, payment_id):
            event = _latest_event(db, proposal.id)
            if event.status in ACTIVE and (
                proposal.source_token != snapshot.source.semantic_token
                or proposal.base_version != snapshot.version
            ):
                reason = "Source evidence changed; review current evidence and resubmit."
                _event(
                    db,
                    proposal,
                    principal,
                    ProposalStatus.NEEDS_UPDATE,
                    event.version + 1,
                    reason,
                    now,
                )
                _audit(db, principal, proposal, ProposalStatus.NEEDS_UPDATE, now, reason=reason)


def submit_proposal_in_transaction(
    db: Session,
    principal: Principal,
    *,
    draft_id: UUID,
    expected_draft_version: int,
    operation_id: str,
    now: datetime,
    requires_review: bool = False,
) -> OperationResult:
    """Freeze an entire snapshot; reserve no funds; prevent overlapping active changes.

    requires_review is a trusted business-policy decision, never client supplied.
    Persisted approval/completion protection can force review regardless of it.
    """
    request_hash, replay = _start(
        db,
        principal,
        operation_id,
        "submit_proposal",
        {
            "draft_id": str(draft_id),
            "draft_version": expected_draft_version,
        },
    )
    if replay:
        return replay
    draft = _draft(db, principal, draft_id)
    payment = _payment(db, principal, draft.payment_id)
    lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
    lock_keys(db, [f"allocation-draft:{draft_id}"])
    draft = _draft(db, principal, draft_id)
    if draft.version != expected_draft_version:
        raise ApiError(409, "DRAFT_VERSION_CONFLICT", "Reload the draft before submitting it.")
    try:
        content = DraftContent.model_validate(draft.content)
    except ValidationError as error:
        raise ApiError(
            422,
            "ALLOCATION_DRAFT_INCOMPLETE",
            "Complete the allocation fields and refresh its preview before submitting.",
        ) from error
    snapshot = read_snapshot(db, principal, payment.id)
    _check_basis(snapshot, content.source_token, content.allocation_version)
    require_balance(snapshot.source, content.currency, content.lines)
    # Enforced at the ledger, so no route can submit a correction without a person's
    # explanation (review finding P1-2).
    require_correction_reason(snapshot.lines, content.lines, content.reason)
    changed = allocation_changes(db, snapshot, content.lines)
    if not changed:
        raise ApiError(422, "ALLOCATION_NO_CHANGE", "The proposal does not change any allocation.")
    cases = _cases(
        db,
        principal,
        {line.case_id for line in snapshot.lines + content.lines},
        editing=set(changed),
    )
    for other in _proposals(db, payment.id):
        if _latest_event(db, other.id).status in ACTIVE and set(changed) & set(
            other.changed_case_ids
        ):
            raise ApiError(
                409,
                "ALLOCATION_PROPOSAL_OVERLAP",
                "An active proposal already changes one of these allocations.",
                details={"existing_proposal_id": str(other.id)},
            )
    protected = set(
        db.scalars(
            select(AllocationProtection.case_id)
            .join(AllocationLedgerEntry)
            .where(AllocationLedgerEntry.payment_id == payment.id)
        )
    )
    completed = {case_id for case_id in changed if cases[case_id].stage == "Reconciled"}
    requires_review = requires_review or bool(set(changed) & protected) or bool(completed)
    head = _head(db, payment.id)
    if head and completed:
        _protect(db, principal, head, completed, "completed-case-observed-at-proposal", now)
    proposal = AllocationProposal(
        id=uuid4(),
        operations_team_id=require_operations(principal),
        payment_id=payment.id,
        draft_revision_id=draft.id,
        base_version=snapshot.version,
        source_token=content.source_token,
        currency=content.currency,
        changed_case_ids=list(changed),
        material_editor_ids=draft.material_editor_ids,
        submitted_by_user_id=principal.user_id,
        requires_review=requires_review,
        reason=content.reason,
        created_at=_now(now),
    )
    db.add(proposal)
    db.flush()
    for line in content.lines:
        db.add(
            AllocationProposalLine(
                proposal_id=proposal.id,
                case_id=line.case_id,
                amount_minor=int(line.amount * 100),
                attribution=line.attribution,
            )
        )
    status = ProposalStatus.PENDING_REVIEW if requires_review else ProposalStatus.READY
    _event(db, proposal, principal, status, 1, content.reason, now)
    _audit(db, principal, proposal, status, now)
    return _finish(
        db,
        principal,
        request_hash,
        OperationResult(
            operation_id=operation_id,
            kind="submit_proposal",
            resource_id=proposal.id,
            version=1,
            changed_case_ids=changed,
        ),
        now,
    )


def _proposal(db: Session, principal: Principal, proposal_id: UUID) -> AllocationProposal:
    row = db.get(AllocationProposal, proposal_id)
    if row is None:
        raise _not_found()
    require_case_team(principal, row.operations_team_id)
    return row


def _reviewer(principal: Principal, proposal: AllocationProposal) -> None:
    require_independent_reviewer(
        principal,
        proposal.operations_team_id,
        submitter_id=proposal.submitted_by_user_id,
        material_editor_ids=(UUID(value) for value in proposal.material_editor_ids),
    )


def _protect(
    db: Session,
    principal: Principal,
    head: AllocationLedgerEntry,
    case_ids: set[int],
    reference: str,
    now: datetime,
) -> None:
    existing = set(
        db.scalars(
            select(AllocationProtection.case_id).where(
                AllocationProtection.ledger_entry_id == head.id
            )
        )
    )
    for case_id in case_ids - existing:
        db.add(
            AllocationProtection(
                ledger_entry_id=head.id,
                case_id=case_id,
                conclusion_reference=reference,
                created_by_user_id=principal.user_id,
                created_at=_now(now),
            )
        )


def protect_ledger_in_transaction(
    db: Session,
    principal: Principal,
    *,
    payment_id: UUID,
    expected_version: int,
    case_ids: set[int],
    conclusion_reference: str,
    now: datetime,
) -> None:
    """Called by a verified approval/completion service in that same transaction.

    Acquire payment locks before any Case locks in the calling workflow. This
    records reliance; it does not itself approve or complete any Case.
    """
    if not conclusion_reference.strip() or len(conclusion_reference) > 200:
        raise ValueError("An immutable conclusion reference is required.")
    begin_write(db)
    payment = _payment(db, principal, payment_id)
    lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
    head = _head(db, payment_id)
    if head is None or head.version != expected_version:
        raise ApiError(409, "ALLOCATION_VERSION_CONFLICT", "Reload the current allocation.")
    if not case_ids <= {line.case_id for line in _lines(db, head.proposal_id)}:
        raise ApiError(422, "ALLOCATION_CASE_NOT_LINKED", "The conclusion must use linked Cases.")
    _cases(db, principal, case_ids, editing=case_ids)
    _protect(db, principal, head, case_ids, conclusion_reference, now)
    db.flush()


def apply_proposal_in_transaction(
    db: Session,
    principal: Principal,
    *,
    proposal_id: UUID,
    expected_event_version: int,
    operation_id: str,
    now: datetime,
) -> OperationResult:
    """Atomically activate/replace a complete snapshot, returning actual dependants.

    The caller then writes Case effects and commits everything once. Approval of
    this snapshot does not accept a difference, assert payment, or complete a Case.
    """
    request_hash, replay = _start(
        db,
        principal,
        operation_id,
        "apply_proposal",
        {"proposal_id": str(proposal_id), "event_version": expected_event_version},
    )
    if replay:
        return replay
    proposal = _proposal(db, principal, proposal_id)
    payment = _payment(db, principal, proposal.payment_id)
    lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
    event = _latest_event(db, proposal_id)
    if event.status == ProposalStatus.NEEDS_UPDATE:
        current_source = read_source(db, payment)
        if proposal.source_token != current_source.semantic_token:
            raise ApiError(
                409,
                "SOURCE_VERSION_CONFLICT",
                "Payment evidence changed. Refresh the preview and confirm again.",
                details={"current_source_token": current_source.semantic_token},
            )
    if event.version != expected_event_version or event.status not in ACTIVE:
        raise ApiError(409, "ALLOCATION_NOT_REVIEWABLE", "Reload the current proposal status.")
    if proposal.requires_review:
        _reviewer(principal, proposal)
    snapshot = read_snapshot(db, principal, payment.id)
    _check_basis(snapshot, proposal.source_token, proposal.base_version)
    lines = _lines(db, proposal_id)
    require_balance(snapshot.source, proposal.currency, lines)
    cases = _cases(
        db,
        principal,
        {line.case_id for line in snapshot.lines + lines},
        editing=set(proposal.changed_case_ids),
    )
    protected_now = set(
        db.scalars(
            select(AllocationProtection.case_id)
            .join(AllocationLedgerEntry)
            .where(AllocationLedgerEntry.payment_id == payment.id)
        )
    )
    if not proposal.requires_review and (
        set(proposal.changed_case_ids) & protected_now
        or any(cases[case_id].stage == "Reconciled" for case_id in proposal.changed_case_ids)
    ):
        raise ApiError(
            409,
            "ALLOCATION_REVIEW_REQUIRED",
            "An affected allocation now needs independent review. Refresh and resubmit.",
        )
    head = AllocationLedgerEntry(
        id=uuid4(),
        operations_team_id=proposal.operations_team_id,
        payment_id=payment.id,
        version=snapshot.version + 1,
        proposal_id=proposal_id,
        source_token=snapshot.source.semantic_token,
        applied_by_user_id=principal.user_id,
        created_at=_now(now),
    )
    db.add(head)
    db.flush()
    _event(db, proposal, principal, ProposalStatus.APPLIED, event.version + 1, proposal.reason, now)
    if proposal.requires_review:
        _protect(
            db,
            principal,
            head,
            set(proposal.changed_case_ids) & {line.case_id for line in lines},
            f"allocation-review:{proposal_id}",
            now,
        )
    # Disjoint proposals can coexist. Once any full snapshot changes the basis,
    # all remaining proposals from that basis need a fresh preview/resubmission.
    for other in _proposals(db, payment.id):
        if other.id == proposal_id:
            continue
        latest = _latest_event(db, other.id)
        if latest.status in ACTIVE:
            _event(
                db,
                other,
                principal,
                ProposalStatus.NEEDS_UPDATE,
                latest.version + 1,
                "Effective allocation version changed; refresh and resubmit.",
                now,
            )
    _audit(db, principal, proposal, ProposalStatus.APPLIED, now, ledger_version=head.version)
    return _finish(
        db,
        principal,
        request_hash,
        OperationResult(
            operation_id=operation_id,
            kind="apply_proposal",
            resource_id=proposal_id,
            version=head.version,
            changed_case_ids=tuple(proposal.changed_case_ids),
        ),
        now,
    )


def record_review_outcome_in_transaction(
    db: Session,
    principal: Principal,
    *,
    proposal_id: UUID,
    expected_event_version: int,
    outcome: ReviewOutcome,
    reason: str,
    operation_id: str,
    now: datetime,
) -> OperationResult:
    """Record a fixed outcome without releasing funds or restoring a Case.

    The Case service must perform per-Case original-conclusion checks before using
    REJECTED_ORIGINAL_PRESERVED and write any restoration in this same transaction.
    """
    if not reason.strip() or len(reason) > 2000:
        raise ApiError(422, "ALLOCATION_REASON_REQUIRED", "Explain this decision.")
    request_hash, replay = _start(
        db,
        principal,
        operation_id,
        "review_outcome",
        {
            "proposal_id": str(proposal_id),
            "event_version": expected_event_version,
            "outcome": outcome,
            "reason": reason,
        },
    )
    if replay:
        return replay
    proposal = _proposal(db, principal, proposal_id)
    payment = _payment(db, principal, proposal.payment_id)
    lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
    latest = _latest_event(db, proposal_id)
    if latest.version != expected_event_version or latest.status not in ACTIVE:
        raise ApiError(409, "ALLOCATION_NOT_REVIEWABLE", "Reload the current proposal status.")
    if outcome == ReviewOutcome.WITHDRAWN:
        if principal.user_id != proposal.submitted_by_user_id:
            raise ApiError(403, "FORBIDDEN", "Only the submitter can withdraw this proposal.")
    else:
        _reviewer(principal, proposal)
    _cases(db, principal, set(proposal.changed_case_ids), editing=set())
    _event(db, proposal, principal, outcome, latest.version + 1, reason.strip(), now)
    _audit(db, principal, proposal, outcome, now, reason=reason.strip())
    return _finish(
        db,
        principal,
        request_hash,
        OperationResult(
            operation_id=operation_id,
            kind="review_outcome",
            resource_id=proposal_id,
            version=latest.version + 1,
            changed_case_ids=tuple(proposal.changed_case_ids),
        ),
        now,
    )
