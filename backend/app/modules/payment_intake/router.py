"""Actual-payment evidence previews: /api/payment-intake (Phase 3 package 03)."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.modules.cases.router import get_now
from app.modules.payment_intake import service
from app.modules.payment_intake.schemas import (
    EmailPreviewIn,
    FileInspectionOut,
    FilePreviewIn,
    FileUploadIn,
    PaymentConfirmIn,
    PaymentPreviewOut,
)
from app.security.principal import Principal

router = APIRouter(prefix="/api/payment-intake", tags=["Payment evidence intake"])


@router.get("/template.csv")
def download_template() -> Response:
    """The empty CSV template with the header row."""
    return Response(
        service.template_csv(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="payment-evidence-template.csv"'},
    )


@router.post("/inspect", response_model=FileInspectionOut)
def inspect_file(
    data: FileUploadIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> FileInspectionOut:
    """Read file suggestions without recording previews, payments or allocations."""
    from app.modules.payment_intake.inspection import inspect_file as inspect

    return inspect(db, principal, data)


@router.post("/previews", response_model=PaymentPreviewOut, status_code=201)
def preview_file(
    data: FilePreviewIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> PaymentPreviewOut:
    """Interpret a CSV/XLSX of payment evidence. Creates no payment."""
    return service.preview_file(db, principal, data, now=now)


@router.post("/email/{message_id}/previews", response_model=PaymentPreviewOut, status_code=201)
def preview_email(
    message_id: UUID,
    data: EmailPreviewIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> PaymentPreviewOut:
    """Preview reviewed actual-payment candidates from a retained email."""
    return service.preview_email(db, principal, message_id, data, now=now)


@router.get("/{batch_id}", response_model=PaymentPreviewOut)
def read_preview(
    batch_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> PaymentPreviewOut:
    return service.read_preview(db, principal, batch_id, now=now)


@router.post("/{batch_id}/confirm", response_model=PaymentPreviewOut)
def confirm(
    batch_id: UUID,
    data: PaymentConfirmIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> PaymentPreviewOut:
    """Record the selected rows as payment evidence, in one transaction."""
    return service.confirm(db, principal, batch_id, data, now=now)
