"""Actual-payment evidence preview and confirmation (Phase 3 package 03).

Preview interprets rows, classifies each against existing evidence and suggests
Cases from explicit identifiers. It writes only the preview. Confirmation writes
the existing actual-payment evidence tables in one transaction:

* new: a new canonical payment (`imported`);
* repeat: the existing payment is reused and the attempt retained (`duplicate`),
  so a renamed or re-sent file never adds money;
* source_conflict: the changed evidence is retained against the same payment
  (`conflict`), which makes that payment unusable for allocation until a source
  correction is adjudicated (package 01/02);
* possible_duplicate: only with an explicit keep_separate decision.

Intake never sets Paid or allocates money. Material source changes recheck currently
dependent completed Cases in the same transaction.
"""

import csv
import hashlib
import io
import json
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.deadlines import SYDNEY
from app.core.errors import ApiError
from app.modules.allocations.locking import begin_write, lock_keys
from app.modules.allocations.sources import read_source
from app.modules.audit.service import append_event
from app.modules.cases import queries as case_queries
from app.modules.cases.models import Case
from app.modules.email_intake import service as email_intake
from app.modules.imports import csv_reader, xlsx_reader
from app.modules.imports.models import CaseImportReference
from app.modules.imports.template import (
    MAX_FILE_BYTES,
    FileProblem,
    RawCell,
    RawRecord,
    TooManyRecords,
)
from app.modules.payment_intake import template
from app.modules.payment_intake.models import (
    CONFIRMED,
    PREVIEWED,
    ROW_STATUSES,
    PaymentIntakeBatch,
    PaymentIntakeRow,
)
from app.modules.payment_intake.schemas import (
    CaseMatchOut,
    EmailPreviewIn,
    FilePreviewIn,
    FileUploadIn,
    PaymentConfirmIn,
    PaymentPreviewOut,
    PaymentRowOut,
)
from app.modules.payments.assessment_refresh import commit_with_refresh
from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    PaymentSourceReview,
)
from app.modules.payments.source_views import effective_payment
from app.security.policies import require_operations
from app.security.principal import Principal

PREVIEW_LIFETIME = timedelta(hours=24)
MAX_ROWS = 500
SELECTABLE = {"new", "repeat", "source_conflict", "possible_duplicate"}


def _digest(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode()).hexdigest()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "The requested payment preview was not found.")


def _paid_at(payment_date: str) -> datetime:
    """A pure calendar date is kept as its Sydney start of day; the date itself is
    stored separately so it never shifts with the viewer's timezone (R33)."""
    return datetime.combine(date.fromisoformat(payment_date), time.min, SYDNEY).astimezone(UTC)


def _sydney_day(value: datetime | None) -> str | None:
    return None if value is None else _aware(value).astimezone(SYDNEY).date().isoformat()


# ---------------- identity and classification ----------------


def _identity(row: template.PaymentRow, seed: str) -> tuple[str, bool]:
    transaction = row.values.get("transaction_id")
    if transaction:
        # New intake shares the legacy importer's plain transaction key.
        # _classify also resolves already-recorded txn: keys without duplicating them.
        return transaction, True
    return f"{seed}:{row.provenance.get('anchor', row.number)}", False


def _existing_content(payment: ActualPayment) -> dict[str, str | None]:
    """Business content of a stored payment, for comparison with a new row."""
    payload = payment.source_payload or {}
    if "business" in payload:
        return payload["business"]
    # Evidence imported before this module stores fewer fields: compare those.
    amount = payment.amount
    return {
        "payment_reference": payment.payment_reference,
        "amount": format(Decimal(amount), "f") if amount is not None else None,
        "currency": payment.currency,
        "payment_date": _sydney_day(payment.paid_at),
        "amount_basis": payment.amount_basis,
    }


def _same(existing: dict, new: dict) -> bool:
    # A newly supplied PS code is material evidence even for an older delivery
    # that predates this optional column. Never discard it as an exact repeat.
    if existing.get("ps_code") != new.get("ps_code"):
        return False
    for key, value in existing.items():
        if key not in new:
            continue
        if key == "amount" and value is not None and new[key] is not None:
            if Decimal(value) != Decimal(new[key]):
                return False
        elif value != new[key]:
            return False
    return True


