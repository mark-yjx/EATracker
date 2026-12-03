import re
import secrets
import smtplib
from datetime import datetime
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import get_db, get_operations_principal, get_settings
from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.audit import service as audit
from app.modules.audit.schemas import AuditEventOut
from app.modules.cases.router import get_now
from app.modules.email_intake import mock, service
from app.modules.email_intake.parsing import MAX_MESSAGE_BYTES
from app.modules.email_intake.schemas import (
    CandidatePreviewIn,
    CandidatePreviewOut,
    ExtractionOut,
    MessageOut,
    MessageSummary,
    MockDeliveryIn,
    PreviewIn,
    ReceiptOut,
)
from app.modules.email_intake.smtp_samples import SampleKind, send_sample
from app.modules.imports.schemas import ImportBatchOut
from app.security.principal import Principal

router = APIRouter(prefix="/api/email-intake", tags=["Forwarded email intake"])


def receiver_principal(
    request: Request, settings: Settings = Depends(get_settings), db: Session = Depends(get_db)
) -> Principal:
    if not settings.email_intake_enabled or settings.email_intake_token is None:
        raise ApiError(503, "EMAIL_INTAKE_DISABLED", "Dedicated email receiving is not configured.")
    expected = "Bearer " + settings.email_intake_token.get_secret_value()
    if request.headers.get("origin") is not None or not secrets.compare_digest(
        request.headers.get("authorization", "").encode(), expected.encode()
    ):
        raise ApiError(
            401, "RECEIVER_UNAUTHORIZED", "A dedicated receiving credential is required."
        )
    if (
        request.headers.get("x-envelope-to", "").strip().casefold()
        != settings.email_intake_recipient
    ):
        raise ApiError(
            422, "RECIPIENT_MISMATCH", "Use the configured dedicated envelope recipient."
        )
    if settings.email_intake_user_id is None:
        raise ApiError(503, "RECEIVER_UNAVAILABLE", "Receiving identity is unavailable.")
    account = AccountReader(db).read_access(settings.email_intake_user_id, lock=True)
    if (
        account is None
        or not account.active
        or "operations" not in account.capabilities
        or account.operations_team_id != settings.email_intake_team_id
    ):
        raise ApiError(503, "RECEIVER_UNAVAILABLE", "Receiving identity is unavailable.")
    return Principal(account.user_id, account.operations_team_id, account.capabilities)


@router.post("/receive", response_model=ReceiptOut, status_code=202)
async def receive(
    request: Request,
    principal: Principal = Depends(receiver_principal),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
):
    key = request.headers.get("x-delivery-id", "")
    if re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", key) is None:
        raise ApiError(
            422, "DELIVERY_ID_REQUIRED", "Supply a stable ASCII delivery ID (1-128 chars)."
        )
    if request.headers.get("content-type", "").split(";", 1)[0].lower() != "message/rfc822":
        raise ApiError(415, "EMAIL_TYPE_REQUIRED", "Send the original message as message/rfc822.")
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_MESSAGE_BYTES:
            raise ApiError(413, "EMAIL_TOO_LARGE", "Messages must be at most 15 MiB.")
        raw.extend(chunk)
    if not raw:
        raise ApiError(422, "EMAIL_EMPTY", "The original email is empty.")
    return await run_in_threadpool(
        service.receive, db, principal, bytes(raw), settings.email_intake_recipient or "", key, now
    )


@router.get("", response_model=list[MessageSummary])
def list_messages(
    limit: int = Query(default=25, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return service.list_messages(db, principal, limit, offset)


@router.get("/configuration")
def configuration(
    principal: Principal = Depends(get_operations_principal),
    settings: Settings = Depends(get_settings),
):
    same_team = principal.operations_team_id == settings.email_intake_team_id
    return {
        "mock_enabled": settings.email_intake_mock_enabled,
        "receiver_configured": settings.email_intake_enabled and same_team,
        "recipient": settings.email_intake_recipient if same_team else None,
        "smtp_mailbox_enabled": bool(settings.smtp_mailbox_config_file) and same_team,
    }


def require_smtp_mailbox(principal: Principal, settings: Settings) -> None:
    if (
        not settings.smtp_mailbox_config_file
        or principal.operations_team_id != settings.email_intake_team_id
    ):
        raise ApiError(
            403, "SMTP_MAILBOX_UNAVAILABLE", "The SMTP test mailbox is not available to this team."
        )


@router.get("/smtp-mailbox-access", status_code=204)
def smtp_mailbox_access(
    principal: Principal = Depends(get_operations_principal),
    settings: Settings = Depends(get_settings),
):
    require_smtp_mailbox(principal, settings)
    return Response(status_code=204)


class SmtpSampleIn(BaseModel):
    kind: SampleKind = "csv"


@router.post("/smtp-samples", status_code=202)
def smtp_sample(
    data: SmtpSampleIn,
    principal: Principal = Depends(get_operations_principal),
    settings: Settings = Depends(get_settings),
):
    require_smtp_mailbox(principal, settings)
    try:
        count = send_sample(data.kind, settings.email_intake_recipient or "")
    except (OSError, smtplib.SMTPException):
        raise ApiError(
            503,
            "SMTP_DELIVERY_UNCERTAIN",
            "SMTP delivery could not be confirmed. Check the mailbox before sending again.",
        ) from None
    return {"sent": count, "kind": data.kind, "recipient": settings.email_intake_recipient}


@router.post("/mock-deliveries", response_model=ReceiptOut, status_code=202)
def mock_delivery(
    data: MockDeliveryIn,
    principal: Principal = Depends(get_operations_principal),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    # Browser session and CSRF checks still apply. The trusted team comes from the
    # signed-in Operations account; no mailbox, receiver credential or SMTP is used.
    if not settings.email_intake_mock_enabled:
        raise ApiError(404, "NOT_FOUND", "The mock mailbox is not enabled.")
    return service.receive(
        db,
        principal,
        mock.message_bytes(data.delivery_id),
        mock.RECIPIENT,
        f"mock:{data.delivery_id}",
        now,
    )


@router.get("/{message_id}", response_model=MessageOut)
def detail(
    message_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return service.detail(db, principal, message_id)


@router.post("/{message_id}/previews", response_model=ImportBatchOut, status_code=201)
def preview(
    message_id: UUID,
    data: PreviewIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return service.preview(db, principal, message_id, data, now)


@router.get("/{message_id}/extraction", response_model=ExtractionOut)
def extract_candidates(
    message_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    return service.extraction(db, principal, message_id)


@router.post(
    "/{message_id}/candidate-previews", response_model=CandidatePreviewOut, status_code=201
)
def preview_candidates(
    message_id: UUID,
    data: CandidatePreviewIn,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return service.candidate_preview(db, principal, message_id, data, now)


def download_response(content: bytes, filename: str) -> Response:
    return Response(
        content,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@router.get("/{message_id}/original")
def original(
    message_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    row = service.message(db, principal, message_id)
    return download_response(row.raw_content, f"email-{row.id}.eml")


@router.get("/{message_id}/parts/{part_id}/content")
def part_content(
    message_id: UUID,
    part_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    service.message(db, principal, message_id)
    row = service.part(db, message_id, part_id)
    return download_response(row.content, row.filename)


@router.get("/{message_id}/history", response_model=list[AuditEventOut])
def history(
    message_id: UUID,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    row = service.message(db, principal, message_id)
    return audit.list_events(
        db,
        principal,
        entity_kind="email_intake",
        entity_id=str(row.id),
        operations_team_id=row.operations_team_id,
        limit=limit,
        offset=offset,
    )
