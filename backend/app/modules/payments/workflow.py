"""Browser workflow over the authoritative ledger and retained operation receipts.

Preview reads a saved draft and current evidence. Confirm rechecks the whole
preview under the payment/Case locks, then freezes and applies (or submits for
independent review) in one transaction. No browser balance is trusted.
"""

import importlib
import importlib.util
from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4

from pydantic import BaseModel, ConfigDict, Field, JsonValue, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.contracts import (
    AllocationSnapshot,
    DraftContent,
    DraftPayload,
    OperationResult,
    ReviewOutcome,
)
from app.modules.allocations.invariants import require_balance, total
from app.modules.allocations.locking import lock_keys, lock_operation, lock_payments
from app.modules.allocations.models import (
    AllocationDraftRevision,
    AllocationLedgerEntry,
    AllocationProtection,
)
from app.modules.allocations.sources import digest
from app.modules.audit.service import append_event
from app.modules.calculations.models import CalculationResult
from app.modules.cases.models import Case
from app.modules.payments.assessment_refresh import commit_with_refresh, queue_refresh
from app.modules.payments.models import ActualPayment, PaymentSourceReview
from app.modules.payments.projections import (
    allocation_totals,
    attribution_blockers,
    expected_money,
    identity_fields,
    latest_source,
    money,
    referenced_payments,
    related_payments,
)
from app.modules.payments.routine_commands import (
    require_correction_reason,
    routine_fields,
    source_attribution,
)
from app.modules.payments.source_views import effective_payment
from app.security.policies import require_operations
from app.security.principal import Principal


