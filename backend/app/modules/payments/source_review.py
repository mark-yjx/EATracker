"""Frozen source selection, independent review and atomic dependent-Case effects."""

from decimal import Decimal, InvalidOperation
from typing import Literal
from uuid import UUID, uuid4

from pydantic import Field
from sqlalchemy import select

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.contracts import OperationResult
from app.modules.allocations.locking import lock_payments
from app.modules.allocations.permissions import require_independent_reviewer
from app.modules.allocations.sources import _row_semantics, digest, read_source
from app.modules.audit.service import append_event
from app.modules.cases.models import Case
from app.modules.payments.assessment_refresh import commit_with_refresh
from app.modules.payments.models import (
    ActualPaymentImport,
    ActualPaymentImportRow,
    PaymentSourceReview,
)
from app.modules.payments.workflow import Command
from app.security.policies import require_operations


class Submit(Command):
    row_id: UUID
    source_token: str = Field(pattern=r"^[a-f0-9]{64}$")
    allocation_version: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=2000)


class Review(Command):
    proposal_id: UUID
    expected_version: int = Field(ge=1)
    decision: Literal["approve", "reject"]
    reason: str = Field(min_length=1, max_length=2000)


def _events(db, payment_id):
    return list(
        db.scalars(
            select(PaymentSourceReview)
            .where(PaymentSourceReview.payment_id == payment_id)
            .order_by(PaymentSourceReview.version)
        )
    )


def _rows(db, payment_id):
    return list(
        db.scalars(
            select(ActualPaymentImportRow)
            .join(ActualPaymentImport, ActualPaymentImport.id == ActualPaymentImportRow.import_id)
            .where(ActualPaymentImportRow.actual_payment_id == payment_id)
            .order_by(
                ActualPaymentImport.created_at,
                ActualPaymentImportRow.row_number,
                ActualPaymentImportRow.id,
            )
        )
    )


def workspace(db, principal, payment_id):
    from app.modules.cases.financial import payment_dependents

    payment = store._payment(db, principal, payment_id)
    snapshot = store.read_snapshot(db, principal, payment_id)
    rows = _rows(db, payment_id)
    events = {event.proposal_id: event for event in _events(db, payment_id)}
    affected = list(
        db.scalars(
            select(Case)
            .where(Case.id.in_(payment_dependents(db, principal, {payment_id})))
            .order_by(Case.id)
        )
    )

    def proposal(event):
        independent = str(principal.user_id) not in {
            str(event.submitted_by_user_id),
            *event.material_editor_ids,
        }
        return {
            "id": str(event.proposal_id),
            "version": event.version,
            "row_id": str(event.row_id),
            "status": event.status,
            "reason": event.reason,
            "material_editor_ids": event.material_editor_ids,
            "can_review": independent and "case_supervisor" in principal.capabilities,
            "current": event.source_token == snapshot.source.semantic_token
            and event.allocation_version == snapshot.version,
        }

    return {
        "payment_id": str(payment_id),
        "source_token": snapshot.source.semantic_token,
        "allocation_version": snapshot.version,
        "effective": payment.source_payload,
        "issues": list(snapshot.source.issues),
        "affected_cases": [
            {
                "id": case.id,
                "subject": case.subject
                if case.deprecated_at is None or "case_supervisor" in principal.capabilities
                else f"Archived Case #{case.id}",
                "stage": case.stage,
                "after_stage": "Paid" if case.stage == "Reconciled" else case.stage,
                "archived": case.deprecated_at is not None,
            }
            for case in affected
        ],
        "rows": [
            {
                "id": str(row.id),
                "outcome": row.outcome,
                "values": row.submitted_payload,
                "import_id": str(row.import_id),
            }
            for row in rows
        ],
        "proposals": [proposal(event) for event in events.values()],
        "history": [
            {
                "version": event.version,
                "status": event.status,
                "reason": event.reason,
                "actor_id": str(event.actor_user_id),
                "created_at": event.created_at.isoformat(),
            }
            for event in _events(db, payment_id)
        ],
    }


