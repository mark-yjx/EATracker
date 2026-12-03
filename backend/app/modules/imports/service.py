"""Case import: preview and batch read (EA-40).

Preview validates every row, finds duplicates and conflicts, and stores the
batch with its canonical rows in one transaction. It never creates or changes
a Case and adds nothing to any Case history. Confirmation is EA-41.

Rows are classified by canonical Payment Reference, unique within the team:

1. A reference imported before is compared with that import's original
   snapshot: the same content is a duplicate (skipped), different content is a
   conflict (rejected; an import never overwrites a Case).
2. Otherwise, rows in this file with the same reference and content are
   duplicates of the first one. If the remaining rows differ, they form a
   conflict group: every candidate is shown and the user must choose one or
   exclude the group. The first row never wins by default.

Batches belong to the uploader's Operations team: any Operations colleague in
that team can read one; another team gets 404.
"""

import hashlib
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.cases import queries as case_queries
from app.modules.cases.models import Case
from app.modules.imports import csv_reader, template, xlsx_reader
from app.modules.imports.models import (
    CHOICE_REQUIRED,
    CONFIRMED,
    CONFLICT,
    DUPLICATE,
    INVALID,
    PREVIEWED,
    READY,
    ROW_STATUSES,
    SELECTABLE,
    CaseImportBatch,
    CaseImportReference,
    CaseImportRow,
)
from app.modules.imports.schemas import (
    ConflictGroup,
    CreatedCase,
    ImportBatchOut,
    ImportCounts,
    ImportResult,
    ImportRowOut,
    Normalization,
    RowMatch,
    RowOutcome,
)
from app.modules.imports.template import (
    MAX_RECORDS,
    FileProblem,
    ParsedRow,
    RawRecord,
    TooManyRecords,
)
from app.security.policies import require_operations
from app.security.principal import Principal

PREVIEW_LIFETIME = timedelta(hours=24)  # team default
EXPIRED = "expired"


def too_large() -> ApiError:
    return ApiError(
        413,
        "IMPORT_TOO_LARGE",
        f"Upload at most {template.MAX_RECORDS} data rows and "
        f"{template.MAX_FILE_BYTES // 1024 // 1024} MiB per file. Split larger files.",
    )


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "The requested import was not found.")


def _aware(value: datetime) -> datetime:
    # SQLite returns naive datetimes; they are stored as UTC.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


# ---------------- duplicate and conflict detection ----------------


def _imported(
    db: Session, team_id: UUID, references: set[str]
) -> dict[str, tuple[str, int, str, int]]:
    """Earlier imports whose reference equals one of these, ignoring letter case.

    Keyed by `template.reference_key`. Each value holds the snapshot hash at the
    current canonical version, the Case, the stored reference spelling and the
    canonical version it was stored under. A snapshot stored under an older version
    is upgraded and hashed again, so a rule change alone never turns a genuine
    repeat into a conflict.
    """
    if not references:
        return {}
    keys = {template.reference_key(reference) for reference in references}
    found = db.execute(
        select(
            CaseImportReference.payment_reference,
            CaseImportReference.canonical_version,
            CaseImportReference.content_sha256,
            CaseImportReference.snapshot,
            CaseImportReference.case_id,
        ).where(
            CaseImportReference.operations_team_id == team_id,
            func.lower(CaseImportReference.payment_reference).in_(keys),
        )
    )
    imported = {}
    for reference, version, digest, snapshot, case_id in found:
        if version != template.CANONICAL_VERSION:
            digest = template.payload_hash(template.upgrade_snapshot(snapshot))
        imported[template.reference_key(reference)] = (digest, case_id, reference, version)
    return imported


def _existing_payment_ids(db: Session, team_id: UUID, references: set[str]) -> dict[str, int]:
    """Team Cases whose internal Payment ID equals an imported Payment Reference.

    Keyed by `template.reference_key`. Payment IDs are generated in upper case, so
    the comparison ignores letter case. A match is a conflict to review, never a
    silent identification: the two identifiers have different meanings (R05).
    """
    if not references:
        return {}
    keys = {template.reference_key(reference) for reference in references}
    rows = db.execute(
        select(Case.payment_id, Case.id).where(
            Case.operations_team_id == team_id, func.lower(Case.payment_id).in_(keys)
        )
    )
    return {template.reference_key(payment_id): case_id for payment_id, case_id in rows}