def _similar_payments(db: Session, team_id: UUID, row: PaymentIntakeRow) -> list[ActualPayment]:
    """Same currency, amount and Sydney payment day; same zID when both are known."""
    values = row.values
    if not values.get("payment_date") or not values.get("amount"):
        return []
    start = _paid_at(values["payment_date"])
    found = []
    for payment in db.scalars(
        select(ActualPayment).where(
            ActualPayment.operations_team_id == team_id,
            or_(
                and_(
                    ActualPayment.currency == values.get("currency"),
                    ActualPayment.paid_at >= start,
                    ActualPayment.paid_at < start + timedelta(days=1, hours=2),
                ),
                ActualPayment.id.in_(
                    select(PaymentSourceReview.payment_id).where(
                        PaymentSourceReview.status == "approved"
                    )
                ),
            ),
        )
    ):
        payment = effective_payment(db, payment)
        if payment.currency != values.get("currency"):
            continue
        if _sydney_day(payment.paid_at) != values["payment_date"] or payment.amount is None:
            continue
        if Decimal(payment.amount) != Decimal(values["amount"]):
            continue
        stored_zid = (payment.source_payload or {}).get("business", {}).get("recipient_zid")
        if values.get("recipient_zid") and stored_zid and stored_zid != values["recipient_zid"]:
            continue
        found.append(payment)
    return found


def _classify(db: Session, batch: PaymentIntakeBatch, rows: list[PaymentIntakeRow]) -> None:
    team_id = batch.operations_team_id
    seen_identity: dict[str, int] = {}
    seen_similar: dict[tuple, int] = {}
    for row in rows:
        row.match_payment_id = None
        row.similar_payment_ids, row.similar_row_numbers = [], []
        if row.errors:
            row.status = "invalid"
            continue
        if row.external_row_id in seen_identity:
            row.status = "invalid"
            row.errors = {
                "transaction_id": "This Transaction ID appears more than once in the source "
                f"(row {seen_identity[row.external_row_id]})."
            }
            continue
        seen_identity[row.external_row_id or ""] = row.row_number
        identities = {row.external_row_id}
        if row.reliable_identity and row.values.get("transaction_id"):
            identities.update({row.values["transaction_id"], f"txn:{row.values['transaction_id']}"})
        matches = list(
            db.scalars(
                select(ActualPayment).where(
                    ActualPayment.operations_team_id == team_id,
                    ActualPayment.source_name == batch.source_name,
                    ActualPayment.source_reference == batch.source_context,
                    ActualPayment.external_row_id.in_(identities),
                )
            )
        )
        if len(matches) > 1:
            row.status = "invalid"
            row.errors = {
                "transaction_id": "Both legacy and current identities exist. "
                "Resolve their identity before importing."
            }
            continue
        existing = effective_payment(db, matches[0]) if matches else None
        content = template.business_content(row.values, batch.amount_basis)
        if existing is not None:
            row.match_payment_id = existing.id
            # Retain the actual canonical key, including legacy unprefixed IDs.
            row.external_row_id = existing.external_row_id
            same = _same(_existing_content(existing), content) and (
                existing.amount_basis == batch.amount_basis
            )
            row.status = "repeat" if same else "source_conflict"
            continue
        row.status = "new"
        if not row.reliable_identity:
            key = (
                row.values.get("recipient_zid"),
                row.values.get("currency"),
                str(Decimal(row.values["amount"])) if row.values.get("amount") else None,
                row.values.get("payment_date"),
            )
            similar = _similar_payments(db, team_id, row)
            if similar or key in seen_similar:
                row.status = "possible_duplicate"
                row.similar_payment_ids = [str(payment.id) for payment in similar]
                if key in seen_similar:
                    row.similar_row_numbers = [seen_similar[key]]
            seen_similar.setdefault(key, row.row_number)


def _classification_token(db: Session, row: PaymentIntakeRow) -> str:
    ids = set(row.similar_payment_ids)
    if row.match_payment_id is not None:
        ids.add(str(row.match_payment_id))
    evidence = []
    for payment_id in sorted(ids):
        payment = db.get(ActualPayment, UUID(payment_id))
        if payment is not None:
            source = read_source(db, payment)
            evidence.append((payment_id, source.semantic_token, source.usable))
    return _digest(
        {
            "status": row.status,
            "identity": row.external_row_id,
            "evidence": evidence,
            "rows": sorted(row.similar_row_numbers),
            "case_matches": sorted(row.case_matches, key=lambda item: item["case_id"]),
        }
    )


