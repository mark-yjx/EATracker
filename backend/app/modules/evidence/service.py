"""Bounded file validation and private Case attachment access."""

import hashlib
import io
import warnings
from datetime import datetime
from pathlib import PurePosixPath
from uuid import UUID

from PIL import Image
from pypdf import PdfReader
from pypdf.generic import ArrayObject, DictionaryObject, IndirectObject
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.audit import service as audit
from app.modules.cases import queries
from app.modules.evidence.models import CaseEvidence
from app.modules.evidence.schemas import EvidenceOut
from app.security.policies import require_operations
from app.security.principal import Principal

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_PIXELS = 20_000_000
MAX_PDF_PAGES = 200


def _invalid():
    return ApiError(
        422, "INVALID_EVIDENCE_FILE", "Use a valid PDF, PNG or JPEG file (up to 10 MiB)."
    )


def _check_pdf_objects(root) -> None:
    """Reject executable/embedded payloads; previews render only static page pixels."""
    stack, seen, count = [root], set(), 0
    forbidden = {"/JS", "/JavaScript", "/Launch", "/EmbeddedFiles", "/EF", "/RichMedia", "/XFA"}
    while stack:
        value = stack.pop()
        if isinstance(value, IndirectObject):
            key = (value.idnum, value.generation)
            if key in seen:
                continue
            seen.add(key)
            value = value.get_object()
        count += 1
        if count > 30_000:
            raise _invalid()
        if isinstance(value, DictionaryObject):
            if forbidden.intersection(str(key) for key in value):
                raise _invalid()
            if str(value.get("/S", "")) in {"/JavaScript", "/Launch", "/Rendition", "/ImportData"}:
                raise _invalid()
            stack.extend(value.values())
        elif isinstance(value, ArrayObject):
            stack.extend(value)


def validate_file(filename: str, media_type: str, content: bytes) -> tuple[str, str]:
    if not content or len(content) > MAX_FILE_BYTES:
        raise _invalid()
    # Names are presentation only, never storage paths or response header fragments.
    filename = PurePosixPath(filename.replace("\\", "/")).name.strip()
    if (
        not filename
        or len(filename) > 200
        or any(ord(char) < 32 or ord(char) == 127 for char in filename)
    ):
        raise _invalid()
    extension = PurePosixPath(filename).suffix.lower()
    try:
        if content.startswith(b"%PDF-"):
            actual = "application/pdf"
            if extension != ".pdf" or b"%%EOF" not in content[-1024:]:
                raise _invalid()
            reader = PdfReader(io.BytesIO(content), strict=True)
            if reader.is_encrypted or not 1 <= len(reader.pages) <= MAX_PDF_PAGES:
                raise _invalid()
            _check_pdf_objects(reader.trailer)
        else:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(content)) as picture:
                    actual = {"PNG": "image/png", "JPEG": "image/jpeg"}.get(
                        picture.format or "", ""
                    )
                    if not actual or picture.width * picture.height > MAX_IMAGE_PIXELS:
                        raise _invalid()
                    if extension not in ({".png"} if actual == "image/png" else {".jpg", ".jpeg"}):
                        raise _invalid()
                    picture.verify()
            # Decode once too: a correct header with broken image pixels is not valid evidence.
            with Image.open(io.BytesIO(content)) as picture:
                picture.load()
    except ApiError:
        raise
    except Exception:
        raise _invalid() from None
    if media_type.split(";", 1)[0].lower() not in {actual, "application/octet-stream", ""}:
        raise _invalid()
    return filename, actual


def authorized_case(db: Session, principal: Principal, case_id: int, *, read_only: bool = False):
    case = queries.get_case(
        db,
        require_operations(principal),
        case_id,
        include_deprecated=read_only and queries.can_view_deprecated(principal),
    )
    if case is None:
        raise ApiError(404, "NOT_FOUND", "Case not found.")
    return case


def evidence_out(row: CaseEvidence, names: dict[UUID, str]) -> EvidenceOut:
    return EvidenceOut(
        id=row.id,
        case_id=row.case_id,
        version=row.version,
        filename=row.filename,
        media_type=row.media_type,
        size_bytes=row.size_bytes,
        sha256=row.sha256,
        uploaded_by_user_id=row.uploaded_by_user_id,
        uploaded_by_name=names.get(row.uploaded_by_user_id, "Former colleague"),
        uploaded_at=row.uploaded_at,
    )


