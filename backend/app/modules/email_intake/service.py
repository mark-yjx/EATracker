import csv
import hashlib
import io
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, load_only

from app.core.errors import ApiError
from app.modules.audit import service as audit
from app.modules.cases import queries as case_queries
from app.modules.cases.models import Case
from app.modules.email_intake import extraction as extractor
from app.modules.email_intake.matching import add_matches
from app.modules.email_intake.models import (
    EmailIntakeDelivery,
    EmailIntakeMessage,
    EmailIntakePart,
    EmailIntakePreview,
)
from app.modules.email_intake.parsing import parse
from app.modules.email_intake.schemas import (
    CandidatePreviewIn,
    CandidatePreviewOut,
    ExtractionOut,
    MessageOut,
    MessageSummary,
    PartOut,
    PreviewIn,
    PreviewSourceOut,
    ReceiptOut,
)
from app.modules.imports import service as imports
from app.modules.imports.models import CaseImportBatch, CaseImportRow
from app.modules.imports.schemas import ImportBatchOut
from app.modules.imports.template import FIELDS, HEADER_OF, MAX_FILE_BYTES, RawCell, RawRecord
from app.security.policies import require_operations
from app.security.principal import Principal


def not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "Email intake source not found.")


def visible_messages(principal: Principal):
    query = select(EmailIntakeMessage).where(
        EmailIntakeMessage.operations_team_id == require_operations(principal)
    )
    if not case_queries.can_view_deprecated(principal):
        retained = (
            select(EmailIntakePreview.import_id)
            .join(CaseImportRow, CaseImportRow.batch_id == EmailIntakePreview.import_id)
            .join(
                Case,
                or_(Case.id == CaseImportRow.case_id, Case.id == CaseImportRow.match_case_id),
            )
            .where(
                EmailIntakePreview.message_id == EmailIntakeMessage.id,
                Case.operations_team_id == EmailIntakeMessage.operations_team_id,
                Case.deprecated_at.is_not(None),
            )
            .exists()
        )
        # Mixed sources stay intact for audit and fail closed for ordinary reviewers.
        query = query.where(~retained)
    return query


def message(db: Session, principal: Principal, message_id: UUID) -> EmailIntakeMessage:
    row = db.scalar(visible_messages(principal).where(EmailIntakeMessage.id == message_id))
    if row is None:
        raise not_found()
    return row


def part(db: Session, message_id: UUID, part_id: UUID) -> EmailIntakePart:
    row = db.scalar(
        select(EmailIntakePart).where(
            EmailIntakePart.id == part_id, EmailIntakePart.message_id == message_id
        )
    )
    if row is None:
        raise not_found()
    return row


def receive(
    db: Session,
    principal: Principal,
    raw: bytes,
    recipient: str,
    delivery_key: str,
    now: datetime,
) -> ReceiptOut:
    team_id = require_operations(principal)
    digest = hashlib.sha256(raw).hexdigest()

    # Unique constraints arbitrate concurrent delivery; savepoints keep unrelated
    # authentication/account locks intact while re-reading a winning delivery.
    def receive_once() -> ReceiptOut:
        with db.begin_nested():
            previous = db.scalar(
                select(EmailIntakeDelivery).where(
                    EmailIntakeDelivery.operations_team_id == team_id,
                    EmailIntakeDelivery.delivery_key == delivery_key,
                )
            )
            if previous is not None:
                # Delivery acknowledgements do not disclose review contents.
                stored = db.scalar(
                    select(EmailIntakeMessage).where(
                        EmailIntakeMessage.id == previous.message_id,
                        EmailIntakeMessage.operations_team_id == team_id,
                    )
                )
                if stored is None:
                    raise not_found()
                if stored.sha256 != digest:
                    raise ApiError(
                        409, "DELIVERY_CONFLICT", "Delivery ID was used for other content."
                    )
                result = ReceiptOut(message_id=stored.id, duplicate=True)
            else:
                stored = db.scalar(
                    select(EmailIntakeMessage).where(
                        EmailIntakeMessage.operations_team_id == team_id,
                        EmailIntakeMessage.sha256 == digest,
                    )
                )
                duplicate = stored is not None
                if stored is None:
                    parsed = parse(raw)
                    stored = EmailIntakeMessage(
                        operations_team_id=team_id,
                        received_by_user_id=principal.user_id,
                        received_at=now,
                        recipient=recipient,
                        message_id=parsed.message_id,
                        sender=parsed.sender,
                        subject=parsed.subject,
                        sha256=digest,
                        size_bytes=len(raw),
                        raw_content=raw,
                        issues=parsed.issues,
                    )
                    db.add(stored)
                    db.flush()
                    for item in parsed.parts:
                        item.message_id = stored.id
                    db.add_all(parsed.parts)
                    audit.append_event(
                        db,
                        principal,
                        lambda: now,
                        entity_kind="email_intake",
                        entity_id=str(stored.id),
                        event_type="email_intake.received",
                        before_values={},
                        after_values={"sha256": digest, "size_bytes": len(raw)},
                        operations_team_id=team_id,
                    )
                db.add(
                    EmailIntakeDelivery(
                        operations_team_id=team_id,
                        delivery_key=delivery_key,
                        message_id=stored.id,
                        received_at=now,
                    )
                )
                db.flush()
                result = ReceiptOut(message_id=stored.id, duplicate=duplicate)
        db.commit()
        return result

    try:
        try:
            return receive_once()
        except IntegrityError:
            return receive_once()
    except Exception:
        db.rollback()
        raise


