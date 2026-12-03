"""Authenticated business adapters around the shared allocation ledger."""

from datetime import datetime
from decimal import Decimal
from uuid import UUID

from pydantic import JsonValue
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.contracts import DraftPayload, ReviewOutcome
from app.modules.allocations.locking import lock_operation
from app.modules.allocations.models import (
    AllocationProposal,
    AllocationProposalEvent,
    AllocationProposalLine,
)
from app.modules.payments.assessment_refresh import commit_with_refresh
from app.modules.payments.schemas import (
    AllocationDraftOut,
    AllocationLineOut,
    AllocationOperationOut,
    AllocationProposalOut,
    AllocationSnapshotOut,
)
from app.security.policies import require_case_team, require_operations
from app.security.principal import Principal


def _operation_out(result) -> AllocationOperationOut:
    return AllocationOperationOut(
        operation_id=result.operation_id,
        kind=result.kind,
        resource_id=result.resource_id,
        version=result.version,
        changed_case_ids=list(result.changed_case_ids),
    )


def read_payment_allocation(
    db: Session, principal: Principal, payment_id: UUID
) -> AllocationSnapshotOut:
    snapshot = store.read_snapshot(db, principal, payment_id)
    return AllocationSnapshotOut(
        payment_id=snapshot.payment_id,
        version=snapshot.version,
        source_token=snapshot.source.semantic_token,
        source_amount=(
            None if snapshot.source.amount is None else format(snapshot.source.amount, "f")
        ),
        source_currency=snapshot.source.currency,
        source_basis=snapshot.source.amount_basis,
        source_usable=snapshot.source.usable,
        source_issues=list(snapshot.source.issues),
        lines=[
            AllocationLineOut.model_validate(line.model_dump(mode="json"))
            for line in snapshot.lines
        ],
        allocated=format(snapshot.allocated, "f"),
        remaining=None if snapshot.remaining is None else format(snapshot.remaining, "f"),
    )


def save_allocation_draft(
    db: Session,
    principal: Principal,
    payment_id: UUID,
    draft_id: UUID,
    *,
    expected_version: int,
    operation_id: str,
    fields: dict[str, JsonValue],
    now: datetime,
    based_on_proposal_id: UUID | None,
) -> AllocationOperationOut:
    payload = DraftPayload(payment_id=payment_id, fields=fields)
    try:
        result = store.save_draft_in_transaction(
            db,
            principal,
            payload,
            draft_id=draft_id,
            expected_version=expected_version,
            operation_id=operation_id,
            now=now,
            based_on_proposal_id=based_on_proposal_id,
        )
        commit_with_refresh(db)
        return _operation_out(result)
    except Exception:
        db.rollback()
        raise


def read_allocation_draft(db: Session, principal: Principal, draft_id: UUID) -> AllocationDraftOut:
    revision = store.read_draft(db, principal, draft_id)
    content = dict(revision.content)
    payment_id = UUID(content.pop("payment_id"))
    return AllocationDraftOut(
        draft_id=revision.draft_id,
        payment_id=payment_id,
        version=revision.version,
        fields=content,
        updated_at=revision.created_at,
    )


def _proposal_out(db: Session, principal: Principal, proposal: AllocationProposal):
    require_case_team(principal, proposal.operations_team_id)
    event = db.scalar(
        select(AllocationProposalEvent)
        .where(AllocationProposalEvent.proposal_id == proposal.id)
        .order_by(AllocationProposalEvent.version.desc())
        .limit(1)
    )
    if event is None:
        raise ApiError(404, "NOT_FOUND", "The allocation proposal was not found.")
    lines = list(
        db.scalars(
            select(AllocationProposalLine)
            .where(AllocationProposalLine.proposal_id == proposal.id)
            .order_by(AllocationProposalLine.case_id)
        )
    )
    return AllocationProposalOut(
        id=proposal.id,
        payment_id=proposal.payment_id,
        version=event.version,
        status=event.status,
        source_token=proposal.source_token,
        base_version=proposal.base_version,
        currency=proposal.currency,
        requires_review=proposal.requires_review,
        submitted_by_user_id=proposal.submitted_by_user_id,
        material_editor_ids=[UUID(editor) for editor in proposal.material_editor_ids],
        changed_case_ids=list(proposal.changed_case_ids),
        reason=proposal.reason,
        lines=[
            AllocationLineOut(
                case_id=line.case_id,
                amount=format(Decimal(line.amount_minor).scaleb(-2), "f"),
                attribution=line.attribution,
            )
            for line in lines
        ],
    )


