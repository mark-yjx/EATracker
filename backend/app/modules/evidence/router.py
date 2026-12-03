from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.core.errors import ApiError
from app.modules.cases.router import get_now
from app.modules.evidence import pdf_preview, service
from app.modules.evidence.schemas import EvidenceOut
from app.security.principal import Principal

router = APIRouter(prefix="/api/cases/{case_id}/evidence", tags=["Case evidence"])


@router.post("", response_model=EvidenceOut, status_code=201)
async def upload_evidence(
    case_id: int,
    request: Request,
    filename: str = Query(min_length=1, max_length=300),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    # Authorise before consuming bytes; enforce the limit even without Content-Length.
    service.authorized_case(db, principal, case_id)
    chunks, size = [], 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > service.MAX_FILE_BYTES:
            raise ApiError(413, "EVIDENCE_TOO_LARGE", "Evidence files must be 10 MiB or smaller.")
        chunks.append(chunk)
    return service.upload(
        db,
        principal,
        case_id,
        filename,
        request.headers.get("content-type", ""),
        b"".join(chunks),
        now,
    )


@router.get("", response_model=list[EvidenceOut])
def list_evidence(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    result = service.list_evidence(db, principal, case_id)
    db.commit()
    return result


@router.get("/{evidence_id}/content", include_in_schema=False)
@router.get("/{evidence_id}/preview")
def preview(
    case_id: int,
    evidence_id: UUID,
    page: int = Query(default=1, ge=1, le=200),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    """The legacy content URL resolves to the same authorised, read-only preview."""
    row = service.get_evidence(db, principal, case_id, evidence_id)
    content, media_type = row.content, row.media_type
    db.commit()
    pages = 1
    if media_type == "application/pdf":
        content, pages = pdf_preview.raster_page(content, page)
        media_type = "image/png"
    elif page != 1:
        raise ApiError(404, "PAGE_NOT_FOUND", "This image has only one page.")
    return Response(
        content,
        media_type=media_type,
        headers={
            "Content-Disposition": "inline",
            "X-Preview-Pages": str(pages),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )
