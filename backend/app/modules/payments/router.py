"""Actual-payment ingestion API. Reconciliation stays a separate workflow."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.modules.cases.router import get_now
from app.modules.payments import allocation as allocation_service
from app.modules.payments import service, source_review, workflow
from app.modules.payments.projections import payment_sources
from app.modules.payments.schemas import (
    ActualPaymentImportIn,
    ActualPaymentImportOut,
    AllocationDraftOut,
    AllocationDraftSaveIn,
    AllocationOperationOut,
    AllocationProposalApplyIn,
    AllocationProposalOut,
    AllocationProposalSubmitIn,
    AllocationReviewOutcomeIn,
    AllocationSnapshotOut,
    InvestigationCreate,
    InvestigationRecordOut,
    InvestigationReview,
    ReconciliationCreate,
    ReconciliationReadOut,
    ReconciliationRunOut,
)
from app.security.principal import Principal

router = APIRouter(prefix="/api/actual-payment-imports", tags=["Actual payments"])
reconciliation_router = APIRouter(prefix="/api/cases", tags=["Reconciliation"])
allocation_router = APIRouter(tags=["Payment allocations"])


@allocation_router.get("/api/actual-payments/{payment_id}/source-review")
def read_source_review(
    payment_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return source_review.workspace(db, principal, payment_id)


@allocation_router.post("/api/actual-payments/{payment_id}/source-review/proposals")
def propose_source_review(
    payment_id: UUID,
    data: source_review.Submit,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return source_review.perform(db, principal, payment_id, data, now)


@allocation_router.post("/api/actual-payments/{payment_id}/source-review/decisions")
def decide_source_review(
    payment_id: UUID,
    data: source_review.Review,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return source_review.perform(db, principal, payment_id, data, now)


@allocation_router.get("/api/payment-sources")
def list_payment_sources(
    view: str = Query(default="actionable", pattern="^(actionable|all)$"),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return payment_sources(db, principal, view=view, limit=limit, offset=offset, now=now)


@allocation_router.get("/api/payment-workflow-operations")
def recover_payment_workflow(
    operation_id: str = Query(min_length=1, max_length=100),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return workflow.recover(db, principal, operation_id)


@allocation_router.get("/api/actual-payments/{payment_id}/workflow/workspace")
def allocation_workspace(
    payment_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return workflow.workspace(db, principal, payment_id)


@allocation_router.put("/api/actual-payments/{payment_id}/workflow/draft")
def workflow_save_draft(
    payment_id: UUID,
    payload: workflow.SaveDraft,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return workflow.save_draft(db, principal, payment_id, payload, now)


@allocation_router.post("/api/actual-payments/{payment_id}/workflow/preview")
def workflow_preview(
    payment_id: UUID,
    payload: workflow.Preview,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return workflow.preview(db, principal, payment_id, payload)


@allocation_router.post("/api/actual-payments/{payment_id}/workflow/confirm")
def workflow_confirm(
    payment_id: UUID,
    payload: workflow.Confirm,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return workflow.confirm(db, principal, payment_id, payload, now)


@allocation_router.post("/api/actual-payments/{payment_id}/workflow/review")
def workflow_review(
    payment_id: UUID,
    payload: workflow.Review,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return workflow.review(db, principal, payment_id, payload, now)


@allocation_router.post("/api/cases/{case_id}/actual-payments/{payment_id}/comparison")
def workflow_compare(
    case_id: int,
    payment_id: UUID,
    payload: workflow.Compare,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return workflow.compare(db, principal, case_id, payment_id, payload, now)


@router.post("", response_model=ActualPaymentImportOut, status_code=201)
def create_import(
    payload: ActualPaymentImportIn,
    idempotency_key: str = Header(alias="Idempotency-Key"),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ActualPaymentImportOut:
    """Store a source delivery; null amounts and incomplete coverage remain unknown."""
    return service.import_actual_payments(
        db, principal, payload, idempotency_key=idempotency_key, now=now
    )


@router.get("/{import_id}", response_model=ActualPaymentImportOut)
def read_import(
    import_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> ActualPaymentImportOut:
    return service.get_import(db, principal, import_id)


@reconciliation_router.post(
    "/{case_id}/reconciliation/runs", response_model=ReconciliationRunOut, status_code=201
)
def create_case_reconciliation(
    case_id: int,
    payload: ReconciliationCreate,
    idempotency_key: str = Header(alias="Idempotency-Key"),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ReconciliationRunOut:
    """Persist an explicit comparison; incomplete evidence never yields a variance."""
    return service.create_reconciliation(
        db,
        principal,
        case_id,
        payload,
        idempotency_key=idempotency_key,
        now=now,
    )


@reconciliation_router.get("/{case_id}/reconciliations", response_model=list[ReconciliationRunOut])
def list_case_reconciliations(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[ReconciliationRunOut]:
    return service.list_reconciliations(db, principal, case_id)


@reconciliation_router.get("/{case_id}/reconciliation", response_model=ReconciliationReadOut)
def read_case_reconciliation(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ReconciliationReadOut:
    return service.get_reconciliation(db, principal, case_id, now=now)


@reconciliation_router.post(
    "/{case_id}/reconciliation/investigations",
    response_model=InvestigationRecordOut,
    status_code=201,
)
def create_case_reconciliation_investigation(
    case_id: int,
    payload: InvestigationCreate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> InvestigationRecordOut:
    return service.record_investigation(db, principal, case_id, payload, now=now)


@reconciliation_router.post(
    "/{case_id}/reconciliation/investigations/{entry_id}/review",
    response_model=InvestigationRecordOut,
)
def review_case_reconciliation_investigation(
    case_id: int,
    entry_id: UUID,
    payload: InvestigationReview,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> InvestigationRecordOut:
    return service.review_investigation(db, principal, case_id, entry_id, payload, now=now)


@allocation_router.get(
    "/api/actual-payments/{payment_id}/allocation", response_model=AllocationSnapshotOut
)
def read_payment_allocation(
    payment_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> AllocationSnapshotOut:
    """Read the effective, ledger-backed allocation and exact remaining balance."""
    return allocation_service.read_payment_allocation(db, principal, payment_id)


@allocation_router.put(
    "/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
    response_model=AllocationOperationOut,
)
def save_payment_allocation_draft(
    payment_id: UUID,
    draft_id: UUID,
    payload: AllocationDraftSaveIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> AllocationOperationOut:
    return allocation_service.save_allocation_draft(
        db,
        principal,
        payment_id,
        draft_id,
        expected_version=payload.expected_version,
        operation_id=payload.operation_id,
        fields=payload.fields,
        now=now,
        based_on_proposal_id=payload.based_on_proposal_id,
    )


@allocation_router.get("/api/allocation-drafts/{draft_id}", response_model=AllocationDraftOut)
def read_payment_allocation_draft(
    draft_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> AllocationDraftOut:
    return allocation_service.read_allocation_draft(db, principal, draft_id)


@allocation_router.post(
    "/api/allocation-drafts/{draft_id}/proposals",
    response_model=AllocationOperationOut,
    status_code=201,
)
def submit_payment_allocation_proposal(
    draft_id: UUID,
    payload: AllocationProposalSubmitIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> AllocationOperationOut:
    return allocation_service.submit_allocation_proposal(
        db,
        principal,
        draft_id,
        expected_draft_version=payload.expected_draft_version,
        operation_id=payload.operation_id,
        now=now,
    )


@allocation_router.get(
    "/api/allocation-proposals/{proposal_id}", response_model=AllocationProposalOut
)
def read_payment_allocation_proposal(
    proposal_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> AllocationProposalOut:
    return allocation_service.read_allocation_proposal(db, principal, proposal_id)


@allocation_router.get(
    "/api/allocation-operations/{operation_id}", response_model=AllocationOperationOut
)
def read_payment_allocation_operation(
    operation_id: str,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> AllocationOperationOut:
    """Recover the caller's result after an ambiguous network outcome."""
    return allocation_service.read_allocation_operation(db, principal, operation_id)


@allocation_router.post(
    "/api/allocation-proposals/{proposal_id}/apply",
    response_model=AllocationOperationOut,
)
def apply_payment_allocation_proposal(
    proposal_id: UUID,
    payload: AllocationProposalApplyIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> AllocationOperationOut:
    return allocation_service.apply_allocation_proposal(
        db,
        principal,
        proposal_id,
        expected_event_version=payload.expected_event_version,
        operation_id=payload.operation_id,
        now=now,
    )


@allocation_router.post(
    "/api/allocation-proposals/{proposal_id}/review-outcomes",
    response_model=AllocationOperationOut,
)
def record_payment_allocation_review_outcome(
    proposal_id: UUID,
    payload: AllocationReviewOutcomeIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> AllocationOperationOut:
    return allocation_service.record_allocation_review_outcome(
        db,
        principal,
        proposal_id,
        expected_event_version=payload.expected_event_version,
        outcome=payload.outcome,
        reason=payload.reason,
        operation_id=payload.operation_id,
        now=now,
    )