def _possible_duplicates(
    db: Session, team_id: UUID, rows: list[CaseImportRow]
) -> dict[UUID, tuple[int, str]]:
    """Ready rows whose SOW Reference and Title both match an existing team Case.

    Not proof of a duplicate (one SOW can cover several payments), so the row stays
    importable but is not ticked by default and names the Case to check. Computed
    when the preview is read, so a Case created after the upload is also noticed.
    """

    def key(reference: str, subject: str) -> tuple[str, str]:
        return reference.strip().lower(), subject.strip().lower()

    candidates = {}
    for row in rows:
        case = (row.canonical or {}).get("case") or {}
        if row.status in SELECTABLE and case.get("business_reference") and case.get("subject"):
            candidates[row.id] = key(case["business_reference"], case["subject"])
    if not candidates:
        return {}
    references = {reference for reference, _ in candidates.values()}
    found: dict[tuple[str, str], tuple[int, str]] = {}
    for case_id, payment_id, reference, subject in db.execute(
        select(Case.id, Case.payment_id, Case.business_reference, Case.subject)
        .where(
            Case.operations_team_id == team_id,
            Case.deprecated_at.is_(None),
            func.lower(func.trim(Case.business_reference)).in_(references),
        )
        .order_by(Case.id)
    ):
        found.setdefault(key(reference, subject), (case_id, payment_id))
    return {row_id: found[k] for row_id, k in candidates.items() if k in found}


def _classify(db: Session, team_id: UUID, rows: list[ParsedRow]) -> list[CaseImportRow]:
    stored = [
        CaseImportRow(
            id=uuid4(),
            row_number=row.number,
            location=row.location,
            cell_refs=row.cell_refs,
            payment_reference=row.payment_reference,
            status=INVALID if row.canonical is None else READY,
            canonical=row.canonical,
            canonical_version=template.CANONICAL_VERSION if row.canonical else None,
            content_sha256=row.content_sha256,
            original=row.original,
            original_kinds=row.original_kinds,
            values=row.values,
            normalizations=row.normalizations,
            errors=row.errors,
        )
        for row in rows
    ]
    # Group by the case-insensitive key: rows whose references differ only by letter
    # case must not become two obligations silently (Phase 3 R05).
    by_reference: dict[str, list[CaseImportRow]] = {}
    for row in stored:
        if row.status != INVALID and row.payment_reference is not None:
            key = template.reference_key(row.payment_reference)
            by_reference.setdefault(key, []).append(row)
    spellings = {row.payment_reference for group in by_reference.values() for row in group}
    imported = _imported(db, team_id, {s for s in spellings if s is not None})
    existing = _existing_payment_ids(
        db,
        team_id,
        {
            row.payment_reference
            for key, group in by_reference.items()
            if key not in imported
            for row in group
            if row.payment_reference
        },
    )

    for key, group in by_reference.items():
        if key in imported:
            digest, case_id, stored_reference, _version = imported[key]
            for row in group:
                if row.payment_reference != stored_reference:
                    # Same reference apart from letter case, including legacy
                    # upper-cased imports: review, never a second obligation.
                    row.status = CONFLICT
                else:
                    row.status = DUPLICATE if row.content_sha256 == digest else CONFLICT
                row.match_case_id = case_id
            continue
        if key in existing:
            # The reference is already another Case's Payment ID (for example a Case
            # created by hand). An import never changes an existing Case, and creating
            # a second Case for the same payment is what Operations asked us to stop.
            for row in group:
                row.status, row.match_case_id = CONFLICT, existing[key]
            continue
        candidates: dict[str | None, CaseImportRow] = {}
        for row in group:
            first = candidates.get(row.content_sha256)
            if first is None:
                candidates[row.content_sha256] = row
            else:
                row.status, row.match_row_id = DUPLICATE, first.id
        if len(candidates) > 1:
            group_id = uuid4()
            for row in candidates.values():
                row.status, row.conflict_group_id = CHOICE_REQUIRED, group_id
    return stored


# ---------------- output ----------------


def _payment_ids(db: Session, case_ids: Iterable[int]) -> dict[int, str]:
    ids = set(case_ids)
    if not ids:
        return {}
    rows = db.execute(select(Case.id, Case.payment_id).where(Case.id.in_(ids)))
    return {case_id: payment_id for case_id, payment_id in rows}


