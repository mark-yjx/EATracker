"""Evidenced financial lifecycle. Callers own transactions for group impact hooks.

Only effective allocation evidence supports a final-payment confirmation. Reconciliation
completion protects that evidence; corrections retain the immutable earlier conclusions.
All writers acquire source/payment locks before Case rows, never while a person edits.
"""

from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.locking import begin_write, lock_keys, lock_payments
from app.modules.allocations.models import (
    AllocationDraftRevision,
    AllocationLedgerEntry,
    AllocationProposal,
    AllocationProposalEvent,
    AllocationProposalLine,
)
from app.modules.allocations.sources import digest
from app.modules.cases import queries, service
from app.modules.cases.models import Case, CaseFinancialEvent
from app.modules.payments.models import ActualPayment
from app.modules.payments.service import get_reconciliation
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

router = APIRouter(prefix="/api", tags=["Financial lifecycle"])


class FinancialActionIn(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    operation_id: str = Field(min_length=8, max_length=100)
    expected_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=1000)


class RoutineFinancialActionIn(FinancialActionIn):
    reason: str = Field(default="", max_length=1000)


class PaymentCompletionIn(RoutineFinancialActionIn):
    evidence_ids: list[UUID] = Field(min_length=1, max_length=500)
    action_code: Literal["record_final_payment"] = "record_final_payment"


class ReconciliationCompletionIn(RoutineFinancialActionIn):
    action_code: Literal["complete_reconciliation"] = "complete_reconciliation"


class ReopenIn(FinancialActionIn):
    payment_invalidated: bool = False


def _now(request: Request) -> datetime:
    return request.app.state.clock()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def _case(
    db: Session, principal: Principal, case_id: int, *, lock: bool = False, archived: bool = False
) -> Case:
    result = queries.get_case(
        db, require_operations(principal), case_id, lock=lock, include_deprecated=archived
    )
    if result is None:
        raise ApiError(404, "NOT_FOUND", "The Case was not found.")
    return result


def _payments(db: Session, principal: Principal, case_ids: set[int]) -> list[ActualPayment]:
    # Include historical dependencies, so removing an allocation also invalidates a conclusion.
    return list(
        db.scalars(
            select(ActualPayment)
            .where(
                ActualPayment.operations_team_id == require_operations(principal),
                ActualPayment.id.in_(
                    select(AllocationLedgerEntry.payment_id)
                    .join(
                        AllocationProposalLine,
                        AllocationProposalLine.proposal_id == AllocationLedgerEntry.proposal_id,
                    )
                    .where(AllocationProposalLine.case_id.in_(case_ids))
                ),
            )
            .order_by(ActualPayment.id)
        )
    )


def _lock_case_evidence(
    db: Session, principal: Principal, case_id: int, *, archived: bool = False
) -> Case:
    begin_write(db)
    payments = _payments(db, principal, {case_id})
    lock_payments(db, require_operations(principal), [(p.id, p.source_name) for p in payments])
    case = _case(db, principal, case_id, lock=True, archived=archived)
    if {p.id for p in _payments(db, principal, {case_id})} != {p.id for p in payments}:
        raise ApiError(
            409, "CASE_EVIDENCE_CHANGED", "Payment dependencies changed. Refresh and retry."
        )
    return case


def _latest(db: Session, case_id: int, kinds: tuple[str, ...]) -> CaseFinancialEvent | None:
    return db.scalar(
        select(CaseFinancialEvent)
        .where(CaseFinancialEvent.case_id == case_id, CaseFinancialEvent.kind.in_(kinds))
        .order_by(CaseFinancialEvent.case_version.desc())
        .limit(1)
    )