def read_allocation_proposal(
    db: Session, principal: Principal, proposal_id: UUID
) -> AllocationProposalOut:
    proposal = db.get(AllocationProposal, proposal_id)
    if proposal is None:
        raise ApiError(404, "NOT_FOUND", "The allocation proposal was not found.")
    return _proposal_out(db, principal, proposal)


def read_allocation_operation(
    db: Session, principal: Principal, operation_id: str
) -> AllocationOperationOut:
    result = store.load_operation(db, principal, operation_id)
    if result is None:
        raise ApiError(404, "NOT_FOUND", "The allocation operation was not found.")
    return _operation_out(result)


def submit_allocation_proposal(
    db: Session,
    principal: Principal,
    draft_id: UUID,
    *,
    expected_draft_version: int,
    operation_id: str,
    now: datetime,
) -> AllocationOperationOut:
    try:
        lock_operation(db, require_operations(principal), operation_id)
        replay = store.load_operation(db, principal, operation_id)
        result = store.submit_proposal_in_transaction(
            db,
            principal,
            draft_id=draft_id,
            expected_draft_version=expected_draft_version,
            operation_id=operation_id,
            now=now,
            requires_review=False,
        )
        if replay is None:
            from app.modules.cases.financial import payment_impact

            payment_impact(
                db,
                principal,
                result.changed_case_ids,
                now,
                "A formal allocation correction awaits review.",
            )
        commit_with_refresh(db)
        return _operation_out(result)
    except Exception:
        db.rollback()
        raise


def apply_allocation_proposal(
    db: Session,
    principal: Principal,
    proposal_id: UUID,
    *,
    expected_event_version: int,
    operation_id: str,
    now: datetime,
) -> AllocationOperationOut:
    try:
        lock_operation(db, require_operations(principal), operation_id)
        replay = store.load_operation(db, principal, operation_id)
        result = store.apply_proposal_in_transaction(
            db,
            principal,
            proposal_id=proposal_id,
            expected_event_version=expected_event_version,
            operation_id=operation_id,
            now=now,
        )
        if replay is None:
            from app.modules.cases.financial import payment_impact

            payment_impact(
                db,
                principal,
                result.changed_case_ids,
                now,
                "Effective payment allocations changed; recheck the conclusion.",
            )
        commit_with_refresh(db)
        return _operation_out(result)
    except Exception:
        db.rollback()
        raise


def record_allocation_review_outcome(
    db: Session,
    principal: Principal,
    proposal_id: UUID,
    *,
    expected_event_version: int,
    outcome: str,
    reason: str,
    operation_id: str,
    now: datetime,
) -> AllocationOperationOut:
    try:
        lock_operation(db, require_operations(principal), operation_id)
        replay = store.load_operation(db, principal, operation_id)
        result = store.record_review_outcome_in_transaction(
            db,
            principal,
            proposal_id=proposal_id,
            expected_event_version=expected_event_version,
            outcome=ReviewOutcome(outcome),
            reason=reason,
            operation_id=operation_id,
            now=now,
        )
        if replay is None:
            from app.modules.cases.financial import payment_impact

            payment_impact(
                db,
                principal,
                result.changed_case_ids,
                now,
                reason,
                preserve_original=outcome == "rejected_original_preserved",
            )
        commit_with_refresh(db)
        return _operation_out(result)
    except Exception:
        db.rollback()
        raise