def _identity_notes(
    db: Session, rows: list[CaseImportRow], payment_ids: dict[int, str]
) -> dict[UUID, str]:
    """Explain identifier matches that are not plain repeats (Phase 3 R05)."""
    matched = {row.match_case_id for row in rows if row.match_case_id}
    if not matched:
        return {}
    stored = {
        case_id: (reference, version)
        for case_id, reference, version in db.execute(
            select(
                CaseImportReference.case_id,
                CaseImportReference.payment_reference,
                CaseImportReference.canonical_version,
            ).where(CaseImportReference.case_id.in_(matched))
        )
    }
    notes = {}
    for row in rows:
        if not row.match_case_id or row.payment_reference is None:
            continue
        if row.match_case_id in stored:
            reference, version = stored[row.match_case_id]
            if reference != row.payment_reference:
                legacy = version == template.LEGACY_UPPERCASE_VERSION
                notes[row.id] = (
                    f"Payment Reference differs only by letter case from '{reference}'"
                    + (
                        ", stored by an earlier import that upper-cased references"
                        if legacy
                        else ""
                    )
                    + ". Check the source; an import never creates a second Case for it."
                )
        elif payment_ids.get(row.match_case_id):
            notes[row.id] = (
                f"Payment Reference equals internal Payment ID {payment_ids[row.match_case_id]}. "
                "The identifiers have different meanings; check the source."
            )
    return notes


def batch_out(
    db: Session, batch: CaseImportBatch, rows: list[CaseImportRow], now: datetime
) -> ImportBatchOut:
    payment_ids = _payment_ids(
        db,
        [r.match_case_id for r in rows if r.match_case_id] + [r.case_id for r in rows if r.case_id],
    )
    numbers = {row.id: row.row_number for row in rows}
    notes = _identity_notes(db, rows, payment_ids)
    possible = (
        _possible_duplicates(db, batch.operations_team_id, rows)
        if batch.status == PREVIEWED
        else {}
    )
    counts: dict[str, int] = dict.fromkeys(ROW_STATUSES, 0)
    groups: dict[UUID, ConflictGroup] = {}
    out_rows = []
    for row in rows:
        counts[row.status] += 1
        matches = None
        if row.match_row_id is not None or row.match_case_id is not None:
            matches = RowMatch(
                row_id=row.match_row_id,
                row_number=numbers.get(row.match_row_id) if row.match_row_id else None,
                case_id=row.match_case_id,
                payment_id=payment_ids.get(row.match_case_id) if row.match_case_id else None,
            )
        if row.conflict_group_id is not None and row.payment_reference is not None:
            group = groups.setdefault(
                row.conflict_group_id,
                ConflictGroup(
                    group_id=row.conflict_group_id,
                    payment_reference=row.payment_reference,
                    row_ids=[],
                    row_numbers=[],
                ),
            )
            group.row_ids.append(row.id)
            group.row_numbers.append(row.row_number)
        out_rows.append(
            ImportRowOut(
                row_id=row.id,
                row_number=row.row_number,
                location=row.location,
                cell_refs=row.cell_refs,
                payment_reference=row.payment_reference,
                status=row.status,
                selectable=row.status in SELECTABLE,
                selected_by_default=row.status == READY and row.id not in possible,
                conflict_group_id=row.conflict_group_id,
                original=row.original,
                original_kinds=row.original_kinds,
                values=row.values,
                normalizations=[Normalization(**item) for item in row.normalizations],
                errors=row.errors,
                matches=matches,
                possible_duplicate=(
                    RowMatch(
                        row_id=None,
                        row_number=None,
                        case_id=possible[row.id][0],
                        payment_id=possible[row.id][1],
                    )
                    if row.id in possible
                    else None
                ),
                identity_note=notes.get(row.id),
                case_id=row.case_id,
            )
        )
    status = batch.status
    if status == PREVIEWED and now >= _aware(batch.expires_at):
        status = EXPIRED
    return ImportBatchOut(
        id=batch.id,
        status=status,
        file_name=batch.file_name,
        file_format=batch.file_format,
        file_sha256=batch.file_sha256,
        preview_version=batch.preview_version,
        canonical_version=batch.canonical_version,
        row_count=batch.row_count,
        counts=ImportCounts(**counts),
        conflict_groups=list(groups.values()),
        rows=out_rows,
        created_by_user_id=batch.created_by_user_id,
        created_at=batch.created_at,
        expires_at=batch.expires_at,
        confirmed_by_user_id=batch.confirmed_by_user_id,
        confirmed_at=batch.confirmed_at,
        result=final_result(rows, payment_ids) if batch.status == CONFIRMED else None,
    )