def _allocation_evidence(db: Session, principal: Principal, case: Case) -> list[dict]:
    found = []
    for payment in _payments(db, principal, {case.id}):
        from app.modules.payments.source_views import effective_payment

        payment = effective_payment(db, payment)
        snapshot = store.read_snapshot(db, principal, payment.id)
        line = next((line for line in snapshot.lines if line.case_id == case.id), None)
        head = db.scalar(
            select(AllocationLedgerEntry).where(
                AllocationLedgerEntry.payment_id == payment.id,
                AllocationLedgerEntry.version == snapshot.version,
            )
        )
        if (
            line is None
            or not snapshot.source.usable
            or head is None
            or head.source_token != snapshot.source.semantic_token
        ):
            continue
        business = payment.source_payload.get("business") or {}
        paid_day = payment.source_payload.get("payment_date") or business.get("payment_date")
        # A timestamp from an actual-payment source is evidence; a Case confirmation time is not.
        if paid_day is None and payment.paid_at is not None:
            from app.core.deadlines import SYDNEY

            paid_day = _aware(payment.paid_at).astimezone(SYDNEY).date().isoformat()
        try:
            parsed_day = date.fromisoformat(paid_day) if isinstance(paid_day, str) else None
        except ValueError:
            parsed_day = None
        if parsed_day is None:
            continue
        found.append(
            {
                "id": str(payment.id),
                "label": (
                    f"{payment.source_name} / {payment.external_row_id}: "
                    f"{line.amount} {snapshot.source.currency} on {parsed_day.isoformat()}"
                ),
                "source_token": snapshot.source.semantic_token,
                "allocation_version": snapshot.version,
                "amount": str(line.amount),
                "payment_date": parsed_day.isoformat(),
                "final": business.get("completion") == "final",
            }
        )
    return found


def _payment_valid(db: Session, principal: Principal, case: Case) -> bool:
    event = _latest(db, case.id, ("payment_confirmed", "payment_invalidated"))
    if event is None or event.kind != "payment_confirmed":
        return False
    current = {row["id"]: row for row in _allocation_evidence(db, principal, case)}
    recorded = event.snapshot.get("payments", [])
    return bool(
        recorded
        and any(row.get("final") for row in recorded)
        and all(
            row["id"] in current
            and all(
                current[row["id"]].get(key) == row.get(key)
                for key in ("source_token", "amount", "payment_date", "final")
            )
            for row in recorded
        )
    )


def _unresolved_proposals(db: Session, case: Case) -> bool:
    # A new comparison does not adjudicate an unresolved concern. Only an applied
    # or independently preserved descendant of that exact proposal can resolve it.
    proposals = list(
        db.scalars(
            select(AllocationProposal).where(
                AllocationProposal.operations_team_id == case.operations_team_id
            )
        )
    )
    by_id = {proposal.id: proposal for proposal in proposals}
    events = {}
    parents = {}
    for proposal in proposals:
        event = db.scalar(
            select(AllocationProposalEvent)
            .where(AllocationProposalEvent.proposal_id == proposal.id)
            .order_by(AllocationProposalEvent.version.desc())
            .limit(1)
        )
        if event is not None:
            events[proposal.id] = event.status
        draft = db.get(AllocationDraftRevision, proposal.draft_revision_id)
        parents[proposal.id] = draft.based_on_proposal_id if draft is not None else None
    resolved = set()
    for proposal in proposals:
        if case.id not in proposal.changed_case_ids or events.get(proposal.id) not in {
            "applied",
            "rejected_original_preserved",
        }:
            continue
        parent = parents.get(proposal.id)
        seen = set()
        while parent is not None and parent in by_id and parent not in seen:
            seen.add(parent)
            if case.id in by_id[parent].changed_case_ids:
                resolved.add(parent)
            parent = parents.get(parent)
    return any(
        case.id in proposal.changed_case_ids
        and proposal.id not in resolved
        and events.get(proposal.id)
        in {
            "ready",
            "pending_review",
            "returned",
            "needs_update",
            "rejected_issue_remains",
            "withdrawn",
        }
        for proposal in proposals
    )


def _completion_basis(db: Session, principal: Principal, case: Case) -> tuple[bool, str, dict]:
    result = get_reconciliation(db, principal, case.id, commit=False)
    snapshot = result.snapshot
    payments = _allocation_evidence(db, principal, case)
    if snapshot is None:
        return False, "Create a current reconciliation comparison first.", {}
    basis = {
        "run_id": str(snapshot.run_id),
        "run_version": snapshot.run_version,
        "payments": [
            {key: item[key] for key in ("id", "source_token", "amount", "allocation_version")}
            for item in payments
        ],
        "calculation": {
            key: str(getattr(case, key))
            for key in (
                "approved_hours",
                "agreed_rate",
                "work_start_date",
                "work_end_date",
                "chartfield",
                "ps_code",
                "business_reference",
            )
        },
        "difference_reviewed": snapshot.difference_reviewed,
    }
    if not snapshot.financial_completion_eligible:
        return (
            False,
            "Resolve current comparison blockers: "
            + ", ".join(snapshot.financial_completion_blockers),
            basis,
        )
    if not _payment_valid(db, principal, case):
        return False, "Confirm final payment against current usable allocation evidence.", basis
    if case.open_blockers:
        return False, "Resolve the Case's outstanding blockers first.", basis
    if _unresolved_proposals(db, case):
        return False, "Resolve the pending correction or review before completion.", basis
    return (
        True,
        "Current payment, allocation, comparison and review evidence permit explicit completion.",
        basis,
    )


def financial_actions(db: Session, principal: Principal, case_id: int) -> dict:
    case = _case(db, principal, case_id)
    evidence = _allocation_evidence(db, principal, case)
    eligible, explanation, _ = _completion_basis(db, principal, case)
    return {
        "case_id": case.id,
        "case_version": case.version,
        "record_paid": {
            "allowed": case.stage in {"Payroll Processing", "Paid"}
            and any(row["final"] for row in evidence),
            "explanation": (
                "Select current allocated payment evidence containing an explicit final "
                "payment; instalments alone cannot complete payment."
            ),
            "evidence": [
                {
                    "id": row["id"],
                    "label": row["label"] + (" (final)" if row["final"] else " (instalment)"),
                }
                for row in evidence
            ],
        },
        "complete": {
            "allowed": case.stage == "Paid" and eligible,
            "explanation": explanation,
            "evidence": [],
        },
        "reopen": {
            "allowed": case.stage in {"Paid", "Reconciled"},
            "explanation": (
                "Recheck reconciliation while retaining payment history. "
                "Only a Supervisor may invalidate payment completion."
            ),
            "evidence": [],
            "can_invalidate_payment": "case_supervisor" in principal.capabilities,
        },
    }


def load_financial_operation(db: Session, principal: Principal, operation_id: str) -> dict | None:
    team_id = require_operations(principal)
    begin_write(db)
    lock_keys(db, [f"case-financial-operation:{team_id}:{operation_id}"])
    event = db.scalar(
        select(CaseFinancialEvent).where(
            CaseFinancialEvent.operations_team_id == require_operations(principal),
            CaseFinancialEvent.operation_id == operation_id,
            CaseFinancialEvent.actor_user_id == principal.user_id,
        )
    )
    return event.result if event is not None else None


def _receipt(
    db: Session,
    principal: Principal,
    case: Case,
    operation_id: str,
    request_hash: str,
    kind: str,
    reason: str,
    snapshot: dict,
    now: datetime,
) -> dict:
    result = {
        "id": operation_id,
        "state": "succeeded",
        "message": f"{kind.replace('_', ' ').capitalize()} recorded for Case {case.payment_id}.",
    }
    db.add(
        CaseFinancialEvent(
            case_id=case.id,
            operations_team_id=case.operations_team_id,
            operation_id=operation_id,
            request_sha256=request_hash,
            kind=kind,
            actor_user_id=principal.user_id,
            created_at=now,
            case_version=case.version,
            reason=reason,
            snapshot=snapshot,
            result=result,
        )
    )
    db.flush()
    return result


