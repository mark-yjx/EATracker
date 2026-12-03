"""HTTP routes for Case import. Business rules live in service.py.

The preview route reads the request body itself, so it can stop reading once
the size limit is passed instead of buffering an oversized upload. It then runs
the synchronous service in the thread pool, like the other database routes.
"""

from datetime import datetime
from urllib.parse import unquote
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import get_db, get_operations_principal, get_settings
from app.core.errors import ApiError
from app.modules.cases.router import get_now
from app.modules.imports import confirmation, service
from app.modules.imports.schemas import ImportBatchOut, ImportConfirm
from app.modules.imports.template import MAX_FILE_BYTES
from app.security.principal import Principal

router = APIRouter(prefix="/api/case-imports", tags=["Case import"])

# Windows browsers often label .csv files as application/vnd.ms-excel.
CSV_TYPES = {"text/csv", "application/csv", "application/vnd.ms-excel"}
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
GENERIC_TYPE = "application/octet-stream"
FORMAT_OF_EXTENSION = {".csv": service.CSV, ".xlsx": service.XLSX}


def _unsupported() -> ApiError:
    return ApiError(
        415,
        "IMPORT_UNSUPPORTED_TYPE",
        "Upload a .csv file (CSV UTF-8) or an Excel workbook (.xlsx). Other formats, "
        "including .xls and macro workbooks (.xlsm), are not supported.",
    )


def _file_name(header: str | None) -> str:
    name = unquote(header or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    return "".join(ch for ch in name if ch.isprintable())[:255]


def _file_format(name: str, media_type: str, data: bytes) -> str:
    """The format comes from the file name; the content is checked by the reader."""
    if media_type not in CSV_TYPES | {XLSX_TYPE, GENERIC_TYPE}:
        raise _unsupported()
    if "." in name:
        file_format = FORMAT_OF_EXTENSION.get(name[name.rindex(".") :].lower())
        if file_format is None:
            raise _unsupported()
        return file_format
    if media_type == XLSX_TYPE or (media_type == GENERIC_TYPE and data[:2] == b"PK"):
        return service.XLSX
    return service.CSV


@router.post("/preview", response_model=ImportBatchOut, status_code=201)
async def preview(
    request: Request,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ImportBatchOut:
    """Upload a .csv or .xlsx file as the raw request body.

    Send the original file name in the `X-File-Name` header (URL-encoded); its
    extension decides the format. The response lists every row with its
    status; no Case is created.
    """
    media_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    name = _file_name(request.headers.get("x-file-name"))
    if media_type not in CSV_TYPES | {XLSX_TYPE, GENERIC_TYPE}:
        raise _unsupported()
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > MAX_FILE_BYTES:
        raise service.too_large()
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_FILE_BYTES:
            raise service.too_large()
    body = bytes(data)
    file_format = _file_format(name, media_type, body)
    name = name or f"upload.{file_format}"
    return await run_in_threadpool(service.preview, db, principal, body, name, file_format, now=now)


@router.get("/{import_id}", response_model=ImportBatchOut)
def get_batch(
    import_id: UUID,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ImportBatchOut:
    """Read a batch again, for example after a refresh or a lost confirm response."""
    result = service.get_batch(db, principal, import_id, now=now)
    db.commit()
    return result


@router.post("/{import_id}/confirm", response_model=ImportBatchOut)
def confirm(
    import_id: UUID,
    data: ImportConfirm,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> ImportBatchOut:
    """Create the selected server-stored rows atomically; retries return the original result."""
    return confirmation.confirm(
        db, principal, import_id, data, now=now, payment_id_prefix=settings.payment_id_prefix
    )