def perform(db, principal, payment_id, body, now):
    from app.modules.cases.financial import payment_dependents, payment_impact

    affected: set[int] = set()
    try:
        kind = "source_review" if isinstance(body, Review) else "source_submit"
        hashed, previous = store._start(
            db,
            principal,
            body.operation_id,
            kind,
            {"payment_id": str(payment_id), **body.model_dump(mode="json")},
        )
        if previous is not None:
            commit_with_refresh(db)
            return {
                "id": body.operation_id,
                "state": "succeeded",
                "message": "Original source operation recovered.",
            }
        if not body.reason.strip():
            raise ApiError(422, "REASON_REQUIRED", "Explain the source decision.")
        payment = store._payment(db, principal, payment_id)
        lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
        snapshot = store.read_snapshot(db, principal, payment_id)
        events = _events(db, payment_id)
        version = max((event.version for event in events), default=0) + 1
        rows = {row.id: row for row in _rows(db, payment_id)}
        if isinstance(body, Submit):
            if (
                body.source_token != snapshot.source.semantic_token
                or body.allocation_version != snapshot.version
            ):
                raise ApiError(
                    409,
                    "SOURCE_CHANGED",
                    "Refresh the current source and allocation before submitting.",
                )
            if body.row_id not in rows:
                raise ApiError(404, "NOT_FOUND", "The retained source row was not found.")
            selected = rows[body.row_id]
            selected_batch = db.get(ActualPaymentImport, selected.import_id)
            if not snapshot.source.issues and _row_semantics(
                {
                    **selected.submitted_payload,
                    "currency": selected.submitted_payload.get("currency")
                    or selected_batch.currency,
                },
                selected_batch.amount_basis,
            ) == _row_semantics(
                {**payment.source_payload, "currency": snapshot.source.currency},
                payment.amount_basis,
            ):
                raise ApiError(422, "SOURCE_NO_CHANGE", "This source evidence is already current.")
            latest = {event.proposal_id: event for event in events}
            if any(
                event.status == "pending"
                and event.source_token == body.source_token
                and event.allocation_version == body.allocation_version
                for event in latest.values()
            ):
                raise ApiError(
                    409, "SOURCE_REVIEW_PENDING", "Review the existing fixed source proposal first."
                )
            hashes = []
            editors = set()
            for row in rows.values():
                batch = db.get(ActualPaymentImport, row.import_id)
                if row.outcome != "duplicate":
                    editors.add(str(batch.created_by_user_id))
                hashes.append(
                    digest(
                        _row_semantics(
                            {
                                **row.submitted_payload,
                                "currency": row.submitted_payload.get("currency") or batch.currency,
                            },
                            batch.amount_basis,
                        )
                    )
                )
            event = PaymentSourceReview(
                proposal_id=uuid4(),
                payment_id=payment_id,
                row_id=body.row_id,
                version=version,
                status="pending",
                source_token=body.source_token,
                allocation_version=body.allocation_version,
                superseded_hashes=sorted(set(hashes)),
                material_editor_ids=sorted(editors),
                submitted_by_user_id=principal.user_id,
                actor_user_id=principal.user_id,
                reason=body.reason.strip(),
                created_at=now,
            )
        else:
            prior = next(
                (event for event in reversed(events) if event.proposal_id == body.proposal_id), None
            )
            if prior is None:
                raise ApiError(404, "NOT_FOUND", "The source proposal was not found.")
            if prior.status != "pending" or prior.version != body.expected_version:
                raise ApiError(409, "SOURCE_REVIEW_CHANGED", "Reload the source review decision.")
            selected = rows[prior.row_id]
            batch = db.get(ActualPaymentImport, selected.import_id)
            require_independent_reviewer(
                principal,
                payment.operations_team_id,
                submitter_id=prior.submitted_by_user_id,
                material_editor_ids=[UUID(value) for value in prior.material_editor_ids],
            )
            if body.decision == "approve":
                if (
                    prior.source_token != snapshot.source.semantic_token
                    or prior.allocation_version != snapshot.version
                ):
                    raise ApiError(
                        409,
                        "SOURCE_CHANGED",
                        "The fixed source or allocation changed; submit a fresh proposal.",
                    )
                try:
                    amount = Decimal(selected.submitted_payload.get("amount") or "NaN")
                except InvalidOperation:
                    amount = Decimal("NaN")
                currency = selected.submitted_payload.get("currency") or batch.currency
                if (
                    not amount.is_finite()
                    or amount <= 0
                    or currency != "AUD"
                    or isinstance(amount.as_tuple().exponent, int)
                    and int(amount.as_tuple().exponent) < -2
                ):
                    raise ApiError(
                        422,
                        "SOURCE_NOT_ALLOCATABLE",
                        "Select a positive AUD source with supported precision.",
                    )
                if amount < snapshot.allocated or (
                    snapshot.lines and batch.amount_basis != snapshot.source.amount_basis
                ):
                    raise ApiError(
                        409,
                        "SOURCE_ALLOCATION_CONFLICT",
                        "The correction cannot underfund or relabel existing allocations.",
                    )
                affected = payment_dependents(db, principal, {payment_id})
                if any(
                    case.deprecated_at is not None
                    for case in db.scalars(
                        select(Case)
                        .where(Case.id.in_(affected))
                        .order_by(Case.id)
                        .with_for_update()
                    )
                ):
                    raise ApiError(
                        409,
                        "SOURCE_RESTORE_REQUIRED",
                        "Restore every affected archived Case before approval.",
                    )
            event = PaymentSourceReview(
                proposal_id=prior.proposal_id,
                payment_id=payment_id,
                row_id=prior.row_id,
                version=version,
                status="approved" if body.decision == "approve" else "rejected",
                source_token=prior.source_token,
                allocation_version=prior.allocation_version,
                superseded_hashes=prior.superseded_hashes,
                material_editor_ids=prior.material_editor_ids,
                submitted_by_user_id=prior.submitted_by_user_id,
                actor_user_id=principal.user_id,
                reason=body.reason.strip(),
                created_at=now,
            )
        db.add(event)
        db.flush()
        if event.status == "approved":
            after = read_source(db, payment)
            if not after.usable:
                raise ApiError(
                    409,
                    "SOURCE_CONFLICT_REMAINS",
                    "This selection does not resolve the source issues.",
                )
            if after.semantic_token != snapshot.source.semantic_token:
                store.invalidate_stale_proposals(db, principal, {payment_id}, now)
                payment_impact(db, principal, affected, now, body.reason.strip())
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="allocation",
            entity_id=str(event.id),
            event_type=f"allocation.source_{event.status}",
            before_values={},
            after_values={
                "payment_id": str(payment_id),
                "proposal_id": str(event.proposal_id),
                "base_version": event.version,
                "status": event.status,
            },
            operations_team_id=payment.operations_team_id,
            reason=body.reason.strip(),
        )
        store._finish(
            db,
            principal,
            hashed,
            OperationResult(
                operation_id=body.operation_id,
                kind=kind,
                resource_id=event.proposal_id,
                version=event.version,
            ),
            now,
        )
        commit_with_refresh(db)
        return {
            "id": body.operation_id,
            "state": "succeeded",
            "message": f"Source decision {event.status}; "
            "original deliveries and money allocations retained.",
        }
    except Exception:
        db.rollback()
        raise