def perform(
    db: Session,
    principal: Principal,
    case_id: int,
    kind: str,
    data: FinancialActionIn,
    now: datetime,
) -> dict:
    team_id = require_operations(principal)
    request_hash = digest(
        {
            "case_id": case_id,
            "kind": kind,
            "actor": str(principal.user_id),
            **data.model_dump(mode="json", exclude={"action_code"}),
        }
    )
    try:
        begin_write(db)
        lock_keys(db, [f"case-financial-operation:{team_id}:{data.operation_id}"])
        prior = db.scalar(
            select(CaseFinancialEvent).where(
                CaseFinancialEvent.operations_team_id == team_id,
                CaseFinancialEvent.operation_id == data.operation_id,
            )
        )
        if prior is not None:
            if prior.request_sha256 != request_hash:
                raise ApiError(
                    409,
                    "IDEMPOTENCY_KEY_REUSED",
                    "This operation identity was used for different content.",
                )
            db.commit()
            return prior.result
        case = _lock_case_evidence(db, principal, case_id)
        if case.version != data.expected_version:
            raise ApiError(409, "CASE_VERSION_CONFLICT", "Refresh the Case before confirming.")
        before = {
            "stage": case.stage,
            "actual_paid_on": case.actual_paid_on,
            "financial_recheck_reason": case.financial_recheck_reason,
        }
        snapshot: dict = {}
        if kind == "payment_confirmed":
            if case.stage not in {"Payroll Processing", "Paid"} or not isinstance(
                data, PaymentCompletionIn
            ):
                raise ApiError(
                    409,
                    "PAYMENT_STAGE_INVALID",
                    "Final payment can be recorded from Payroll Processing or revalidated in Paid.",
                )
            evidence = {row["id"]: row for row in _allocation_evidence(db, principal, case)}
            selected = {str(value) for value in data.evidence_ids}
            if not selected <= set(evidence) or not any(evidence[key]["final"] for key in selected):
                raise ApiError(
                    409,
                    "FINAL_PAYMENT_EVIDENCE_REQUIRED",
                    "Select current usable allocated evidence containing a final payment.",
                )
            snapshot = {"payments": [evidence[key] for key in sorted(selected)]}
            case.actual_paid_on = max(
                date.fromisoformat(evidence[key]["payment_date"]) for key in selected
            )
            case.paid_at = now
            case.stage = "Paid"
        elif kind == "reconciliation_completed":
            allowed, explanation, snapshot = _completion_basis(db, principal, case)
            if case.stage != "Paid" or not allowed:
                raise ApiError(409, "RECONCILIATION_NOT_COMPLETE", explanation)
            for payment in snapshot["payments"]:
                store.protect_ledger_in_transaction(
                    db,
                    principal,
                    payment_id=UUID(payment["id"]),
                    expected_version=payment["allocation_version"],
                    case_ids={case.id},
                    conclusion_reference=f"case-completion:{data.operation_id}",
                    now=now,
                )
            case.stage = "Reconciled"
            case.financial_recheck_reason = None
        elif kind == "reconciliation_reopened" and isinstance(data, ReopenIn):
            if case.stage not in {"Paid", "Reconciled"}:
                raise ApiError(
                    409,
                    "REOPEN_STAGE_INVALID",
                    "This Case has no completed financial stage to reopen.",
                )
            if data.payment_invalidated:
                require_capability(principal, "case_supervisor")
                kind = "payment_invalidated"
                case.stage = "Payroll Processing"
                case.actual_paid_on = None
                case.paid_at = None
            else:
                case.stage = "Paid"
            case.financial_recheck_reason = data.reason
        else:
            raise ApiError(422, "FINANCIAL_ACTION_INVALID", "Unknown financial lifecycle action.")
        reason = data.reason or {
            "payment_confirmed": "Final payment recorded with selected retained evidence.",
            "reconciliation_completed": (
                "Reconciliation completed against current retained evidence."
            ),
        }.get(kind, "")
        service._save(
            db,
            principal,
            case,
            f"case.{kind}",
            now,
            before=before,
            after={
                "stage": case.stage,
                "actual_paid_on": case.actual_paid_on,
                "financial_recheck_reason": case.financial_recheck_reason,
            },
            reason=reason,
        )
        result = _receipt(
            db,
            principal,
            case,
            data.operation_id,
            request_hash,
            kind,
            reason,
            {**snapshot, "policy_versions": _policy_versions(db, now)},
            now,
        )
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def _policy_versions(db: Session, now: datetime) -> dict:
    from app.modules.review_policy.governance import effective_versions

    return effective_versions(db, now)


def _basis_digest(basis: dict) -> str:
    # An unrelated Case can change the shared ledger version without changing this
    # Case's effective amount, attribution or source. Compare the actual dependency.
    return digest(
        {
            # Policy attribution is a historical receipt, not changed financial evidence.
            # New effective policies must not silently reopen completed decisions.
            **{key: value for key, value in basis.items() if key != "policy_versions"},
            "payments": [
                {key: value for key, value in payment.items() if key != "allocation_version"}
                for payment in basis.get("payments", [])
            ],
        }
    )