def _case_matches(db: Session, principal: Principal, team_id: UUID, values: dict) -> list[dict]:
    """Cases named by explicit identifiers only; amount or person never identifies one."""
    reference, internal = values.get("payment_reference"), values.get("internal_payment_id")
    found: dict[int, dict] = {}
    visible = case_queries.can_view_deprecated(principal)

    def entry(case: Case) -> dict:
        return found.setdefault(
            case.id,
            {"case_id": case.id, "payment_id": case.payment_id, "evidence": [], "conflicts": []},
        )

    if reference:
        for case, stored in db.execute(
            select(Case, CaseImportReference.payment_reference)
            .join(CaseImportReference, CaseImportReference.case_id == Case.id)
            .where(
                Case.operations_team_id == team_id,
                func.lower(CaseImportReference.payment_reference) == reference.lower(),
            )
        ):
            if case.deprecated_at is not None and not visible:
                continue
            if stored == reference:
                entry(case)["evidence"].append(f"Exact external Payment Reference: {stored}")
            else:
                entry(case)["conflicts"].append(
                    f"External Payment Reference differs from {stored} only by letter case."
                )
    if internal:
        case = db.scalar(
            select(Case).where(
                Case.operations_team_id == team_id,
                func.lower(Case.payment_id) == internal.lower(),
            )
        )
        if case is not None and (case.deprecated_at is None or visible):
            entry(case)["evidence"].append(f"Labelled internal Payment ID: {case.payment_id}")
    if len(found) > 1:
        for item in found.values():
            item["conflicts"].append("The identifiers point to different Cases.")
    for item in found.values():
        case = db.get(Case, item["case_id"])
        for name in ("business_reference", "chartfield", "ps_code"):
            supplied, stored = values.get(name), getattr(case, name) if case else None
            if supplied and stored and supplied != stored:
                item["conflicts"].append(f"{name}: source {supplied}; Case {stored}.")
    return sorted(found.values(), key=lambda item: item["case_id"])


# ---------------- preview ----------------


def _store(
    db: Session,
    principal: Principal,
    context,
    parsed: list[template.PaymentRow],
    *,
    file_name: str,
    file_format: str,
    source_sha256: str,
    seed: str,
    now: datetime,
    email_message_id: UUID | None = None,
    review_note: str | None = None,
) -> PaymentIntakeBatch:
    team_id = require_operations(principal)
    if not parsed:
        raise ApiError(422, "PAYMENT_FILE_INVALID", "The source has no payment rows.")
    if len(parsed) > MAX_ROWS:
        raise ApiError(413, "PAYMENT_FILE_TOO_LARGE", f"Preview at most {MAX_ROWS} rows.")
    batch = PaymentIntakeBatch(
        id=uuid4(),
        operations_team_id=team_id,
        source_name=context.source_name,
        source_context=context.source_context,
        source_kind=context.source_kind,
        amount_basis=context.amount_basis,
        currency=context.currency,
        period_start=context.period_start,
        period_end=context.period_end,
        cutoff_at=context.cutoff_at.astimezone(UTC) if context.cutoff_at else None,
        coverage_status=context.coverage_status,
        file_name=file_name,
        file_format=file_format,
        source_sha256=source_sha256,
        email_message_id=email_message_id,
        review_note=review_note,
        status=PREVIEWED,
        row_count=len(parsed),
        created_by_user_id=principal.user_id,
        created_at=now,
        expires_at=now + PREVIEW_LIFETIME,
    )
    db.add(batch)
    db.flush()
    rows = []
    for parsed_row in parsed:
        external, reliable = _identity(parsed_row, seed)
        if len(external) > 200:
            parsed_row.errors.setdefault("transaction_id", "The Transaction ID is too long.")
        content = template.business_content(parsed_row.values, context.amount_basis)
        rows.append(
            PaymentIntakeRow(
                id=uuid4(),
                batch_id=batch.id,
                row_number=parsed_row.number,
                location=parsed_row.location[:100],
                original=parsed_row.original,
                values=parsed_row.values,
                normalizations=parsed_row.normalizations,
                errors=parsed_row.errors,
                issues=parsed_row.issues,
                provenance=parsed_row.provenance,
                status="invalid",
                external_row_id=external[:200],
                reliable_identity=reliable,
                content_sha256=None if parsed_row.errors else _digest(content),
                similar_payment_ids=[],
                similar_row_numbers=[],
                case_matches=(
                    []
                    if parsed_row.errors
                    else _case_matches(db, principal, team_id, parsed_row.values)
                ),
            )
        )
    _classify(db, batch, rows)
    for row in rows:
        row.provenance = {
            **row.provenance,
            "reviewed_classification": _classification_token(db, row),
        }
    db.add_all(rows)
    db.flush()
    return batch


