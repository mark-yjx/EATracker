"""S2-06: confirm an immutable CSV/XLSX preview with one atomic creation transaction."""

from datetime import datetime
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.cases import service as cases
from app.modules.cases.schemas import CaseCreate
from app.modules.email_intake.provenance import import_audit_context
from app.modules.imports import service, template
from app.modules.imports.models import (
    CHOICE_REQUIRED,
    CONFIRMED,
    PREVIEWED,
    READY,
    CaseImportReference,
    CaseImportRow,
)
from app.modules.imports.schemas import ImportBatchOut, ImportConfirm
from app.security.policies import require_operations
from app.security.principal import Principal


def _stale() -> ApiError:
    return ApiError(
        409,
        "IMPORT_PREVIEW_STALE",
        "The preview is no longer current. Preview the file again before confirming.",
    )


def _selection_error(field: str, message: str) -> ApiError:
    return ApiError(422, "VALIDATION_ERROR", "Check the selection.", fields={field: message})


def selected_rows(rows: list[CaseImportRow], data: ImportConfirm) -> set[UUID]:
    """Validate the complete decision; IDs may only address eligible rows in this batch."""
    ready = {row.id for row in rows if row.status == READY}
    excluded = set(data.excluded_row_ids)
    if len(excluded) != len(data.excluded_row_ids) or not excluded <= ready:
        raise _selection_error(
            "body.excluded_row_ids", "Use each ready row ID from this batch at most once."
        )
    groups: dict[UUID, set[UUID]] = {}
    for row in rows:
        if row.status == CHOICE_REQUIRED and row.conflict_group_id is not None:
            groups.setdefault(row.conflict_group_id, set()).add(row.id)
    choices = {choice.group_id: choice.row_id for choice in data.group_choices}
    if len(choices) != len(data.group_choices) or not choices.keys() <= groups.keys():
        raise _selection_error(
            "body.group_choices", "Use each conflict group from this batch exactly once."
        )
    for group_id, row_id in choices.items():
        if row_id is not None and row_id not in groups[group_id]:
            raise _selection_error(
                "body.group_choices", "Choose a candidate from that group, or null to exclude it."
            )
    missing = groups.keys() - choices.keys()
    if missing:
        raise ApiError(
            409,
            "IMPORT_CHOICE_REQUIRED",
            "Choose one row or exclude each unresolved group.",
            details={"group_ids": sorted(str(group_id) for group_id in missing)},
        )
    return (ready - excluded) | {row_id for row_id in choices.values() if row_id is not None}


REFERENCE_CONSTRAINTS = {
    "uq_case_import_references_team_reference",
    "uq_case_import_references_team_reference_ci",
}


def _reference_collision(error: IntegrityError) -> bool:
    """Only the reference constraint means a competing import won; other faults propagate."""
    diag = getattr(error.orig, "diag", None)
    if getattr(diag, "constraint_name", None) in REFERENCE_CONSTRAINTS:
        return True
    return getattr(error.orig, "sqlite_errorname", None) == "SQLITE_CONSTRAINT_UNIQUE" and str(
        error.orig
    ) in {
        "UNIQUE constraint failed: "
        "case_import_references.operations_team_id, case_import_references.payment_reference",
        "UNIQUE constraint failed: index 'uq_case_import_references_team_reference_ci'",
    }


def _case_data(row: CaseImportRow) -> CaseCreate:
    """Use only the stored, versioned business payload, never diagnostics or client values."""
    payload = row.canonical
    if (
        row.errors
        or payload is None
        or row.canonical_version != template.CANONICAL_VERSION
        or payload.get("canonical_version") != template.CANONICAL_VERSION
        or set(payload) != {"canonical_version", "payment_reference", "case"}
        or not row.payment_reference
        or row.payment_reference != template.canonical_reference(row.payment_reference)
        or payload.get("payment_reference") != row.payment_reference
        or not isinstance(payload.get("case"), dict)
        or set(payload["case"]) != set(template.CASE_FIELDS)
        or row.content_sha256 != template.payload_hash(payload)
    ):
        raise _stale()
    try:
        data = CaseCreate.model_validate(payload["case"])
        cases.validate_creation(data)
    except (ValidationError, ApiError):
        raise _stale() from None
    return data


def confirm(
    db: Session,
    principal: Principal,
    import_id: UUID,
    data: ImportConfirm,
    *,
    now: datetime,
    payment_id_prefix: str,
) -> ImportBatchOut:
    """Serialise same-batch retries and arbitrate competing batches with the unique reference.

    Claim references in a common order to avoid reverse-order deadlocks. The
    caller's authentication lock lasts until the single commit. Never retry a
    failed transaction internally after releasing that lock.
    """
    team_id = require_operations(principal)
    try:
        batch = service.load_batch(db, principal, import_id, lock=True)
        if batch.preview_version != data.preview_version:
            raise _stale()
        rows = service.load_rows(db, batch.id)
        selected = selected_rows(rows, data)
        if batch.status == CONFIRMED:
            if selected != {row.id for row in rows if row.case_id is not None}:
                raise ApiError(
                    409,
                    "IMPORT_SELECTION_CHANGED",
                    "This batch was already confirmed with different choices. Upload a new file.",
                )
            result = service.batch_out(db, batch, rows, now)
            db.commit()
            return result
        if now >= service._aware(batch.expires_at):
            raise ApiError(409, "IMPORT_EXPIRED", "This preview expired. Preview the file again.")
        if batch.status != PREVIEWED or batch.canonical_version != template.CANONICAL_VERSION:
            raise _stale()

        chosen = sorted(
            (row for row in rows if row.id in selected),
            key=lambda row: row.payment_reference or "",
        )
        validated = [(row, _case_data(row)) for row in chosen]
        references = [template.reference_key(row.payment_reference or "") for row in chosen]
        if len(set(references)) != len(references):
            raise _stale()
        if (
            references
            and db.scalar(
                select(CaseImportReference.id)
                .where(
                    CaseImportReference.operations_team_id == team_id,
                    func.lower(CaseImportReference.payment_reference).in_(references),
                )
                .limit(1)
            )
            is not None
        ):
            # Even identical content is stale: never silently change accepted counts.
            raise _stale()
        email_context = import_audit_context(db, batch.id, team_id)
        # Preserve the real file format while marking all retained email origins.
        source = "email_import" if email_context or batch.file_format == "email" else "csv_import"

        for row, case_data in validated:
            case = cases.create_case_in_transaction(
                db,
                principal,
                case_data,
                now=now,
                payment_id_prefix=payment_id_prefix,
                source=source,
                audit_context={
                    "source": source,
                    "import_id": batch.id,
                    "import_row_id": row.id,
                    "import_row_number": row.row_number,
                    "payment_reference": row.payment_reference,
                    "file_format": batch.file_format,
                    "canonical_version": row.canonical_version,
                    **email_context,
                },
            )
            db.add(
                CaseImportReference(
                    operations_team_id=team_id,
                    payment_reference=row.payment_reference,
                    canonical_version=row.canonical_version,
                    content_sha256=row.content_sha256,
                    snapshot=row.canonical,
                    case_id=case.id,
                    import_row_id=row.id,
                    created_at=now,
                )
            )
            row.case_id = case.id
            db.flush()
        batch.status = CONFIRMED
        batch.confirmed_by_user_id = principal.user_id
        batch.confirmed_at = now
        db.flush()
        result = service.batch_out(db, batch, rows, now)
        db.commit()
        return result
    except IntegrityError as error:
        db.rollback()
        if _reference_collision(error):
            raise _stale() from None
        raise
    except Exception:
        db.rollback()
        raise