def payment_impact(
    db: Session,
    principal: Principal,
    case_ids: set[int] | list[int] | tuple[int, ...],
    now: datetime,
    reason: str,
    preserve_original: bool = False,
) -> None:
    """Recheck the entire affected group atomically; never change ledger balances.

    Invoke after acquiring all participating source/payment locks. Does not commit.
    Reject/preserve may restore only an actually completed, still-valid conclusion.
    """
    from app.modules.payments.assessment_refresh import queue_refresh

    queue_refresh(db, principal, case_ids, now)
    for case_id in sorted(set(case_ids)):
        case = _case(db, principal, case_id, lock=True, archived=True)
        original = _latest(db, case.id, ("reconciliation_completed",))
        if case.stage not in {"Paid", "Reconciled"}:
            continue
        before = {"stage": case.stage, "financial_recheck_reason": case.financial_recheck_reason}
        restored = False
        if preserve_original and case.deprecated_at is None and original is not None:
            allowed, _, basis = _completion_basis(db, principal, case)
            invalidated = _latest(db, case.id, ("payment_invalidated",))
            restored = (
                allowed
                and (invalidated is None or invalidated.case_version < original.case_version)
                and _basis_digest(original.snapshot) == _basis_digest(basis)
            )
        if restored:
            case.stage = "Reconciled"
            case.financial_recheck_reason = None
        else:
            case.stage = "Paid"
            case.financial_recheck_reason = reason[:1000]
        if before == {
            "stage": case.stage,
            "financial_recheck_reason": case.financial_recheck_reason,
        }:
            continue
        service._save(
            db,
            principal,
            case,
            "case.reconciliation_restored" if restored else "case.reconciliation_recheck",
            now,
            before=before,
            after={"stage": case.stage, "financial_recheck_reason": case.financial_recheck_reason},
            reason=reason[:1000],
        )
        _receipt(
            db,
            principal,
            case,
            str(uuid4()),
            digest({"case_id": case.id, "version": case.version}),
            "reconciliation_restored" if restored else "reconciliation_recheck",
            reason[:1000],
            {"original_completion": str(original.id) if original is not None else None},
            now,
        )


def payment_dependents(
    db: Session, principal: Principal, payment_ids: set[UUID] | list[UUID]
) -> set[int]:
    case_ids = set()
    target_ids = {str(payment_id) for payment_id in payment_ids}
    for payment_id in payment_ids:
        case_ids.update(
            line.case_id for line in store.read_snapshot(db, principal, payment_id).lines
        )
    for case in db.scalars(
        select(Case).where(
            Case.operations_team_id == require_operations(principal),
            Case.stage.in_({"Paid", "Reconciled"}),
        )
    ):
        # Only the latest current conclusion counts. Older historical allocations
        # and receipts must not reopen a Case already completed using another source.
        kinds = (
            ("reconciliation_completed", "payment_invalidated")
            if case.stage == "Reconciled"
            else ("payment_confirmed", "payment_invalidated")
        )
        event = _latest(db, case.id, kinds)
        if (
            event is not None
            and event.kind != "payment_invalidated"
            and any(row.get("id") in target_ids for row in event.snapshot.get("payments", []))
        ):
            case_ids.add(case.id)

    return case_ids


def recheck_payments(
    db: Session,
    principal: Principal,
    payment_ids: set[UUID] | list[UUID],
    now: datetime,
    reason: str,
) -> None:
    store.invalidate_stale_proposals(db, principal, payment_ids, now)
    payment_impact(db, principal, payment_dependents(db, principal, payment_ids), now, reason)


@router.get("/cases/{case_id}/financial-actions")
def read_actions(
    case_id: int,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_operations_principal),
) -> dict:
    result = financial_actions(db, principal, case_id)
    db.commit()
    return result


@router.post("/cases/{case_id}/payment-completion")
def record_payment(
    case_id: int,
    data: PaymentCompletionIn,
    now: datetime = Depends(_now),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_operations_principal),
) -> dict:
    return perform(db, principal, case_id, "payment_confirmed", data, now)


@router.post("/cases/{case_id}/reconciliation-completion")
def complete(
    case_id: int,
    data: ReconciliationCompletionIn,
    now: datetime = Depends(_now),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_operations_principal),
) -> dict:
    return perform(db, principal, case_id, "reconciliation_completed", data, now)


@router.post("/cases/{case_id}/reconciliation-reopen")
def reopen(
    case_id: int,
    data: ReopenIn,
    now: datetime = Depends(_now),
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_operations_principal),
) -> dict:
    return perform(db, principal, case_id, "reconciliation_reopened", data, now)


@router.get("/case-financial-operations/{operation_id}")
def recover(
    operation_id: str,
    db: Session = Depends(get_db),
    principal: Principal = Depends(get_operations_principal),
) -> dict:
    result = load_financial_operation(db, principal, operation_id)
    if result is None:
        raise ApiError(404, "NOT_FOUND", "The financial operation was not found.")
    db.commit()
    return result