def _read(data: FileUploadIn) -> list[RawRecord]:
    try:
        content = data.content()
    except ValueError as error:
        raise ApiError(422, "PAYMENT_FILE_INVALID", str(error)) from None
    if len(content) > MAX_FILE_BYTES:
        raise ApiError(413, "PAYMENT_FILE_TOO_LARGE", "Upload at most 1 MiB.")
    try:
        if data.file_format == "csv":
            return csv_reader.read(
                content, header_map=template.map_payment_header, max_records=MAX_ROWS
            )
        return xlsx_reader.read(
            content,
            header_map=template.map_payment_header,
            data_sheet=template.DATA_SHEET,
            preserve_number_literals=True,
            max_records=MAX_ROWS,
        )
    except FileProblem as problem:
        raise ApiError(
            422, "PAYMENT_FILE_INVALID", problem.message, fields=problem.fields
        ) from None
    except TooManyRecords:
        raise ApiError(413, "PAYMENT_FILE_TOO_LARGE", f"Preview at most {MAX_ROWS} rows.") from None


def preview_file(
    db: Session, principal: Principal, data: FilePreviewIn, *, now: datetime
) -> PaymentPreviewOut:
    require_operations(principal)
    records = _read(data)
    content = data.content()
    digest = hashlib.sha256(content).hexdigest()
    parsed = [template.interpret(record, default_currency=data.currency) for record in records]
    for row in parsed:
        row.provenance = {
            "file_name": data.file_name,
            "location": row.location,
            "anchor": row.number,
        }
    try:
        batch = _store(
            db,
            principal,
            data,
            parsed,
            file_name=data.file_name.replace("\\", "/").rsplit("/", 1)[-1][:255],
            file_format=data.file_format,
            source_sha256=digest,
            # Without a Transaction ID only these exact bytes identify a row (default 2).
            seed=f"file:{digest[:32]}:row",
            now=now,
        )
        result = preview_out(db, batch, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def preview_email(
    db: Session, principal: Principal, message_id: UUID, data: EmailPreviewIn, *, now: datetime
) -> PaymentPreviewOut:
    """Reviewed actual_payment candidates from package 01's extraction (R02, R04).

    Only candidates classified as actual payment evidence are accepted: a request,
    forecast or correspondence never becomes proof of payment here. Unsupported
    material keeps its manual route (a reviewed file upload).
    """
    require_operations(principal)
    try:
        source = email_intake.extraction(db, principal, message_id)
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
        parsed = []
        for number, selected in enumerate(data.rows, start=1):
            candidate = candidates.get(selected.candidate_id)
            if candidate is None:
                raise ApiError(
                    422, "CANDIDATE_NOT_FOUND", "Select candidates from this source's extraction."
                )
            if candidate.classification != "actual_payment":
                raise ApiError(
                    422,
                    "CANDIDATE_NOT_PAYMENT_EVIDENCE",
                    "Only candidates classified as actual payment evidence can be previewed "
                    "as payments; a request or forecast is not proof of payment.",
                    fields={f"rows.{number - 1}.candidate_id": candidate.classification},
                )
            record = RawRecord(
                number=number,
                location=f"Email candidate {number}",
                cells={
                    name: RawCell(value, ref=f"email:{message_id}/candidate:{candidate.id}/{name}")
                    for name, value in selected.values.items()
                },
            )
            row = template.interpret(record, default_currency=data.currency)
            row.provenance = {
                "email_message_id": str(message_id),
                "candidate_id": candidate.id,
                "part_id": str(candidate.part_id),
                "anchor": candidate.id,
                "fields": {
                    name: [field.source.model_dump(mode="json") for field in fields]
                    for name, fields in candidate.fields.items()
                },
            }
            parsed.append(row)
        batch = _store(
            db,
            principal,
            data,
            parsed,
            file_name="Reviewed email payment evidence",
            file_format="email",
            source_sha256=source.source_sha256,
            seed=f"email:{source.source_sha256[:32]}",
            now=now,
            email_message_id=message_id,
            review_note=data.review_note,
        )
        result = preview_out(db, batch, now)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


# ---------------- read ----------------


def _load(db: Session, principal: Principal, batch_id: UUID) -> PaymentIntakeBatch:
    batch = db.scalar(
        select(PaymentIntakeBatch).where(
            PaymentIntakeBatch.id == batch_id,
            PaymentIntakeBatch.operations_team_id == require_operations(principal),
        )
    )
    if batch is None:
        raise _not_found()
    return batch


def _rows(db: Session, batch_id: UUID) -> list[PaymentIntakeRow]:
    return list(
        db.scalars(
            select(PaymentIntakeRow)
            .where(PaymentIntakeRow.batch_id == batch_id)
            .order_by(PaymentIntakeRow.row_number)
        )
    )


def preview_out(db: Session, batch: PaymentIntakeBatch, now: datetime) -> PaymentPreviewOut:
    rows = _rows(db, batch.id)
    counts: dict[str, int] = {status: 0 for status in ROW_STATUSES}
    out_rows = []
    for row in rows:
        counts[row.status] += 1
        out_rows.append(
            PaymentRowOut(
                row_id=row.id,
                row_number=row.row_number,
                location=row.location,
                status=row.status,  # type: ignore[arg-type]
                selectable=row.status in SELECTABLE,
                selected_by_default=row.status in {"new", "repeat"} and not row.issues,
                requires_decision=row.status == "possible_duplicate",
                original=row.original,
                values=row.values,
                normalizations=row.normalizations,
                errors=row.errors,
                issues=row.issues,
                provenance=row.provenance,
                external_row_id=row.external_row_id,
                reliable_identity=row.reliable_identity,
                match_payment_id=row.match_payment_id,
                similar_payment_ids=[UUID(value) for value in row.similar_payment_ids],
                similar_row_numbers=row.similar_row_numbers,
                case_matches=[CaseMatchOut(**item) for item in row.case_matches],
                decision=row.decision,
                actual_payment_id=row.actual_payment_id,
            )
        )
    status = batch.status
    if status == PREVIEWED and now >= _aware(batch.expires_at):
        status = "expired"
    return PaymentPreviewOut(
        id=batch.id,
        status=status,  # type: ignore[arg-type]
        source_name=batch.source_name,
        source_context=batch.source_context,
        source_kind=batch.source_kind,
        amount_basis=batch.amount_basis,  # type: ignore[arg-type]
        currency=batch.currency,
        period_start=batch.period_start,
        period_end=batch.period_end,
        cutoff_at=batch.cutoff_at,
        coverage_status=batch.coverage_status,  # type: ignore[arg-type]
        file_name=batch.file_name,
        file_format=batch.file_format,
        source_sha256=batch.source_sha256,
        email_message_id=batch.email_message_id,
        review_note=batch.review_note,
        row_count=batch.row_count,
        counts=counts,
        rows=out_rows,
        created_by_user_id=batch.created_by_user_id,
        created_at=batch.created_at,
        expires_at=batch.expires_at,
        confirmed_by_user_id=batch.confirmed_by_user_id,
        confirmed_at=batch.confirmed_at,
        import_id=batch.import_id,
    )


def read_preview(
    db: Session, principal: Principal, batch_id: UUID, *, now: datetime
) -> PaymentPreviewOut:
    result = preview_out(db, _load(db, principal, batch_id), now)
    db.commit()
    return result


# ---------------- confirmation ----------------


def _submitted(batch: PaymentIntakeBatch, row: PaymentIntakeRow) -> dict:
    """The evidence row as stored. The first five keys follow the existing import
    format, which the allocation source token reads; the rest keeps every field."""
    values = row.values
    return {
        "external_row_id": row.external_row_id,
        "payment_reference": values.get("payment_reference"),
        "amount": values.get("amount"),
        "currency": values.get("currency"),
        "paid_at": _paid_at(values["payment_date"]).isoformat(),
        "payment_date": values["payment_date"],
        "business": template.business_content(values, batch.amount_basis),
        "provenance": {
            **row.provenance,
            "intake_batch_id": str(batch.id),
            "intake_row_id": str(row.id),
        },
    }


def confirm(
    db: Session, principal: Principal, batch_id: UUID, data: PaymentConfirmIn, *, now: datetime
) -> PaymentPreviewOut:
    team_id = require_operations(principal)
    selected, keep = set(data.selected_row_ids), set(data.keep_separate_row_ids)
    request_hash = _digest(
        {"selected": sorted(map(str, selected)), "keep_separate": sorted(map(str, keep))}
    )
    try:
        batch = _load(db, principal, batch_id)
        # Same lock namespace as every other writer of this source's evidence.
        begin_write(db)
        lock_keys(db, [f"actual-payment:{team_id}:{batch.source_name}"])
        batch = db.scalar(
            select(PaymentIntakeBatch)
            .where(PaymentIntakeBatch.id == batch_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if batch is None:
            raise _not_found()
        if batch.status == CONFIRMED:
            if batch.confirmation_sha256 != request_hash:
                raise ApiError(
                    409,
                    "PAYMENT_PREVIEW_CONFIRMED",
                    "This preview was already confirmed with different choices.",
                )
            result = preview_out(db, batch, now)
            commit_with_refresh(db)
            return result
        if now >= _aware(batch.expires_at):
            raise ApiError(409, "PAYMENT_PREVIEW_EXPIRED", "Preview the source again.")
        rows = _rows(db, batch.id)
        by_id = {row.id: row for row in rows}
        if not selected or not selected <= set(by_id):
            raise ApiError(422, "PAYMENT_SELECTION_INVALID", "Select rows of this preview.")
        if not keep <= selected:
            raise ApiError(
                422, "PAYMENT_SELECTION_INVALID", "keep_separate rows must also be selected."
            )

        def classification(row: PaymentIntakeRow) -> tuple:
            return (
                row.status,
                row.match_payment_id,
                tuple(sorted(row.similar_payment_ids)),
                tuple(sorted(row.similar_row_numbers)),
                row.external_row_id,
            )

        before = {row.id: classification(row) for row in rows}
        _classify(db, batch, rows)
        for row in rows:
            if row.id in selected:
                row.case_matches = _case_matches(db, principal, team_id, row.values)
        if any(
            classification(by_id[row_id]) != before[row_id]
            or by_id[row_id].provenance.get("reviewed_classification")
            != _classification_token(db, by_id[row_id])
            for row_id in selected
        ):
            raise ApiError(
                409,
                "PAYMENT_PREVIEW_STALE",
                "Payment evidence changed since the preview. Preview the source again.",
            )
        for row_id in selected:
            row = by_id[row_id]
            if row.status not in SELECTABLE:
                raise ApiError(
                    422, "PAYMENT_SELECTION_INVALID", f"{row.location} cannot be imported."
                )
            if row.status == "possible_duplicate" and row_id not in keep:
                raise ApiError(
                    422,
                    "PAYMENT_DUPLICATE_DECISION_REQUIRED",
                    f"{row.location} may duplicate existing evidence; confirm it is a "
                    "separate payment or leave it out.",
                )
            if row_id in keep and row.status != "possible_duplicate":
                raise ApiError(
                    422, "PAYMENT_SELECTION_INVALID", "Only possible duplicates need keep_separate."
                )

        def context_sources() -> dict[UUID, str]:
            return {
                payment.id: read_source(db, payment).semantic_token
                for payment in db.scalars(
                    select(ActualPayment).where(
                        ActualPayment.operations_team_id == team_id,
                        ActualPayment.source_name == batch.source_name,
                        ActualPayment.source_reference == batch.source_context,
                    )
                )
            }

        source_tokens_before = context_sources()
        evidence = ActualPaymentImport(
            operations_team_id=team_id,
            source_name=batch.source_name,
            source_reference=batch.source_context,
            source_kind=batch.source_kind,
            amount_basis=batch.amount_basis,
            currency=batch.currency,
            period_start=batch.period_start,
            period_end=batch.period_end,
            cutoff_at=batch.cutoff_at,
            coverage_status=batch.coverage_status,
            idempotency_key=f"payment-intake:{batch.id}",
            request_sha256=request_hash,
            created_by_user_id=principal.user_id,
            created_at=now,
        )
        db.add(evidence)
        db.flush()
        outcomes = {"imported": 0, "duplicate": 0, "conflict": 0}
        matched_cases: set[int] = set()
        for position, row in enumerate(
            sorted((by_id[row_id] for row_id in selected), key=lambda r: r.row_number), start=1
        ):
            submitted = _submitted(batch, row)
            if row.status == "repeat" and row.match_payment_id is not None:
                canonical = db.get(ActualPayment, row.match_payment_id)
                if canonical is not None:
                    submitted = {
                        **effective_payment(db, canonical).source_payload,
                        "provenance": submitted["provenance"],
                    }
            if row.status in {"new", "possible_duplicate"}:
                payment = ActualPayment(
                    operations_team_id=team_id,
                    source_name=batch.source_name,
                    source_reference=batch.source_context,
                    external_row_id=row.external_row_id,
                    payment_reference=row.values.get("payment_reference"),
                    amount=row.values.get("amount"),
                    amount_basis=batch.amount_basis,
                    currency=row.values.get("currency"),
                    paid_at=_paid_at(row.values["payment_date"]),
                    source_payload=submitted,
                    content_sha256=_digest(submitted),
                    first_import_id=evidence.id,
                    created_by_user_id=principal.user_id,
                    created_at=now,
                )
                db.add(payment)
                db.flush()
                payment_id, outcome = payment.id, "imported"
            else:
                payment_id = row.match_payment_id
                outcome = "duplicate" if row.status == "repeat" else "conflict"
            outcomes[outcome] += 1
            if outcome == "imported":
                matched_cases.update(item["case_id"] for item in row.case_matches)
            elif outcome == "conflict" and payment_id is not None:
                canonical = db.get(ActualPayment, payment_id)
                original_values = (
                    dict(canonical.source_payload.get("business") or {}) if canonical else {}
                )
                if canonical and not original_values:
                    kind = canonical.source_payload.get("payment_reference_type")
                    original_values[
                        "internal_payment_id"
                        if kind == "internal_payment_id"
                        else "payment_reference"
                    ] = canonical.payment_reference
                original_matches = {
                    item["case_id"]
                    for item in _case_matches(db, principal, team_id, original_values)
                }
                matched_cases.update(
                    item["case_id"]
                    for item in row.case_matches
                    if item["case_id"] not in original_matches
                )
            db.add(
                ActualPaymentImportRow(
                    import_id=evidence.id,
                    row_number=position,
                    external_row_id=row.external_row_id,
                    outcome=outcome,
                    submitted_payload=submitted,
                    submitted_sha256=_digest(submitted),
                    actual_payment_id=payment_id,
                )
            )
            row.actual_payment_id = payment_id
            row.decision = "keep_separate" if row.id in keep else outcome
        batch.status = CONFIRMED
        batch.confirmed_by_user_id = principal.user_id
        batch.confirmed_at = now
        batch.confirmation_sha256 = request_hash
        batch.import_id = evidence.id
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="payment_import",
            entity_id=str(evidence.id),
            event_type="payment_import.created",
            before_values={},
            after_values={
                "source_name": batch.source_name,
                "source_reference": batch.source_context,
                "coverage_status": batch.coverage_status,
                "row_count": len(selected),
                "imported_count": outcomes["imported"],
                "duplicate_count": outcomes["duplicate"],
                "conflict_count": outcomes["conflict"],
            },
            operations_team_id=team_id,
            reason=f"Confirmed payment preview {batch.id} ({batch.file_format}).",
        )
        from app.modules.cases.financial import payment_dependents, payment_impact

        source_tokens_after = context_sources()
        changed_payments = {
            payment_id
            for payment_id, token in source_tokens_after.items()
            if source_tokens_before.get(payment_id) != token
        }
        from app.modules.allocations.store import invalidate_stale_proposals

        invalidate_stale_proposals(db, principal, changed_payments, now)
        affected = matched_cases | payment_dependents(db, principal, changed_payments)
        payment_impact(
            db,
            principal,
            affected,
            now,
            "Material payment source or coverage evidence changed; recheck the conclusion.",
        )
        from app.modules.payments.assessment_refresh import queue_source_refresh

        queue_source_refresh(db, principal, batch.source_name, batch.source_context, now)
        result = preview_out(db, batch, now)
        commit_with_refresh(db)
        return result
    except Exception:
        db.rollback()
        raise


def template_csv() -> bytes:
    """An empty CSV template with the header row."""
    out = io.StringIO()
    csv.writer(out).writerow(list(template.HEADERS))
    return out.getvalue().encode("utf-8")