def final_result(rows: list[CaseImportRow], payment_ids: dict[int, str]) -> ImportResult:
    """Rebuild the committed outcome from immutable preview rows and their created Case links.

    Those links encode the accepted selection, including all-excluded groups.
    No current Case business field participates, so later Ops edits cannot change a result.
    """
    by_id = {row.id: row for row in rows}
    chosen_groups = {row.conflict_group_id for row in rows if row.case_id is not None}
    outcomes = []
    created = []
    for row in rows:
        case_id = row.case_id or row.match_case_id
        if row.match_row_id is not None:
            case_id = by_id[row.match_row_id].case_id
        if row.case_id is not None:
            outcome, reason = "created", "CREATED"
            created.append(
                CreatedCase(
                    row_id=row.id,
                    row_number=row.row_number,
                    case_id=row.case_id,
                    payment_id=payment_ids[row.case_id],
                )
            )
        elif row.status == DUPLICATE:
            outcome, reason = "skipped", "DUPLICATE"
        elif row.status in (INVALID, CONFLICT):
            outcome, reason = "rejected", "INVALID" if row.status == INVALID else "CONFLICT"
        else:
            outcome = "skipped"
            reason = (
                "NOT_SELECTED"
                if row.status == CHOICE_REQUIRED and row.conflict_group_id in chosen_groups
                else "USER_EXCLUDED"
            )
        outcomes.append(
            RowOutcome(
                row_id=row.id,
                row_number=row.row_number,
                location=row.location,
                payment_reference=row.payment_reference,
                outcome=outcome,
                reason=reason,
                case_id=case_id,
                payment_id=payment_ids.get(case_id) if case_id else None,
            )
        )
    return ImportResult(
        created=len(created),
        skipped=sum(row.outcome == "skipped" for row in outcomes),
        rejected=sum(row.outcome == "rejected" for row in outcomes),
        cases=created,
        rows=outcomes,
    )


# ---------------- preview ----------------

CSV, XLSX = "csv", "xlsx"
# Rows read by another intake channel, such as a forwarded email (EA-55).
EMAIL = "email"
READERS = {CSV: csv_reader.read, XLSX: xlsx_reader.read}


def _file_problem(message: str, hint: str) -> ApiError:
    return ApiError(422, "IMPORT_FILE_INVALID", message, fields={"file": hint})