def upload(
    db: Session,
    principal: Principal,
    case_id: int,
    filename: str,
    media_type: str,
    content: bytes,
    now: datetime,
) -> EvidenceOut:
    try:
        case = authorized_case(db, principal, case_id)
        filename, media_type = validate_file(filename, media_type, content)
        digest = hashlib.sha256(content).hexdigest()
        existing = db.scalar(
            select(CaseEvidence).where(
                CaseEvidence.case_id == case_id,
                CaseEvidence.sha256 == digest,
                CaseEvidence.operations_team_id == case.operations_team_id,
            )
        )
        if existing is not None:
            result = evidence_out(
                existing, AccountReader(db).display_names({existing.uploaded_by_user_id})
            )
            db.commit()
            return result
        row = CaseEvidence(
            case_id=case.id,
            operations_team_id=case.operations_team_id,
            filename=filename,
            media_type=media_type,
            size_bytes=len(content),
            sha256=digest,
            content=content,
            uploaded_by_user_id=principal.user_id,
            uploaded_at=now,
            version=1,
        )
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            # A retry or second browser may upload the same bytes concurrently.
            db.rollback()
            existing = db.scalar(
                select(CaseEvidence).where(
                    CaseEvidence.case_id == case_id,
                    CaseEvidence.sha256 == digest,
                    CaseEvidence.operations_team_id == require_operations(principal),
                )
            )
            if existing is None:
                raise
            result = evidence_out(
                existing, AccountReader(db).display_names({existing.uploaded_by_user_id})
            )
            db.commit()
            return result
        audit.append_event(
            db,
            principal,
            lambda: now,
            entity_kind="case",
            entity_id=str(case.id),
            event_type="case.evidence_uploaded",
            operations_team_id=case.operations_team_id,
            before_values={},
            after_values={
                "evidence_id": row.id,
                "evidence_sha256": row.sha256,
                "evidence_filename": row.filename,
                "evidence_media_type": row.media_type,
                "evidence_size_bytes": row.size_bytes,
                "evidence_version": row.version,
                "version": case.version,
            },
        )
        result = evidence_out(row, AccountReader(db).display_names({principal.user_id}))
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def list_evidence(db: Session, principal: Principal, case_id: int) -> list[EvidenceOut]:
    authorized_case(db, principal, case_id, read_only=True)
    rows = list(
        db.scalars(
            select(CaseEvidence)
            .where(
                CaseEvidence.case_id == case_id,
                CaseEvidence.operations_team_id == require_operations(principal),
            )
            .order_by(CaseEvidence.uploaded_at.desc(), CaseEvidence.id.desc())
        )
    )
    names = AccountReader(db).display_names({row.uploaded_by_user_id for row in rows})
    return [evidence_out(row, names) for row in rows]


def get_evidence(
    db: Session, principal: Principal, case_id: int, evidence_id: UUID
) -> CaseEvidence:
    authorized_case(db, principal, case_id, read_only=True)
    row = db.scalar(
        select(CaseEvidence).where(
            CaseEvidence.id == evidence_id,
            CaseEvidence.case_id == case_id,
            CaseEvidence.operations_team_id == require_operations(principal),
        )
    )
    if row is None:
        raise ApiError(404, "NOT_FOUND", "Evidence not found for this Case.")
    return row


def bind_evidence(
    db: Session, principal: Principal, case_id: int, ids: list[UUID] | list[str]
) -> list[str]:
    """Resolve immutable IDs under the Case/team scope in the resolution transaction."""
    normalized = [UUID(str(value)) for value in ids]
    if len(normalized) > 10 or len(set(normalized)) != len(normalized):
        raise ApiError(
            422, "INVALID_EVIDENCE_SELECTION", "Select up to 10 distinct evidence files."
        )
    if not normalized:
        return []
    matched = set(
        db.scalars(
            select(CaseEvidence.id).where(
                CaseEvidence.id.in_(normalized),
                CaseEvidence.case_id == case_id,
                CaseEvidence.operations_team_id == require_operations(principal),
            )
        )
    )
    if matched != set(normalized):
        raise ApiError(422, "INVALID_EVIDENCE_SELECTION", "Choose evidence uploaded to this Case.")
    return [str(value) for value in normalized]