class Command(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: str = Field(min_length=1, max_length=100)


class SaveDraft(Command):
    expected_draft_version: int = Field(ge=0)
    draft_id: UUID | None = None
    based_on_proposal_id: UUID | None = None
    source_version: str = Field(pattern=r"^[0-9a-f]{64}$")
    allocation_version: int = Field(ge=0)
    lines: list[dict[str, JsonValue]] = Field(max_length=500)
    reason: str = Field(default="", max_length=2000)
    action_code: Literal["allocate_payment", "correct_allocation"] | None = None


class Preview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft_id: UUID
    expected_draft_version: int = Field(ge=1)


class Confirm(Command):
    preview_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    draft_id: UUID
    expected_draft_version: int = Field(ge=1)


class Review(Command):
    proposal_id: UUID
    expected_version: int = Field(ge=1)
    decision: str = Field(pattern=r"^(approve|return_changes|reject|preserve_original|withdraw)$")
    reason: str = Field(min_length=1, max_length=2000)


class Compare(Command):
    expected_case_version: int = Field(ge=1)
    reason: str = Field(default="", max_length=2000)


def financial_module():
    # Package 02 is independently deployable. Advertise optional lifecycle actions
    # only when package 03's real implementation is installed, never placeholder URLs.
    name = "app.modules.cases.financial"
    return importlib.import_module(name) if importlib.util.find_spec(name) else None


def payment_impact(
    db: Session, principal: Principal, case_ids, now, reason, *, preserve_original: bool = False
) -> None:
    module = financial_module()
    if module is not None:
        module.payment_impact(
            db, principal, case_ids, now, reason, preserve_original=preserve_original
        )
    elif any(
        case.stage in {"Paid", "Reconciled"}
        for case in db.scalars(select(Case).where(Case.id.in_(case_ids)))
    ):
        raise ApiError(
            409,
            "LIFECYCLE_INTEGRATION_REQUIRED",
            "Completed Case corrections require the financial lifecycle service.",
        )


def _child(operation_id: str, action: str) -> str:
    return "workflow:" + digest({"operation": operation_id, "action": action})


def _result(result: OperationResult) -> dict:
    messages = {
        "workflow_draft": "Private draft saved; no money was allocated.",
        "workflow_confirm": "The complete allocation group was confirmed.",
        "workflow_submit": "The fixed correction was submitted for independent review.",
        "workflow_review": "The review decision was recorded.",
        "workflow_compare": "A new comparison was recorded from the current evidence.",
    }
    return {
        "id": result.operation_id,
        "state": "succeeded",
        "message": messages.get(result.kind, "The original operation completed."),
    }


def recover(db: Session, principal: Principal, operation_id: str) -> dict:
    lock_operation(db, require_operations(principal), operation_id)
    result = store.load_operation(db, principal, operation_id)
    if result is not None:
        return _result(result)
    module = financial_module()
    if module is not None:
        financial_result = module.load_financial_operation(db, principal, operation_id)
        if financial_result is not None:
            return financial_result
    raise ApiError(404, "NOT_FOUND", "The original operation has not been recorded.")


def _draft_out(revision: AllocationDraftRevision) -> dict:
    fields = revision.content
    return {
        "based_on_proposal_id": str(parent)
        if (parent := getattr(revision, "based_on_proposal_id", None))
        else None,
        "id": str(revision.draft_id),
        "version": revision.version,
        "source_version": fields.get("source_token"),
        "allocation_version": fields.get("allocation_version"),
        "lines": fields.get("lines", []),
        "reason": fields.get("reason", ""),
    }


def _impact_preview(
    db,
    principal,
    snapshot,
    lines,
    reason,
    *,
    draft_version: int,
    lock: bool = False,
    ignore_proposal: UUID | None = None,
    locked_payment_ids: set[UUID] | None = None,
) -> dict:
    changed = store.allocation_changes(db, snapshot, lines)
    case_ids = {line.case_id for line in snapshot.lines + tuple(lines)}
    query = select(Case).where(Case.id.in_(case_ids)).order_by(Case.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    cases = list(db.scalars(query))
    if {case.id for case in cases} != case_ids or any(
        case.operations_team_id != require_operations(principal) for case in cases
    ):
        raise ApiError(404, "NOT_FOUND", "An affected Case was not found.")
    if locked_payment_ids is not None and any(
        item.id not in locked_payment_ids for item in related_payments(db, principal, case_ids)
    ):
        raise ApiError(
            409,
            "ALLOCATION_CONTEXT_CHANGED",
            "Related payments changed; refresh the whole-group preview.",
        )
    protected = set(
        db.scalars(
            select(AllocationProtection.case_id)
            .join(AllocationLedgerEntry)
            .where(AllocationLedgerEntry.payment_id == snapshot.payment_id)
        )
    )
    requires_review = bool(set(changed) & protected) or any(
        case.id in changed and case.stage == "Reconciled" for case in cases
    )
    before = {line.case_id: line.amount for line in snapshot.lines}
    after = {line.case_id: line.amount for line in lines}
    other_totals, dependencies = allocation_totals(
        db, principal, case_ids, snapshot.source.currency, exclude_payment=snapshot.payment_id
    )
    impacts = []
    for case in cases:
        expected = expected_money(db, case)
        other_amount = other_totals[case.id]
        new_amount = (
            after.get(case.id, Decimal(0)) + other_amount if other_amount is not None else None
        )
        old_amount = (
            before.get(case.id, Decimal(0)) + other_amount if other_amount is not None else None
        )
        impacts.append(
            {
                "case_id": case.id,
                "subject": case.subject,
                "expected": expected,
                "before": money(old_amount, snapshot.source.currency),
                "after": money(new_amount, snapshot.source.currency),
                "variance": money(new_amount - Decimal(expected["amount"]), expected["currency"])
                if expected
                and new_amount is not None
                and expected["currency"] == snapshot.source.currency
                else None,
                "state_effect": "Requires independent review"
                if requires_review and case.id in changed
                else "Recompare current evidence"
                if case.id in changed
                else "Unchanged",
                "reason": reason,
                "changed": case.id in changed,
                "archived": case.deprecated_at is not None,
            }
        )
    issues = (
        ["Restore every changed archived Case before confirming."]
        if any(case.id in changed and case.deprecated_at is not None for case in cases)
        else []
    )
    if not changed:
        issues.append("The draft does not change an allocation.")
    for other in store._proposals(db, snapshot.payment_id):
        if (
            other.id != ignore_proposal
            and store._latest_event(db, other.id).status in store.ACTIVE
            and set(changed) & set(other.changed_case_ids)
        ):
            issues.append("A pending proposal already changes an affected allocation.")
    allocated = total(lines)
    value = {
        "draft_version": draft_version,
        "source_version": snapshot.source.semantic_token,
        "allocation_version": snapshot.version,
        "allocated": money(allocated, snapshot.source.currency),
        "remaining": money(snapshot.source.amount - allocated, snapshot.source.currency),
        "cases": impacts,
        "requires_review": requires_review,
        "issues": issues,
        "can_confirm": not issues,
    }
    value["id"] = digest(
        {
            "payment": str(snapshot.payment_id),
            "preview": value,
            "other_allocations": dependencies,
            "cases": {str(case.id): case.version for case in cases},
            "lines": [line.model_dump(mode="json") for line in lines],
        }
    )
    return value


def preview(
    db: Session, principal: Principal, payment_id: UUID, body: Preview, *, lock: bool = False
) -> dict:
    payment = store._payment(db, principal, payment_id)
    revision = store.read_draft(db, principal, body.draft_id)
    if revision.payment_id != payment_id:
        raise ApiError(404, "NOT_FOUND", "The draft was not found for this payment.")
    if revision.version != body.expected_draft_version:
        raise ApiError(409, "DRAFT_VERSION_CONFLICT", "Reload the current draft before previewing.")
    try:
        content = DraftContent.model_validate(revision.content)
    except ValidationError as error:
        raise ApiError(
            422, "ALLOCATION_DRAFT_INCOMPLETE", "Complete every allocation field."
        ) from error
    resources = {}
    if lock:
        initial = store.read_snapshot(db, principal, payment_id)
        affected_ids = {line.case_id for line in initial.lines + content.lines}
        resources = {item.id: item for item in related_payments(db, principal, affected_ids)}
        resources[payment.id] = payment
        lock_payments(
            db,
            require_operations(principal),
            [(item.id, item.source_name) for item in resources.values()],
        )
        lock_keys(db, [f"allocation-draft:{body.draft_id}"])
        current_revision = store.read_draft(db, principal, body.draft_id)
        if current_revision.version != body.expected_draft_version:
            raise ApiError(
                409, "DRAFT_VERSION_CONFLICT", "The draft changed while confirming; refresh."
            )
    snapshot = store.read_snapshot(db, principal, payment_id)
    store._check_basis(snapshot, content.source_token, content.allocation_version)
    require_balance(snapshot.source, content.currency, content.lines)
    # Rechecked on the current ledger so a draft saved earlier cannot carry a
    # correction through preview or confirmation without an explanation.
    require_correction_reason(snapshot.lines, content.lines, content.reason)
    return _impact_preview(
        db,
        principal,
        snapshot,
        content.lines,
        content.reason,
        draft_version=revision.version,
        lock=lock,
        locked_payment_ids=set(resources) if lock else None,
    )


def save_draft(
    db: Session, principal: Principal, payment_id: UUID, body: SaveDraft, now: datetime
) -> dict:
    """Retain the author’s proposed split and its reviewed evidence token before confirmation."""
    try:
        payload = {"payment_id": str(payment_id), **body.model_dump(mode="json")}
        if body.action_code is None:
            payload.pop("action_code")  # Preserve existing operation receipt hashes.
        request_hash, previous = store._start(
            db, principal, body.operation_id, "workflow_draft", payload
        )
        if previous is None:
            lock_operation(db, require_operations(principal), _child(body.operation_id, "draft"))
            payment = store._payment(db, principal, payment_id)
            lock_payments(db, require_operations(principal), [(payment.id, payment.source_name)])
            draft_id = body.draft_id or uuid4()
            head = store._head(db, payment_id)
            prior_draft = store.read_draft(db, principal, body.draft_id) if body.draft_id else None
            parent_id = (
                body.based_on_proposal_id
                or (
                    getattr(prior_draft, "based_on_proposal_id", None)
                    if prior_draft is not None
                    else None
                )
                or (head.proposal_id if head else None)
            )
            lines, reason = routine_fields(
                db, principal, payment, body.lines, body.reason, body.action_code
            )
            fields = {
                "source_token": body.source_version,
                "allocation_version": body.allocation_version,
                "currency": "AUD",
                "lines": lines,
                "reason": reason,
            }
            result = store.save_draft_in_transaction(
                db,
                principal,
                DraftPayload(payment_id=payment_id, fields=fields),
                draft_id=draft_id,
                expected_version=body.expected_draft_version,
                operation_id=_child(body.operation_id, "draft"),
                now=now,
                based_on_proposal_id=parent_id,
            )
            previous = store._finish(
                db,
                principal,
                request_hash,
                OperationResult(
                    operation_id=body.operation_id,
                    kind="workflow_draft",
                    resource_id=result.resource_id,
                    version=result.version,
                ),
                now,
            )
        revision = db.scalar(
            select(AllocationDraftRevision).where(
                AllocationDraftRevision.draft_id == previous.resource_id,
                AllocationDraftRevision.version == previous.version,
            )
        )
        if revision is None:
            raise ApiError(404, "NOT_FOUND", "The saved draft was not found.")
        result = _draft_out(revision)
        commit_with_refresh(db)
        return result
    except Exception:
        db.rollback()
        raise


def confirm(
    db: Session, principal: Principal, payment_id: UUID, body: Confirm, now: datetime
) -> dict:
    """Replay the operation receipt or confirm the reviewed draft against its current source
    and ledger. An outdated preview requires a new review."""
    try:
        payload = {"payment_id": str(payment_id), **body.model_dump(mode="json")}
        request_hash, previous = store._start(
            db, principal, body.operation_id, "workflow_confirm", payload
        )
        if previous is not None:
            queue_refresh(db, principal, previous.changed_case_ids, now)
            commit_with_refresh(db)
            return _result(previous)
        for action in ("submit", "apply"):
            lock_operation(db, require_operations(principal), _child(body.operation_id, action))
        impact = preview(
            db,
            principal,
            payment_id,
            Preview(draft_id=body.draft_id, expected_draft_version=body.expected_draft_version),
            lock=True,
        )
        if impact["id"] != body.preview_id or not impact["can_confirm"]:
            raise ApiError(
                409, "ALLOCATION_PREVIEW_CHANGED", "Review the current whole-group impact again."
            )
        submitted = store.submit_proposal_in_transaction(
            db,
            principal,
            draft_id=body.draft_id,
            expected_draft_version=body.expected_draft_version,
            operation_id=_child(body.operation_id, "submit"),
            now=now,
        )
        proposal = store._proposal(db, principal, submitted.resource_id)
        kind = "workflow_submit"
        if not proposal.requires_review:
            store.apply_proposal_in_transaction(
                db,
                principal,
                proposal_id=proposal.id,
                expected_event_version=1,
                operation_id=_child(body.operation_id, "apply"),
                now=now,
            )
            kind = "workflow_confirm"
        payment_impact(db, principal, submitted.changed_case_ids, now, proposal.reason)
        result = store._finish(
            db,
            principal,
            request_hash,
            OperationResult(
                operation_id=body.operation_id,
                kind=kind,
                resource_id=proposal.id,
                version=store._latest_event(db, proposal.id).version,
                changed_case_ids=submitted.changed_case_ids,
            ),
            now,
        )
        commit_with_refresh(db)
        return _result(result)
    except Exception:
        db.rollback()
        raise


def review(
    db: Session, principal: Principal, payment_id: UUID, body: Review, now: datetime
) -> dict:
    try:
        payload = {"payment_id": str(payment_id), **body.model_dump(mode="json")}
        request_hash, previous = store._start(
            db, principal, body.operation_id, "workflow_review", payload
        )
        if previous is not None:
            queue_refresh(db, principal, previous.changed_case_ids, now)
            commit_with_refresh(db)
            return _result(previous)
        lock_operation(db, require_operations(principal), _child(body.operation_id, "review"))
        proposal = store._proposal(db, principal, body.proposal_id)
        if proposal.payment_id != payment_id:
            raise ApiError(404, "NOT_FOUND", "The proposal was not found for this payment.")
        if not body.reason.strip():
            raise ApiError(422, "ALLOCATION_REASON_REQUIRED", "Explain this decision.")
        if body.decision == "approve":
            result = store.apply_proposal_in_transaction(
                db,
                principal,
                proposal_id=proposal.id,
                expected_event_version=body.expected_version,
                operation_id=_child(body.operation_id, "review"),
                now=now,
            )
        else:
            outcomes = {
                "return_changes": ReviewOutcome.RETURNED,
                "reject": ReviewOutcome.REJECTED_ISSUE_REMAINS,
                "preserve_original": ReviewOutcome.REJECTED_ORIGINAL_PRESERVED,
                "withdraw": ReviewOutcome.WITHDRAWN,
            }
            result = store.record_review_outcome_in_transaction(
                db,
                principal,
                proposal_id=proposal.id,
                expected_event_version=body.expected_version,
                outcome=outcomes[body.decision],
                reason=body.reason,
                operation_id=_child(body.operation_id, "review"),
                now=now,
            )
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="allocation",
            entity_id=str(proposal.id),
            event_type="allocation.workflow_review",
            before_values={},
            after_values={"status": body.decision, "proposal_id": proposal.id},
            operations_team_id=require_operations(principal),
            reason=body.reason,
        )
        payment_impact(
            db,
            principal,
            result.changed_case_ids,
            now,
            body.reason,
            preserve_original=body.decision == "preserve_original",
        )
        result = store._finish(
            db,
            principal,
            request_hash,
            OperationResult(
                operation_id=body.operation_id,
                kind="workflow_review",
                resource_id=proposal.id,
                version=result.version,
                changed_case_ids=result.changed_case_ids,
            ),
            now,
        )
        commit_with_refresh(db)
        return _result(result)
    except Exception:
        db.rollback()
        raise


def workspace(db: Session, principal: Principal, payment_id: UUID) -> dict:
    payment = store._payment(db, principal, payment_id)
    snapshot = store.read_snapshot(db, principal, payment_id)
    draft = db.scalar(
        select(AllocationDraftRevision)
        .where(
            AllocationDraftRevision.payment_id == payment_id,
            AllocationDraftRevision.owner_user_id == principal.user_id,
        )
        .order_by(AllocationDraftRevision.created_at.desc(), AllocationDraftRevision.version.desc())
        .limit(1)
    )
    candidates = list(
        db.scalars(
            select(Case)
            .where(Case.operations_team_id == require_operations(principal))
            .order_by(Case.id)
        )
    )
    current = {line.case_id: line.amount for line in snapshot.lines}
    confirmed, _ = allocation_totals(
        db, principal, {case.id for case in candidates}, snapshot.source.currency
    )
    proposals = []
    for proposal in store._proposals(db, payment_id):
        event = store._latest_event(db, proposal.id)
        independent = "case_supervisor" in principal.capabilities and str(
            principal.user_id
        ) not in {str(proposal.submitted_by_user_id), *proposal.material_editor_ids}
        active = event.status in store.ACTIVE
        lines = store._lines(db, proposal.id)
        base = db.scalar(
            select(AllocationLedgerEntry).where(
                AllocationLedgerEntry.payment_id == payment_id,
                AllocationLedgerEntry.version == proposal.base_version,
            )
        )
        before_lines = store._lines(db, base.proposal_id) if base else ()
        baseline = AllocationSnapshot(
            payment_id=payment_id,
            version=proposal.base_version,
            source=snapshot.source,
            lines=before_lines,
            allocated=total(before_lines),
            remaining=snapshot.source.amount - total(before_lines)
            if snapshot.source.amount is not None
            else None,
        )
        impact = _impact_preview(
            db,
            principal,
            baseline,
            lines,
            proposal.reason,
            draft_version=1,
            ignore_proposal=proposal.id,
        )
        impact["requires_review"] = proposal.requires_review
        impact.update(
            source_version=proposal.source_token, allocation_version=proposal.base_version
        )
        states = {
            "ready": "pending",
            "pending_review": "pending",
            "rejected_issue_remains": "rejected",
            "rejected_original_preserved": "preserved",
        }
        proposals.append(
            {
                "lines": [line.model_dump(mode="json") for line in lines],
                "reason": proposal.reason,
                "id": str(proposal.id),
                "version": event.version,
                "state": states.get(event.status, event.status),
                "submitter_id": str(proposal.submitted_by_user_id),
                "editor_ids": proposal.material_editor_ids,
                "preview": impact,
                "permissions": {
                    "approve": active and independent,
                    "return_changes": active and independent,
                    "reject": active and independent,
                    "preserve_original": active and independent and financial_module() is not None,
                    "withdraw": active and proposal.submitted_by_user_id == principal.user_id,
                },
                "independence_error": None
                if independent
                else "The submitter and material editors cannot review this version.",
                "decision_reason": event.reason,
            }
        )
    return {
        "payment_id": str(payment.id),
        "source_version": snapshot.source.semantic_token,
        "allocation_version": snapshot.version,
        "source_label": payment.source_name,
        "source_reference": payment.source_reference,
        "amount": money(snapshot.source.amount, snapshot.source.currency),
        "allocated": money(snapshot.allocated, snapshot.source.currency),
        "remaining": money(snapshot.remaining, snapshot.source.currency),
        "source_state": "usable"
        if snapshot.source.usable
        else "conflict"
        if "source_conflict" in snapshot.source.issues
        else "needs_classification",
        "source_explanation": "; ".join(snapshot.source.issues)
        or "The source is usable; only effective ledger allocations consume its balance.",
        "current_lines": [line.model_dump(mode="json") for line in snapshot.lines],
        "candidates": [
            {
                "case_id": case.id,
                "subject": case.subject,
                "expected": expected_money(db, case),
                "confirmed": money(confirmed.get(case.id), snapshot.source.currency),
                "source_attribution": source_attribution(db, case, payment),
            }
            for case in candidates
            if case.deprecated_at is None or case.id in current
        ],
        "draft": _draft_out(draft) if draft else None,
        "proposals": proposals,
        "can_edit": True,
    }


def advertisement(payment_id: UUID, case_id: int | None = None) -> dict:
    base = f"/api/actual-payments/{payment_id}/workflow"
    result = {
        "version": "phase3-v1",
        "workspace": f"{base}/workspace",
        "save_draft": f"{base}/draft",
        "preview": f"{base}/preview",
        "confirm": f"{base}/confirm",
        "review": f"{base}/review",
        "operations": "/api/payment-workflow-operations",
    }
    if case_id is not None:
        result["compare"] = f"/api/cases/{case_id}/actual-payments/{payment_id}/comparison"
        if financial_module() is not None:
            result.update(
                lifecycle_actions=f"/api/cases/{case_id}/financial-actions",
                record_paid=f"/api/cases/{case_id}/payment-completion",
                complete=f"/api/cases/{case_id}/reconciliation-completion",
            )
    return result


_RELATION_RANK = {"allocated": 0, "identifier": 1, "reference": 2, "none": 3}
# Strongest evidence first; short labels keep the reasons readable on a phone.
_MATCH_LABELS = {
    "internal_payment_id": "Payment ID",
    "external_reference": "Payment reference",
    "business_reference": "SOW",
    "chartfield": "Chartfield",
    "ps_code": "PS code",
}


def _attribution_issue(field: dict) -> str:
    if field["key"] == "identifier_conflict":
        return field["explanation"]
    if field["status"] == "mismatch":
        return f"{field['label']} differs: Case {field['expected']}, payment {field['actual']}"
    return f"{field['label']} is not stated by the payment (Case: {field['expected']})"


def payment_options(
    db: Session, principal: Principal, case: Case, payments: list[ActualPayment], included_ids
) -> list[dict]:
    """Team payments ordered by their evidenced relation to this Case, never by import time.

    Only explicitly typed identifiers make a payment "identifier"-related; a matching
    SOW reference is supporting context. Equal money proves nothing and is not used.
    Listing options reads evidence only: it never creates a draft or an allocation.
    """
    referenced = {payment.id for payment in referenced_payments(db, case)}
    reviewed = (
        set(
            db.scalars(
                select(PaymentSourceReview.payment_id).where(
                    PaymentSourceReview.payment_id.in_([payment.id for payment in payments]),
                    PaymentSourceReview.status == "approved",
                )
            )
        )
        if payments
        else set()
    )
    sow = (case.business_reference or "").strip().casefold()
    options = []
    for original in payments:
        payment = effective_payment(db, original) if original.id in reviewed else original
        business = payment.source_payload.get("business") or {}
        relation = (
            "allocated"
            if str(payment.id) in included_ids
            else "identifier"
            if payment.id in referenced
            else "reference"
            if sow and str(business.get("business_reference") or "").strip().casefold() == sow
            else "none"
        )
        option = {
            "payment_id": str(payment.id),
            "label": f"{payment.source_name} · {payment.external_row_id}",
            "workflow": advertisement(payment.id, case.id),
            "source_name": payment.source_name,
            "row": payment.external_row_id,
            "imported_at": payment.created_at.isoformat(),
            "relation": relation,
            "reliable": False,
            "reasons": [],
            "issues": [],
            "amount": money(payment.amount, payment.currency),
            "amount_basis": payment.amount_basis,
            "payment_date": payment.paid_at.date().isoformat() if payment.paid_at else None,
            "allocated": None,
            "available": None,
            "this_case": None,
            "usable": None,
        }
        if relation != "none":
            fields = identity_fields(db, case, [payment])
            matched = {field["key"]: field for field in fields if field["status"] == "match"}
            option["reasons"] = [
                f"{label} {matched[key]['actual']}"
                for key, label in _MATCH_LABELS.items()
                if key in matched
            ]
            blockers = attribution_blockers(db, case, [payment])
            option["issues"] = [_attribution_issue(field) for field in blockers]
            # Same rule as source_attribution(): a typed identifier matches and nothing conflicts.
            option["reliable"] = not blockers and any(
                field["key"] in {"internal_payment_id", "external_reference"}
                and field["status"] == "match"
                for field in fields
            )
            balance = store.read_snapshot(db, principal, payment.id)
            currency = balance.source.currency
            option.update(
                amount=money(balance.source.amount, currency) or option["amount"],
                usable=balance.source.usable,
                allocated=money(balance.allocated, currency),
                available=money(balance.remaining, currency) if balance.source.usable else None,
                this_case=money(
                    sum(
                        (line.amount for line in balance.lines if line.case_id == case.id),
                        Decimal(0),
                    ),
                    currency,
                ),
            )
            if not balance.source.usable:
                option["issues"].extend(balance.source.issues)
        options.append(option)
    options.sort(
        key=lambda item: (
            _RELATION_RANK[item["relation"]],
            not item["reliable"],
            -datetime.fromisoformat(item["imported_at"]).timestamp(),
        )
    )
    return options


def reconciliation_extensions(db: Session, principal: Principal, case: Case, snapshot) -> dict:
    payments = list(
        db.scalars(
            select(ActualPayment)
            .where(ActualPayment.operations_team_id == require_operations(principal))
            .order_by(ActualPayment.created_at.desc(), ActualPayment.id)
        )
    )
    included_ids = (
        {source.id for source in snapshot.sources if source.allocation == "included"}
        if snapshot
        else set()
    )
    included = [payment for payment in payments if str(payment.id) in included_ids]
    options = payment_options(db, principal, case, payments, included_ids)
    fields = identity_fields(db, case, included)
    actual = snapshot.actual.amount.model_dump() if snapshot and snapshot.actual.amount else None
    expected = (
        snapshot.expected.amount.model_dump()
        if snapshot and snapshot.expected.amount
        else expected_money(db, case)
    )

    def formatted(value):
        return f"{value['amount']} {value['currency']}" if value else None

    detailed = {
        "case_id": case.id,
        "case_version": case.version,
        # Exact saved Above EA amount, so a draft difference can be shown before any comparison.
        "expected_amount": expected,
        "current": bool(snapshot and not snapshot.stale),
        "sections": [
            {"key": "identity", "fields": fields},
            {
                "key": "money",
                "fields": [
                    {
                        "key": "amount",
                        "label": "Expected / allocated actual",
                        "expected": formatted(expected),
                        "actual": formatted(actual),
                        "status": "unknown"
                        if not snapshot or not snapshot.comparison.variance
                        else "match"
                        if Decimal(snapshot.comparison.variance.amount) == 0
                        else "accepted_difference"
                        if snapshot.difference_reviewed
                        else "mismatch",
                        "explanation": snapshot.comparison.explanation
                        if snapshot
                        else "Create an explicit comparison after allocation.",
                    }
                ],
            },
            {
                "key": "timing",
                "fields": [
                    {
                        "key": "coverage",
                        "label": "Source coverage period",
                        "expected": None,
                        "actual": snapshot.coverage.period if snapshot else None,
                        "status": "not_comparable",
                        "explanation": (
                            "Source coverage is separate from payment execution "
                            "and Case work dates."
                        ),
                    }
                ],
            },
            {
                "key": "evidence",
                "fields": [
                    {
                        "key": str(payment.id),
                        "label": payment.external_row_id,
                        "expected": None,
                        "actual": payment.source_reference,
                        "status": "not_comparable",
                        "explanation": "Original retained payment evidence.",
                    }
                    for payment in included
                ],
            },
        ],
        "monetary_result": snapshot.comparison.explanation if snapshot else "Not compared",
        "handling_status": "Difference accepted"
        if snapshot and snapshot.difference_reviewed
        else "Review current evidence",
        "stage": case.stage,
        "references": [{"label": "Internal Payment ID", "value": case.payment_id}],
    }
    return {
        "workflow": options[0]["workflow"] if options else None,
        "workflow_options": options,
        "detail_comparison": detailed,
    }


def compare(
    db: Session, principal: Principal, case_id: int, payment_id: UUID, body: Compare, now: datetime
) -> dict:
    from app.modules.payments.schemas import ReconciliationCreate
    from app.modules.payments.service import create_reconciliation

    try:
        payload = {
            "payment_id": str(payment_id),
            "case_id": case_id,
            **body.model_dump(mode="json"),
        }
        request_hash, previous = store._start(
            db, principal, body.operation_id, "workflow_compare", payload
        )
        if previous is not None:
            commit_with_refresh(db)
            return _result(previous)
        payment = store._payment(db, principal, payment_id)
        if (
            db.scalar(
                select(Case.id).where(
                    Case.id == case_id, Case.operations_team_id == require_operations(principal)
                )
            )
            is None
        ):
            raise ApiError(404, "NOT_FOUND", "The Case was not found.")
        calculation = db.scalar(
            select(CalculationResult)
            .where(CalculationResult.case_id == case_id)
            .order_by(CalculationResult.calculation_version.desc())
            .limit(1)
        )
        if calculation is None:
            raise ApiError(
                409, "CALCULATION_REQUIRED", "Save a current Case calculation before comparing."
            )
        source = latest_source(db, payment)
        if source is None:
            raise ApiError(404, "NOT_FOUND", "The payment source was not found.")
        run = create_reconciliation(
            db,
            principal,
            case_id,
            ReconciliationCreate(
                expected_case_version=body.expected_case_version,
                calculation_result_id=calculation.id,
                expected_currency="AUD",
                source_import_id=source.id,
                reason=body.reason.strip()
                or "Refresh comparison against current retained evidence.",
            ),
            idempotency_key=_child(body.operation_id, "comparison"),
            now=now,
            commit=False,
        )
        result = store._finish(
            db,
            principal,
            request_hash,
            OperationResult(
                operation_id=body.operation_id,
                kind="workflow_compare",
                resource_id=run.id,
                version=run.run_version,
            ),
            now,
        )
        commit_with_refresh(db)
        return _result(result)
    except Exception:
        db.rollback()
        raise