def preview(
    db: Session,
    principal: Principal,
    data: bytes,
    file_name: str,
    file_format: str,
    *,
    now: datetime,
) -> ImportBatchOut:
    """Standalone CSV/XLSX preview; preserves the existing transaction boundary."""
    try:
        result = preview_in_transaction(db, principal, data, file_name, file_format, now=now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def preview_in_transaction(
    db: Session,
    principal: Principal,
    data: bytes,
    file_name: str,
    file_format: str,
    *,
    now: datetime,
) -> ImportBatchOut:
    """Stage a preview without committing; caller atomically stores provenance.

    Creates no Case. The caller owns commit/rollback for every failure.
    """
    team_id = require_operations(principal)
    if not data:
        raise _file_problem("The file is empty.", "Choose a file with a header row and data rows.")
    if file_format == CSV and data.startswith((xlsx_reader.ZIP_MAGIC, xlsx_reader.OLE_MAGIC)):
        raise _file_problem(
            "The file is a workbook, not a CSV.",
            "Upload it as .xlsx, or save it as CSV UTF-8 and upload the .csv file.",
        )
    try:
        rows = [template.validate(record) for record in READERS[file_format](data)]
    except FileProblem as problem:
        raise ApiError(422, "IMPORT_FILE_INVALID", problem.message, fields=problem.fields) from None
    except TooManyRecords:
        raise too_large() from None
    return _store_preview_in_transaction(
        db,
        principal,
        team_id,
        rows,
        file_name=file_name,
        file_format=file_format,
        file_sha256=hashlib.sha256(data).hexdigest(),
        now=now,
    )


def preview_records(
    db: Session,
    principal: Principal,
    records: list[RawRecord],
    *,
    source_name: str,
    source_sha256: str,
    now: datetime,
) -> ImportBatchOut:
    """Standalone parsed-row preview, with the existing single-commit contract."""
    try:
        result = preview_records_in_transaction(
            db, principal, records, source_name=source_name, source_sha256=source_sha256, now=now
        )
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def preview_records_in_transaction(
    db: Session,
    principal: Principal,
    records: list[RawRecord],
    *,
    source_name: str,
    source_sha256: str,
    now: datetime,
) -> ImportBatchOut:
    """Preview Case rows that another intake channel has already read (EA-57).

    For the forwarded-email adapter (EA-55): it turns a message body or
    attachment into `RawRecord`s and calls this instead of re-implementing
    validation. Rows get the same canonical validation, duplicate and conflict
    classification, row limit and expiry as a CSV/XLSX upload, and the batch is
    confirmed through the same endpoint. Creates no Case. `source_name` is shown
    to users (for example the message subject); `source_sha256` identifies the
    received content. The caller owns commit/rollback, including provenance links.
    """
    team_id = require_operations(principal)
    if not records:
        raise _file_problem(
            "No Case rows were found.", "Check that the message contains the Case template."
        )
    if len(records) > MAX_RECORDS:
        raise too_large()
    if len(source_sha256) != 64 or any(c not in "0123456789abcdef" for c in source_sha256):
        raise ValueError("source_sha256 must be a SHA-256 hex digest.")
    rows = [template.validate(record) for record in records]
    return _store_preview_in_transaction(
        db,
        principal,
        team_id,
        rows,
        file_name=source_name[:255] or "Forwarded email",
        file_format=EMAIL,
        file_sha256=source_sha256,
        now=now,
    )


def _store_preview_in_transaction(
    db: Session,
    principal: Principal,
    team_id: UUID,
    rows: list[ParsedRow],
    *,
    file_name: str,
    file_format: str,
    file_sha256: str,
    now: datetime,
) -> ImportBatchOut:
    """Flush a preview; its caller owns commit/rollback and source-link atomicity."""
    batch = CaseImportBatch(
        operations_team_id=team_id,
        file_name=file_name,
        file_format=file_format,
        file_sha256=file_sha256,
        status=PREVIEWED,
        preview_version=1,
        canonical_version=template.CANONICAL_VERSION,
        row_count=len(rows),
        created_by_user_id=principal.user_id,
        created_at=now,
        expires_at=now + PREVIEW_LIFETIME,
    )
    db.add(batch)
    db.flush()
    stored = _classify(db, team_id, rows)
    require_visible_cases(db, principal, stored)
    for row in stored:
        row.batch_id = batch.id
    db.add_all(stored)
    db.flush()
    return batch_out(db, batch, stored, now)


# ---------------- read ----------------


def require_visible_cases(db: Session, principal: Principal, rows: list[CaseImportRow]) -> None:
    """An import snapshot must not bypass the Supervisor-only Deprecated view.

    Keep the complete batch for audit. If it contains any Deprecated Case, including
    a duplicate/conflict link, only a same-team Supervisor may read or replay it.
    """
    team_id = require_operations(principal)
    if case_queries.can_view_deprecated(principal):
        return
    ids = {value for row in rows for value in (row.case_id, row.match_case_id) if value}
    if (
        ids
        and db.scalar(
            select(Case.id)
            .where(
                Case.id.in_(ids),
                Case.operations_team_id == team_id,
                Case.deprecated_at.is_not(None),
            )
            .limit(1)
        )
        is not None
    ):
        raise _not_found()


def load_batch(
    db: Session, principal: Principal, import_id: UUID, *, lock: bool = False
) -> CaseImportBatch:
    query = select(CaseImportBatch).where(
        CaseImportBatch.id == import_id,
        CaseImportBatch.operations_team_id == require_operations(principal),
    )
    if lock:
        query = query.with_for_update()
    batch = db.scalar(query.execution_options(populate_existing=True))
    if batch is None:
        raise _not_found()
    require_visible_cases(db, principal, load_rows(db, batch.id))
    return batch


def load_rows(db: Session, batch_id: UUID) -> list[CaseImportRow]:
    return list(
        db.scalars(
            select(CaseImportRow)
            .where(CaseImportRow.batch_id == batch_id)
            .order_by(CaseImportRow.row_number)
        )
    )


def get_batch(
    db: Session, principal: Principal, import_id: UUID, *, now: datetime
) -> ImportBatchOut:
    # Keep batch state and row links in one consistent view during confirmation.
    batch = load_batch(db, principal, import_id, lock=True)
    return batch_out(db, batch, load_rows(db, batch.id), now)