def list_messages(db: Session, principal: Principal, limit: int, offset: int):
    rows = db.scalars(
        visible_messages(principal)
        .options(
            load_only(*[getattr(EmailIntakeMessage, name) for name in MessageSummary.model_fields])
        )
        .order_by(EmailIntakeMessage.received_at.desc(), EmailIntakeMessage.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [MessageSummary.model_validate(row) for row in rows]


def detail(db: Session, principal: Principal, message_id: UUID) -> MessageOut:
    row = message(db, principal, message_id)
    parts = db.scalars(
        select(EmailIntakePart)
        .where(EmailIntakePart.message_id == row.id)
        .order_by(EmailIntakePart.position)
    )
    previews = []
    for source, batch in db.execute(
        select(EmailIntakePreview, CaseImportBatch)
        .join(CaseImportBatch, CaseImportBatch.id == EmailIntakePreview.import_id)
        .where(EmailIntakePreview.message_id == row.id)
        .order_by(CaseImportBatch.created_at.desc(), CaseImportBatch.id)
        .limit(100)
    ):
        case_ids = list(
            db.scalars(
                select(CaseImportRow.case_id).where(
                    CaseImportRow.batch_id == batch.id, CaseImportRow.case_id.is_not(None)
                )
            )
        )
        previews.append(
            PreviewSourceOut(
                import_id=batch.id,
                part_id=source.part_id,
                source_kind=source.source_kind,
                review_note=source.review_note,
                status=batch.status,
                created_by_user_id=batch.created_by_user_id,
                created_at=batch.created_at.replace(tzinfo=UTC),
                case_ids=[case_id for case_id in case_ids if case_id is not None],
            )
        )
    return MessageOut(
        **MessageSummary.model_validate(row).model_dump(),
        status="has_confirmed_imports"
        if any(p.status == "confirmed" for p in previews)
        else "review_required",
        parts=[PartOut.model_validate(item) for item in parts],
        previews=previews,
    )


def preview(
    db: Session, principal: Principal, message_id: UUID, data: PreviewIn, now: datetime
) -> ImportBatchOut:
    try:
        row = message(db, principal, message_id)
        selected = part(db, row.id, data.part_id) if data.part_id else None
        if data.reviewed_csv is not None:
            content = data.reviewed_csv.encode("utf-8")
            file_format, filename, source_kind = "csv", "reviewed-email.csv", "reviewed_csv"
        elif selected is not None and selected.review_kind in {"csv", "xlsx"}:
            content, file_format = selected.content, selected.review_kind
            filename, source_kind = selected.filename, "attachment"
        else:
            raise ApiError(
                422,
                "MANUAL_REVIEW_REQUIRED",
                "Map this source to the Case CSV template and supply a review note.",
            )
        if len(content) > MAX_FILE_BYTES:
            raise imports.too_large()
        result = imports.preview_in_transaction(
            db, principal, content, filename, file_format, now=now
        )
        db.add(
            EmailIntakePreview(
                import_id=result.id,
                message_id=row.id,
                part_id=selected.id if selected else None,
                source_kind=source_kind,
                reviewed_content=content if source_kind == "reviewed_csv" else None,
                review_note=data.review_note.strip() if data.review_note else None,
            )
        )
        audit.append_event(
            db,
            principal,
            lambda: now,
            entity_kind="email_intake",
            entity_id=str(row.id),
            event_type="email_intake.previewed",
            before_values={},
            after_values={
                "import_id": result.id,
                "part_id": selected.id if selected else None,
                "source_kind": source_kind,
                "sha256": hashlib.sha256(content).hexdigest(),
            },
            operations_team_id=row.operations_team_id,
            reason=data.review_note,
        )
        db.flush()
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def extraction(db: Session, principal: Principal, message_id: UUID) -> ExtractionOut:
    """Use the same source visibility policy as detail/download; extraction is read-only."""
    row = message(db, principal, message_id)
    parts = db.scalars(
        select(EmailIntakePart)
        .where(EmailIntakePart.message_id == row.id)
        .order_by(EmailIntakePart.position)
    )
    candidates = []
    issues = list(row.issues)
    for item in parts:
        if len(candidates) >= 100:
            issues.append(
                "Further source items require manual review; all original parts are retained."
            )
            break
        found = extractor.extract_part(item)
        if len(candidates) + len(found) > 100:
            issues.append(
                "Candidate limit reached; review all remaining rows in the original source."
            )
        for candidate in found[: 100 - len(candidates)]:
            add_matches(db, principal, candidate)
            candidates.append(candidate)
    return ExtractionOut(
        message_id=row.id,
        source_sha256=row.sha256,
        extraction_version=extractor.VERSION,
        candidates=candidates,
        issues=issues,
    )


def candidate_preview(
    db: Session, principal: Principal, message_id: UUID, data: CandidatePreviewIn, now: datetime
) -> CandidatePreviewOut:
    """Human-reviewed request candidates enter the real import preview/confirm workflow.

    Source bytes remain immutable. Reviewed CSV, source anchors, review note and
    import rows are retained atomically; no Case or payment is created here.
    """
    try:
        source = extraction(db, principal, message_id)
        if (
            data.extraction_version != source.extraction_version
            or data.source_sha256 != source.source_sha256
        ):
            raise ApiError(
                409,
                "EXTRACTION_CHANGED",
                "Reload the source and review its current interpretation.",
            )
        candidates = {candidate.id: candidate for candidate in source.candidates}
        if any(row.candidate_id not in candidates for row in data.rows):
            raise ApiError(
                422,
                "CANDIDATE_NOT_FOUND",
                "Select candidates from this source's current extraction.",
            )
        records: list[RawRecord] = []
        reviewed = io.StringIO(newline="")
        writer = csv.writer(reviewed)
        writer.writerow([HEADER_OF[name] for name in FIELDS])
        selected_parts = set()
        issues: list[str] = []
        for number, selected in enumerate(data.rows, start=2):
            candidate = candidates[selected.candidate_id]
            selected_parts.add(candidate.part_id)
            # Stable anchors retain the original candidate and exact field locations;
            # import rows retain the user's corrected literals separately from the source.
            cells = {
                name: RawCell(value, ref=f"email:{message_id}/candidate:{candidate.id}/{name}")
                for name, value in selected.values.items()
            }
            records.append(RawRecord(number, f"Email candidate {number - 1}", cells))
            writer.writerow([selected.values.get(name) for name in FIELDS])
            if candidate.classification != "expected_request":
                issues.append(
                    f"Candidate {number - 1} was explicitly reclassified as a request; "
                    "verify the evidence."
                )
        content = reviewed.getvalue().encode("utf-8")
        if len(content) > MAX_FILE_BYTES:
            raise imports.too_large()
        batch = imports.preview_records_in_transaction(
            db,
            principal,
            records,
            source_name="Reviewed email request candidates",
            source_sha256=hashlib.sha256(content).hexdigest(),
            now=now,
        )
        # Existing imports still normalizes identifiers. Report what it actually did,
        # including uppercasing, rather than claiming the extraction's raw spelling survived.
        for row in batch.rows:
            for normalization in row.normalizations:
                if normalization.field == "payment_reference":
                    issues.append(
                        f"Preview row {row.row_number}: Payment Reference — {normalization.reason}"
                    )
        selected_part = next(iter(selected_parts)) if len(selected_parts) == 1 else None
        note = (
            f"Extraction {extractor.VERSION}; reviewed classification: expected_request.\n"
            f"{data.review_note.strip()}"
        )
        db.add(
            EmailIntakePreview(
                import_id=batch.id,
                message_id=message_id,
                part_id=selected_part,
                source_kind="reviewed_csv",
                reviewed_content=content,
                review_note=note,
            )
        )
        audit.append_event(
            db,
            principal,
            lambda: now,
            entity_kind="email_intake",
            entity_id=str(message_id),
            event_type="email_intake.previewed",
            before_values={},
            after_values={
                "import_id": batch.id,
                "part_id": selected_part,
                "source_kind": "reviewed_csv",
                "sha256": hashlib.sha256(content).hexdigest(),
            },
            operations_team_id=principal.operations_team_id,
            reason=note,
        )
        db.flush()
        db.commit()
        return CandidatePreviewOut(
            batch=batch,
            extraction_version=extractor.VERSION,
            candidate_ids=[row.candidate_id for row in data.rows],
            issues=issues,
        )
    except Exception:
        db.rollback()
        raise
