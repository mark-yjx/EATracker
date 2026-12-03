"""Record actual payments and reconcile their evidence against a Case calculation.

Write commands own the audit event and transaction. Response projections read
retained rows without advancing lifecycle or approval state.
"""

import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any, cast
from uuid import UUID

from sqlalchemy import String, func, or_, select, text
from sqlalchemy import cast as sql_cast
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.allocations import store as allocation_store
from app.modules.allocations.locking import lock_payments
from app.modules.allocations.sources import read_source
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.audit.service import append_event
from app.modules.calculations import queries as calculation_queries
from app.modules.calculations.models import CalculationResult
from app.modules.calculations.schemas import iso_utc
from app.modules.cases import queries as case_queries
from app.modules.cases.models import Case
from app.modules.evidence.service import bind_evidence
from app.modules.imports.models import CaseImportReference
from app.modules.payments.assessment_refresh import commit_with_refresh
from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    CaseReconciliationRun,
    ReconciliationInvestigationEntry,
    ReconciliationPayment,
)
from app.modules.payments.projections import (
    latest_source,
    payment_identity_conflicts,
    referenced_payments,
    related_payments,
    source_identifiers,
)
from app.modules.payments.response_views import (
    _import_out,
    _investigation_record,
    _payment_out,
    _reconciliation_out,
)
from app.modules.payments.schemas import (
    ActualPaymentImportIn,
    ActualPaymentImportOut,
    ActualProjectionOut,
    ComparisonProjectionOut,
    CoverageProjectionOut,
    CoverageStatus,
    ExpectedBasis,
    ExpectedProjectionOut,
    FindingProjectionOut,
    ImportOutcome,
    InvestigationCreate,
    InvestigationRecordOut,
    InvestigationReview,
    MoneyOut,
    ReconciliationCreate,
    ReconciliationPermissionsOut,
    ReconciliationReadOut,
    ReconciliationRunOut,
    ReconciliationSnapshotOut,
    SourceKind,
    SourceRowProjectionOut,
)
from app.modules.payments.source_views import effective_payment, superseded_row
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

OPERATION = "actual_payment_import"
RECONCILIATION_OPERATION = "case_reconciliation"


def _canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _sha256(value: object) -> str:
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def _row_data(row, *, decimal_amount: Decimal | None = None) -> dict:
    amount = decimal_amount if decimal_amount is not None else row.amount
    return {
        "external_row_id": row.external_row_id,
        "payment_reference": row.payment_reference,
        "payment_reference_type": row.payment_reference_type,
        # Do not quantize: the source's exact value and scale are evidence.
        "amount": None if amount is None else format(amount, "f"),
        "currency": row.currency,
        "paid_at": None if row.paid_at is None else row.paid_at.astimezone(UTC).isoformat(),
    }


def import_actual_payments(
    db: Session,
    principal: Principal,
    payload: ActualPaymentImportIn,
    *,
    idempotency_key: str,
    now: datetime,
) -> ActualPaymentImportOut:
    """Retain source rows once and return the original receipt on an identical retry."""
    team_id = require_operations(principal)
    if not idempotency_key.strip() or len(idempotency_key) > 100:
        raise ApiError(422, "IDEMPOTENCY_KEY_INVALID", "Provide a valid Idempotency-Key.")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Import clock must return a timezone-aware timestamp.")
    now = now.astimezone(UTC)

    request_snapshot = payload.model_dump(mode="json")
    request_hash = _sha256(request_snapshot)
    try:
        # Serialize imports for this team/source in PostgreSQL so a simultaneous retry
        # cannot create two canonical records for one external source row.
        if db.get_bind().dialect.name == "postgresql":
            lock_key = f"actual-payment:{team_id}:{payload.source_name}"
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"),
                {"lock_key": lock_key},
            )
        existing_batch = db.scalar(
            select(ActualPaymentImport).where(
                ActualPaymentImport.operations_team_id == team_id,
                ActualPaymentImport.idempotency_key == idempotency_key,
            )
        )
        if existing_batch is not None:
            if existing_batch.request_sha256 != request_hash:
                raise ApiError(
                    409,
                    "IDEMPOTENCY_KEY_REUSED",
                    "This Idempotency-Key was already used for a different request.",
                )
            result = _import_out(db, principal, existing_batch)
            commit_with_refresh(db)
            return result

        # A repeated delivery changes neither the ledger nor its conclusions.
        # Coverage changes can affect rows omitted from this delivery, so capture
        # the entire declared source context before adding the immutable batch.
        context_query = select(ActualPayment).where(
            ActualPayment.operations_team_id == team_id,
            ActualPayment.source_name == payload.source_name,
            ActualPayment.source_reference == payload.source_reference,
        )
        source_tokens_before = {
            payment.id: read_source(db, payment).semantic_token
            for payment in db.scalars(context_query)
        }
        batch = ActualPaymentImport(
            operations_team_id=team_id,
            source_name=payload.source_name,
            source_reference=payload.source_reference,
            source_kind=payload.source_kind,
            amount_basis=payload.amount_basis,
            currency=payload.currency,
            period_start=payload.period_start,
            period_end=payload.period_end,
            cutoff_at=payload.cutoff_at.astimezone(UTC) if payload.cutoff_at else None,
            coverage_status=payload.coverage_status,
            idempotency_key=idempotency_key.strip(),
            request_sha256=request_hash,
            created_by_user_id=principal.user_id,
            created_at=now,
        )
        db.add(batch)
        db.flush()

        import_rows = []
        for row_number, row in enumerate(payload.rows, start=1):
            submitted = _row_data(row)
            digest = _sha256(submitted)
            prior = db.scalar(
                select(ActualPayment).where(
                    ActualPayment.operations_team_id == team_id,
                    ActualPayment.source_name == payload.source_name,
                    ActualPayment.source_reference == payload.source_reference,
                    ActualPayment.external_row_id == row.external_row_id,
                )
            )
            if prior is None:
                payment = ActualPayment(
                    operations_team_id=team_id,
                    source_name=payload.source_name,
                    source_reference=payload.source_reference,
                    external_row_id=row.external_row_id,
                    payment_reference=row.payment_reference,
                    amount=submitted["amount"],
                    amount_basis=payload.amount_basis,
                    currency=row.currency,
                    paid_at=row.paid_at.astimezone(UTC) if row.paid_at else None,
                    source_payload=submitted,
                    content_sha256=digest,
                    first_import_id=batch.id,
                    created_by_user_id=principal.user_id,
                    created_at=now,
                )
                db.add(payment)
                db.flush()
                outcome = cast(ImportOutcome, "imported")
            else:
                payment = prior
                current = effective_payment(db, prior)
                outcome = cast(
                    ImportOutcome,
                    "duplicate"
                    if current.content_sha256 == digest
                    and current.amount_basis == payload.amount_basis
                    else "conflict",
                )
            import_rows.append(
                ActualPaymentImportRow(
                    import_id=batch.id,
                    row_number=row_number,
                    external_row_id=row.external_row_id,
                    outcome=outcome,
                    submitted_payload=submitted,
                    submitted_sha256=digest,
                    actual_payment_id=payment.id,
                )
            )
        db.add_all(import_rows)
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="payment_import",
            entity_id=str(batch.id),
            event_type="payment_import.created",
            before_values={},
            after_values={
                "source_name": payload.source_name,
                "source_reference": payload.source_reference,
                "coverage_status": payload.coverage_status,
                "row_count": len(payload.rows),
                "imported_count": sum(row.outcome == "imported" for row in import_rows),
                "duplicate_count": sum(row.outcome == "duplicate" for row in import_rows),
                "conflict_count": sum(row.outcome == "conflict" for row in import_rows),
            },
            operations_team_id=team_id,
        )
        from app.modules.payments.workflow import financial_module

        lifecycle = financial_module()
        if lifecycle is not None:
            lifecycle.recheck_payments(
                db,
                principal,
                {
                    payment.id
                    for payment in db.scalars(context_query)
                    if source_tokens_before.get(payment.id)
                    != read_source(db, payment).semantic_token
                },
                now,
                "Payment source evidence changed.",
            )
        from app.modules.payments.assessment_refresh import queue_source_refresh

        queue_source_refresh(db, principal, batch.source_name, batch.source_reference, now)
        result = _import_out(db, principal, batch)
        commit_with_refresh(db)
        return result
    except Exception:
        db.rollback()
        raise


def get_import(db: Session, principal: Principal, import_id: UUID) -> ActualPaymentImportOut:
    team_id = require_operations(principal)
    batch = db.scalar(
        select(ActualPaymentImport).where(
            ActualPaymentImport.id == import_id,
            ActualPaymentImport.operations_team_id == team_id,
        )
    )
    if batch is None:
        raise ApiError(404, "NOT_FOUND", "The requested import was not found.")
    result = _import_out(db, principal, batch)
    db.commit()
    return result


def _basis_amount(result: CalculationResult, basis: ExpectedBasis) -> Decimal | None:
    value = getattr(result, basis)
    return value if isinstance(value, Decimal) else None


def _legacy_create_reconciliation(
    db: Session,
    principal: Principal,
    case_id: int,
    payload: Any,
    *,
    idempotency_key: str,
    now: datetime,
) -> ReconciliationRunOut:
    team_id = require_operations(principal)
    key = idempotency_key.strip()
    if not key or len(key) > 100:
        raise ApiError(422, "IDEMPOTENCY_KEY_INVALID", "Provide a valid Idempotency-Key.")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Reconciliation clock must return a timezone-aware timestamp.")
    now = now.astimezone(UTC)
    request_hash = _sha256(payload.model_dump(mode="json"))
    try:
        if db.get_bind().dialect.name == "postgresql":
            lock_key = f"case-reconciliation:{team_id}:{key}"
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"),
                {"lock_key": lock_key},
            )
        previous = db.scalar(
            select(CaseReconciliationRun).where(
                CaseReconciliationRun.operations_team_id == team_id,
                CaseReconciliationRun.idempotency_key == key,
            )
        )
        if previous is not None:
            if previous.request_sha256 != request_hash:
                raise ApiError(
                    409,
                    "IDEMPOTENCY_KEY_REUSED",
                    "This Idempotency-Key was already used for a different request.",
                )
            response = _reconciliation_out(db, previous)
            db.commit()
            return response

        case = case_queries.get_case(db, team_id, case_id, lock=True)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
        if case.version != payload.expected_case_version:
            raise ApiError(
                409,
                "CASE_VERSION_CONFLICT",
                "This case was changed. Review the latest version before reconciling.",
            )
        calculation = db.get(CalculationResult, payload.calculation_result_id)
        if calculation is None or calculation.case_id != case.id:
            raise ApiError(404, "NOT_FOUND", "The requested calculation was not found.")
        if calculation.case_version != case.version:
            raise ApiError(
                409,
                "CASE_VERSION_CONFLICT",
                "The selected calculation is based on an older case version.",
            )

        payments = (
            list(
                db.scalars(
                    select(ActualPayment).where(
                        ActualPayment.operations_team_id == team_id,
                        ActualPayment.id.in_(payload.actual_payment_ids),
                    )
                )
            )
            if payload.actual_payment_ids
            else []
        )
        if len(payments) != len(payload.actual_payment_ids):
            raise ApiError(404, "NOT_FOUND", "One or more actual payment rows were not found.")
        if payload.coverage_status == "complete":
            if not payments:
                raise ApiError(
                    422,
                    "COVERAGE_UNSUPPORTED",
                    "Coverage cannot be marked complete without source payment rows.",
                )
            source_coverage = set(
                db.scalars(
                    select(ActualPaymentImport.coverage_status).where(
                        ActualPaymentImport.id.in_(
                            {payment.first_import_id for payment in payments}
                        )
                    )
                )
            )
            if source_coverage != {"complete"}:
                raise ApiError(
                    422,
                    "COVERAGE_UNSUPPORTED",
                    "Complete coverage cannot exceed the selected source deliveries' coverage.",
                )

        already_allocated = (
            db.scalar(
                select(CaseReconciliationRun.case_id)
                .join(
                    ReconciliationPayment, ReconciliationPayment.run_id == CaseReconciliationRun.id
                )
                .where(
                    ReconciliationPayment.actual_payment_id.in_(payload.actual_payment_ids),
                    CaseReconciliationRun.case_id != case.id,
                )
                .limit(1)
            )
            if payload.actual_payment_ids
            else None
        )
        if already_allocated is not None:
            raise ApiError(
                409,
                "PAYMENT_ALREADY_ALLOCATED",
                "A selected payment row is already linked to another Case.",
            )

        expected_amount = _basis_amount(calculation, payload.expected_basis)
        expected_text = None if expected_amount is None else format(expected_amount, "f")
        actual_amount: Decimal | None = None
        actual_currency: str | None = None
        if payload.match_status in {"matched", "partial"} and payments:
            currencies = {payment.currency for payment in payments}
            source_amounts = [
                Decimal(payment.amount) if payment.amount is not None else None
                for payment in payments
            ]
            if (
                len(currencies) == 1
                and None not in currencies
                and all(amount is not None for amount in source_amounts)
            ):
                actual_currency = next(iter(currencies))
                actual_amount = (
                    source_amounts[0]
                    if payload.aggregation_method == "single"
                    else sum(
                        (amount for amount in source_amounts if amount is not None), Decimal(0)
                    )
                )
        actual_text = None if actual_amount is None else format(actual_amount, "f")
        variance = None
        if (
            payload.match_status == "matched"
            and payload.coverage_status == "complete"
            and expected_amount is not None
            and payload.expected_currency is not None
            and actual_amount is not None
            and actual_currency is not None
            and actual_currency.casefold() == payload.expected_currency.casefold()
        ):
            variance = format(actual_amount - expected_amount, "f")

        latest_version = (
            db.scalar(
                select(func.max(CaseReconciliationRun.run_version)).where(
                    CaseReconciliationRun.case_id == case.id
                )
            )
            or 0
        )
        run = CaseReconciliationRun(
            operations_team_id=team_id,
            case_id=case.id,
            run_version=latest_version + 1,
            case_version=case.version,
            calculation_result_id=calculation.id,
            calculation_version=calculation.calculation_version,
            rule_version=calculation.rule_version,
            expected_basis=payload.expected_basis,
            expected_currency=payload.expected_currency,
            expected_amount=expected_text,
            actual_amount=actual_text,
            actual_currency=actual_currency,
            variance_formula="actual_amount_minus_expected_amount-v1",
            variance=variance,
            match_status=payload.match_status,
            coverage_status=payload.coverage_status,
            aggregation_method=payload.aggregation_method,
            reason=payload.reason,
            idempotency_key=key,
            request_sha256=request_hash,
            created_by_user_id=principal.user_id,
            created_at=now,
        )
        db.add(run)
        db.flush()
        db.add_all(
            ReconciliationPayment(run_id=run.id, actual_payment_id=payment.id)
            for payment in payments
        )
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="reconciliation",
            entity_id=str(run.id),
            event_type="reconciliation.created",
            before_values={},
            after_values={
                "case_id": case.id,
                "run_version": run.run_version,
                "case_version": case.version,
                "calculation_result_id": calculation.id,
                "expected_basis": payload.expected_basis,
                "expected_amount": expected_text,
                "actual_amount": actual_text,
                "variance": variance,
                "match_status": payload.match_status,
                "coverage_status": payload.coverage_status,
                "aggregation_method": payload.aggregation_method,
                "actual_payment_ids": ",".join(str(payment.id) for payment in payments),
            },
            operations_team_id=team_id,
            reason=payload.reason,
        )
        response = _reconciliation_out(db, run)
        db.commit()
        return response
    except Exception:
        db.rollback()
        raise


def create_reconciliation(
    db: Session,
    principal: Principal,
    case_id: int,
    payload: ReconciliationCreate,
    *,
    idempotency_key: str,
    now: datetime,
    commit: bool = True,
) -> ReconciliationRunOut:
    """Create a server-matched, immutable Above EA supplement comparison."""
    team_id = require_operations(principal)
    key = idempotency_key.strip()
    if not key or len(key) > 100:
        raise ApiError(422, "IDEMPOTENCY_KEY_INVALID", "Provide a valid Idempotency-Key.")
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Reconciliation clock must return a timezone-aware timestamp.")
    now = now.astimezone(UTC)
    request_hash = _sha256({"case_id": case_id, **payload.model_dump(mode="json")})
    try:
        if db.get_bind().dialect.name == "postgresql":
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"),
                {"lock_key": f"case-reconciliation:{team_id}:{case_id}"},
            )
        prior = db.scalar(
            select(CaseReconciliationRun).where(
                CaseReconciliationRun.operations_team_id == team_id,
                CaseReconciliationRun.idempotency_key == key,
            )
        )
        if prior is not None:
            if prior.request_sha256 != request_hash:
                raise ApiError(409, "IDEMPOTENCY_KEY_REUSED", "The key was used for other content.")
            result = _reconciliation_out(db, prior)
            if commit:
                db.commit()
            return result

        # Read the Case optimistically, then acquire payment locks before the
        # Case row lock. Allocation writers use the same payment -> Case order;
        # taking the Case row first here could deadlock with proposal approval.
        case = case_queries.get_case(db, team_id, case_id)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
        if case.version != payload.expected_case_version:
            raise ApiError(
                409, "CASE_VERSION_CONFLICT", "The Case has changed; refresh before comparing."
            )
        calculation = db.scalar(
            select(CalculationResult).where(
                CalculationResult.id == payload.calculation_result_id,
                CalculationResult.case_id == case.id,
            )
        )
        if calculation is None:
            raise ApiError(404, "NOT_FOUND", "The calculation was not found for this Case.")
        if not _calculation_matches_case(calculation, case):
            raise ApiError(
                409, "CALCULATION_STALE", "The calculation inputs no longer match the saved Case."
            )
        source = db.scalar(
            select(ActualPaymentImport).where(
                ActualPaymentImport.id == payload.source_import_id,
                ActualPaymentImport.operations_team_id == team_id,
            )
        )
        if source is None:
            raise ApiError(404, "NOT_FOUND", "The payment source delivery was not found.")
        if source.coverage_status == "complete" and (
            source.period_start is None or source.period_end is None or source.cutoff_at is None
        ):
            raise ApiError(
                422, "COVERAGE_WINDOW_REQUIRED", "Complete coverage needs period and cutoff."
            )

        records = list(
            db.scalars(
                select(ActualPaymentImportRow)
                .where(ActualPaymentImportRow.import_id == source.id)
                .order_by(ActualPaymentImportRow.row_number)
            )
        )
        payment_ids = list(
            dict.fromkeys(
                record.actual_payment_id
                for record in records
                if record.actual_payment_id is not None
            )
        )
        # A Case may be paid in installments from different deliveries. The
        # comparison must cover its whole effective ledger, not only this batch.
        payment_ids = list(
            set(payment_ids)
            | {item.id for item in related_payments(db, principal, {case.id})}
            | {item.id for item in referenced_payments(db, case)}
        )
        payments = (
            list(
                db.scalars(
                    select(ActualPayment).where(
                        ActualPayment.operations_team_id == team_id,
                        ActualPayment.id.in_(payment_ids),
                    )
                )
            )
            if payment_ids
            else []
        )
        # Serialize the comparison with allocation writers so it records one
        # complete effective-ledger snapshot, never a partially changing balance.
        lock_payments(db, team_id, [(payment.id, payment.source_name) for payment in payments])
        case = case_queries.get_case(db, team_id, case_id, lock=True)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
        if case.version != payload.expected_case_version:
            raise ApiError(
                409, "CASE_VERSION_CONFLICT", "The Case changed while preparing the comparison."
            )
        if not _calculation_matches_case(calculation, case):
            raise ApiError(
                409, "CALCULATION_STALE", "The calculation inputs no longer match the saved Case."
            )
        if any(
            item.id not in payment_ids
            for item in (related_payments(db, principal, {case.id}) + referenced_payments(db, case))
        ):
            raise ApiError(
                409,
                "ALLOCATION_CONTEXT_CHANGED",
                "Related payments changed; refresh before comparing.",
            )
        payments = [effective_payment(db, payment) for payment in payments]
        by_id = {payment.id: payment for payment in payments}
        # Retain conflicting attempts from every relevant source, not only the
        # selected delivery. No later comparison can silently drop their identity.
        records = list(
            {
                record.id: record
                for record in records
                + list(
                    db.scalars(
                        select(ActualPaymentImportRow).where(
                            ActualPaymentImportRow.actual_payment_id.in_(payment_ids),
                            ActualPaymentImportRow.outcome == "conflict",
                        )
                    )
                )
            }.values()
        )
        external_references = {
            value
            for payment in payments
            for value in source_identifiers(payment.source_payload, payment.payment_reference)[1]
        }
        external_references.update(
            value for record in records for value in source_identifiers(record.submitted_payload)[1]
        )
        external_case_ids = (
            {
                item.payment_reference: item.case_id
                for item in db.scalars(
                    select(CaseImportReference).where(
                        CaseImportReference.operations_team_id == team_id,
                        CaseImportReference.payment_reference.in_(external_references),
                    )
                )
            }
            if external_references
            else {}
        )

        def conflict_refers_to_case(record: ActualPaymentImportRow) -> bool:
            if record.actual_payment_id is None or record.actual_payment_id not in by_id:
                return False
            payment = by_id[record.actual_payment_id]
            canonical_internal, canonical_external = source_identifiers(
                payment.source_payload, payment.payment_reference
            )
            submitted_internal, submitted_external = source_identifiers(record.submitted_payload)
            internals, externals = (
                canonical_internal | submitted_internal,
                canonical_external | submitted_external,
            )
            return (
                any(value.casefold() == case.payment_id.casefold() for value in internals)
                or any(external_case_ids.get(value) == case.id for value in externals)
                or not (internals or externals)
            )

        conflict_ids = {
            record.actual_payment_id
            for record in records
            if record.outcome == "conflict"
            and not superseded_row(db, record)
            and record.actual_payment_id is not None
            and conflict_refers_to_case(record)
        }
        legacy_payment_ids = (
            set(
                db.scalars(
                    select(ReconciliationPayment.actual_payment_id)
                    .join(
                        CaseReconciliationRun,
                        CaseReconciliationRun.id == ReconciliationPayment.run_id,
                    )
                    .where(
                        ReconciliationPayment.actual_payment_id.in_(payment_ids),
                        ReconciliationPayment.disposition == "included",
                    )
                )
            )
            if payment_ids
            else set()
        )
        included: list[ActualPayment] = []
        allocated_amounts: dict[UUID, Decimal] = {}
        allocation_versions: dict[UUID, int] = {}
        allocation_source_tokens: dict[UUID, str] = {}
        dispositions: list[tuple[ActualPayment, str, str | None]] = []
        ambiguous_rows: list[ActualPayment] = []
        # Rows of the same delivery that name no Case at all. They are exceptions in
        # their own right (batch reconciliation lists them as unmatched payments).
        # They only leave this Case undecided when it has no identified payment of
        # its own: one unlabelled row must not hold up every Case in a large file
        # (client feedback 13 Nov 2026).
        unattributed_rows: list[tuple[ActualPayment, str]] = []
        for payment in payments:
            allocation = allocation_store.read_snapshot(db, principal, payment.id)
            line = next((item for item in allocation.lines if item.case_id == case.id), None)
            reference_type = payment.source_payload.get("payment_reference_type", "unknown")
            internal_ids, external_ids = source_identifiers(
                payment.source_payload, payment.payment_reference
            )
            mapped_ids = {
                external_case_ids[value] for value in external_ids if value in external_case_ids
            }
            mapped_case_id = next(iter(mapped_ids)) if len(mapped_ids) == 1 else None
            internal_reference_matches = any(
                value.casefold() == case.payment_id.casefold() for value in internal_ids
            )
            if payment.id in conflict_ids:
                dispositions.append(
                    (payment, "candidate", "Conflicting source content must be verified.")
                )
                ambiguous_rows.append(payment)
            elif payment.id in legacy_payment_ids and allocation.version == 0:
                dispositions.append(
                    (
                        payment,
                        "candidate",
                        "A prior comparison used this row; its allocation has not been carried "
                        "into the effective ledger.",
                    )
                )
                ambiguous_rows.append(payment)
            elif mapped_case_id is not None and mapped_case_id != case.id:
                if line is not None or internal_reference_matches:
                    dispositions.append(
                        (
                            payment,
                            "candidate",
                            "The source obligation identifies another Case but the allocation "
                            "ledger points here.",
                        )
                    )
                    ambiguous_rows.append(payment)
                else:
                    dispositions.append(
                        (payment, "excluded", "The source obligation is linked to another Case.")
                    )
            elif line is not None and (
                identity_issues := payment_identity_conflicts(db, case, payment)
            ):
                dispositions.append((payment, "candidate", " ".join(identity_issues)))
                ambiguous_rows.append(payment)
            elif line is not None and not allocation.source.usable:
                dispositions.append(
                    (
                        payment,
                        "candidate",
                        "The allocated source row is stale or has unresolved evidence issues.",
                    )
                )
                ambiguous_rows.append(payment)
            elif line is not None:
                if allocation.source.amount_basis != "above_ea_supplement":
                    dispositions.append(
                        (
                            payment,
                            "candidate",
                            "The allocated source basis is not an Above EA supplement.",
                        )
                    )
                    ambiguous_rows.append(payment)
                else:
                    dispositions.append((payment, "included", None))
                    included.append(payment)
                    allocated_amounts[payment.id] = line.amount
                    allocation_versions[payment.id] = allocation.version
                    allocation_source_tokens[payment.id] = allocation.source.semantic_token
            elif internal_reference_matches:
                dispositions.append(
                    (
                        payment,
                        "candidate",
                        "The source identifier matches, but no effective allocation is recorded.",
                    )
                )
                ambiguous_rows.append(payment)
            elif internal_ids and not internal_reference_matches and mapped_case_id != case.id:
                dispositions.append(
                    (
                        payment,
                        "excluded",
                        "The explicitly labelled internal Payment ID belongs to another Case.",
                    )
                )
            elif mapped_case_id == case.id:
                dispositions.append(
                    (
                        payment,
                        "candidate",
                        (
                            "The external obligation matches this Case, "
                            "but no effective allocation is recorded."
                        ),
                    )
                )
                ambiguous_rows.append(payment)
            elif payment.payment_reference is None:
                unattributed_rows.append(
                    (payment, "No external obligation reference is available for this row.")
                )
            elif reference_type == "external_obligation" and mapped_case_id is None:
                unattributed_rows.append(
                    (payment, "The external obligation has no unique Case mapping.")
                )
            elif reference_type == "unknown":
                unattributed_rows.append(
                    (
                        payment,
                        "The source identifier type is unconfirmed; it cannot be matched "
                        "automatically.",
                    )
                )
            else:
                dispositions.append(
                    (
                        payment,
                        "excluded",
                        "The explicitly identified internal payment belongs to another Case.",
                    )
                )

        for payment, why in unattributed_rows:
            if included:
                dispositions.append(
                    (
                        payment,
                        "excluded",
                        why + " It is not attributed to this Case and stays listed as an "
                        "unmatched payment.",
                    )
                )
            else:
                dispositions.append((payment, "candidate", why))
                ambiguous_rows.append(payment)

        included = sorted(
            {payment.id: payment for payment in included}.values(), key=lambda item: str(item.id)
        )
        evidence_sources = [latest_source(db, payment) for payment in included]
        coverage_status = source.coverage_status
        if any(
            batch is None
            or batch.coverage_status != "complete"
            or batch.cutoff_at is None
            or batch.period_start != source.period_start
            or batch.period_end != source.period_end
            for batch in evidence_sources
        ):
            coverage_status = "partial"
        included_currencies = {
            allocation_store.read_snapshot(db, principal, payment.id).source.currency
            for payment in included
        }
        actual_currency = (
            next(iter(included_currencies))
            if len(included_currencies) == 1
            else source.currency
            if not included
            else None
        )
        actual_basis = source.amount_basis
        expected_amount = calculation.above_ea
        expected_text = None if expected_amount is None else format(expected_amount, "f")
        if included and source.amount_basis == "above_ea_supplement" and actual_currency:
            actual_amount = sum(allocated_amounts.values(), Decimal(0))
        elif (
            not included
            and not ambiguous_rows
            and coverage_status == "complete"
            and source.amount_basis == "above_ea_supplement"
            and source.currency is not None
        ):
            actual_amount = Decimal(0)
            actual_currency = source.currency
        else:
            actual_amount = None
        actual_text = None if actual_amount is None else format(actual_amount, "f")
        if ambiguous_rows:
            match_status = "ambiguous"
        elif included and coverage_status != "complete":
            match_status = "partial"
        elif included:
            match_status = "matched"
        elif coverage_status == "complete":
            match_status = "unmatched"
        else:
            match_status = "unknown"
        complete_evidence = (
            coverage_status == "complete"
            and source.period_start is not None
            and source.period_end is not None
            and source.cutoff_at is not None
        )
        currency_matches = (
            actual_currency is not None
            and actual_currency.casefold() == payload.expected_currency.casefold()
        )
        comparable_inputs = (
            source.amount_basis == "above_ea_supplement"
            and actual_amount is not None
            and currency_matches
            and expected_amount is not None
            and calculation.validation_status == "valid"
        )
        variance = None
        if (
            comparable_inputs
            and complete_evidence
            and not ambiguous_rows
            and actual_amount is not None
            and expected_amount is not None
        ):
            variance = format(actual_amount - expected_amount, "f")
        latest_version = (
            db.scalar(
                select(func.max(CaseReconciliationRun.run_version)).where(
                    CaseReconciliationRun.case_id == case.id
                )
            )
            or 0
        )
        run = CaseReconciliationRun(
            operations_team_id=team_id,
            case_id=case.id,
            run_version=latest_version + 1,
            case_version=case.version,
            calculation_result_id=calculation.id,
            calculation_version=calculation.calculation_version,
            rule_version=calculation.rule_version,
            source_kind=source.source_kind,
            source_import_id=source.id,
            source_name=source.source_name,
            source_reference=source.source_reference,
            period_start=source.period_start,
            period_end=source.period_end,
            cutoff_at=source.cutoff_at,
            coverage_explanation=(
                "Complete source coverage declared for the selected period and cutoff."
                if complete_evidence
                else (
                    "Source coverage is partial or unknown; known lines are shown "
                    "without a final variance."
                )
            ),
            match_rule_version="effective-allocation-v1",
            expected_basis="above_ea_supplement",
            expected_currency=payload.expected_currency,
            actual_basis=actual_basis,
            expected_amount=expected_text,
            actual_amount=actual_text,
            actual_currency=actual_currency,
            variance_formula="actual_amount_minus_expected_amount-v1",
            variance=variance,
            match_status=match_status,
            coverage_status=coverage_status,
            aggregation_method="sum" if len(included) > 1 else "single" if included else None,
            reason=payload.reason,
            idempotency_key=key,
            request_sha256=request_hash,
            created_by_user_id=principal.user_id,
            created_at=now,
        )
        db.add(run)
        db.flush()
        db.add_all(
            ReconciliationPayment(
                run_id=run.id,
                actual_payment_id=payment.id,
                disposition=role,
                reason=(
                    f"allocation-snapshot:v2|{allocation_versions[payment.id]}|"
                    f"{format(allocated_amounts[payment.id], 'f')}|"
                    f"{allocation_source_tokens[payment.id]}"
                    if payment.id in allocation_versions
                    else reason
                ),
            )
            for payment, role, reason in dispositions
        )
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="reconciliation",
            entity_id=str(run.id),
            event_type="reconciliation.created",
            before_values={},
            after_values={
                "case_id": case.id,
                "run_version": run.run_version,
                "case_version": case.version,
                "calculation_result_id": calculation.id,
                "expected_basis": run.expected_basis,
                "expected_amount": expected_text,
                "actual_amount": actual_text,
                "variance": variance,
                "match_status": match_status,
                "coverage_status": run.coverage_status,
                "aggregation_method": run.aggregation_method,
                "actual_payment_ids": ",".join(str(payment.id) for payment in included),
            },
            operations_team_id=team_id,
            reason=payload.reason,
        )
        response = _reconciliation_out(db, run)
        if commit:
            db.commit()
        return response
    except Exception:
        db.rollback()
        raise


def list_reconciliations(
    db: Session, principal: Principal, case_id: int
) -> list[ReconciliationRunOut]:
    team_id = require_operations(principal)
    case = case_queries.get_case(
        db, team_id, case_id, include_deprecated=case_queries.can_view_deprecated(principal)
    )
    if case is None:
        raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
    runs = list(
        db.scalars(
            select(CaseReconciliationRun)
            .where(CaseReconciliationRun.case_id == case.id)
            .order_by(CaseReconciliationRun.run_version.desc())
        )
    )
    result = [_reconciliation_out(db, run) for run in runs]
    db.commit()
    return result


def _calculation_matches_case(calculation: CalculationResult, case) -> bool:
    # Ownership, next actions and payroll scheduling are independent of amounts.
    # Keep optimistic Case versions on writes, but do not reopen an accepted
    # monetary difference just because a colleague completed an unrelated action.
    return all(
        getattr(calculation, field) == getattr(case, field)
        for field in ("approved_hours", "agreed_rate", "work_start_date", "work_end_date")
    )


def _run_is_stale(db: Session, case, run: CaseReconciliationRun) -> bool:
    # Pre-ledger runs counted source-row values without confirmed Case attribution.
    # Keep them in history, but never present them as current comparisons.
    if run.match_rule_version != "effective-allocation-v1":
        return True
    calculation = db.get(CalculationResult, run.calculation_result_id)
    if calculation is None or not _calculation_matches_case(calculation, case):
        return True
    latest_calculation = db.scalar(
        select(func.max(CalculationResult.calculation_version)).where(
            CalculationResult.case_id == case.id
        )
    )
    if latest_calculation is not None and latest_calculation != run.calculation_version:
        return True
    if case.work_start_date is not None and case.work_end_date is not None:
        current_rules = calculation_queries.covering_rules(
            db, case.work_start_date, case.work_end_date
        )
        if len(current_rules) == 1:
            if current_rules[0].id != calculation.rule_version_id:
                return True
        elif calculation.rule_version_id is not None:
            return True
    # Use immutable audit order, not wall-clock ordering: imports can have the
    # same timestamp, and a provider may correct a row without changing its ID.
    run_sequence = db.scalar(
        select(AuditChainEntry.sequence)
        .join(AuditEvent, AuditEvent.id == AuditChainEntry.audit_event_id)
        .where(AuditEvent.entity_kind == "reconciliation", AuditEvent.entity_id == str(run.id))
        .order_by(AuditChainEntry.sequence)
        .limit(1)
    )
    if run_sequence is None:
        return True
    for link, payment in db.execute(
        select(ReconciliationPayment, ActualPayment)
        .join(ActualPayment, ActualPayment.id == ReconciliationPayment.actual_payment_id)
        .where(
            ReconciliationPayment.run_id == run.id, ReconciliationPayment.disposition == "included"
        )
    ):
        marker = (link.reason or "").split("|")
        if len(marker) == 4 and marker[0] == "allocation-snapshot:v2":
            if read_source(db, payment).semantic_token != marker[3]:
                return True
    original_source = db.get(ActualPaymentImport, run.source_import_id)
    current_source = latest_source(db, original_source) if original_source is not None else None
    if (
        original_source is not None
        and current_source is not None
        and any(
            getattr(original_source, field) != getattr(current_source, field)
            for field in ("period_start", "period_end", "cutoff_at", "coverage_status")
        )
    ):
        return True
    explicitly_related = {payment.id for payment in referenced_payments(db, case)}
    retained_ids = set(
        db.scalars(
            select(ReconciliationPayment.actual_payment_id).where(
                ReconciliationPayment.run_id == run.id
            )
        )
    )
    if explicitly_related - retained_ids:
        return True
    related_imports = select(ActualPaymentImport.id).where(
        ActualPaymentImport.operations_team_id == run.operations_team_id,
        or_(
            ActualPaymentImport.id.in_(
                select(ActualPaymentImportRow.import_id).where(
                    ActualPaymentImportRow.actual_payment_id.in_(explicitly_related),
                    ActualPaymentImportRow.outcome.in_(("imported", "conflict")),
                )
            ),
            (
                (ActualPaymentImport.source_name == run.source_name)
                & (ActualPaymentImport.source_reference == run.source_reference)
                & ActualPaymentImport.id.in_(
                    select(ActualPaymentImportRow.import_id).where(
                        ActualPaymentImportRow.outcome.in_(("imported", "conflict"))
                    )
                )
            ),
            ActualPaymentImport.id.in_(
                select(ActualPaymentImportRow.import_id)
                .join(ActualPayment, ActualPayment.id == ActualPaymentImportRow.actual_payment_id)
                .where(
                    ActualPayment.operations_team_id == run.operations_team_id,
                    ActualPaymentImportRow.outcome.in_(("imported", "conflict")),
                    or_(
                        (func.lower(ActualPayment.payment_reference) == case.payment_id.lower())
                        & (
                            ActualPayment.source_payload["payment_reference_type"].as_string()
                            == "internal_payment_id"
                        ),
                        (
                            func.lower(
                                ActualPaymentImportRow.submitted_payload[
                                    "payment_reference"
                                ].as_string()
                            )
                            == case.payment_id.lower()
                        ),
                        (
                            ActualPayment.payment_reference.in_(
                                select(CaseImportReference.payment_reference).where(
                                    CaseImportReference.operations_team_id
                                    == run.operations_team_id,
                                    CaseImportReference.case_id == case.id,
                                )
                            )
                        )
                        & (
                            ActualPayment.source_payload["payment_reference_type"].as_string()
                            == "external_obligation"
                        ),
                        (
                            ActualPaymentImportRow.submitted_payload["payment_reference"]
                            .as_string()
                            .in_(
                                select(CaseImportReference.payment_reference).where(
                                    CaseImportReference.operations_team_id
                                    == run.operations_team_id,
                                    CaseImportReference.case_id == case.id,
                                )
                            )
                        )
                        & (
                            ActualPaymentImportRow.submitted_payload[
                                "payment_reference_type"
                            ].as_string()
                            == "external_obligation"
                        ),
                    ),
                )
            ),
            ActualPaymentImport.id.in_(
                select(ActualPaymentImportRow.import_id).where(
                    ActualPaymentImportRow.outcome == "conflict",
                    or_(
                        (
                            func.lower(
                                ActualPaymentImportRow.submitted_payload[
                                    "payment_reference"
                                ].as_string()
                            )
                            == case.payment_id.lower()
                        )
                        & (
                            ActualPaymentImportRow.submitted_payload[
                                "payment_reference_type"
                            ].as_string()
                            == "internal_payment_id"
                        ),
                        (
                            ActualPaymentImportRow.submitted_payload["payment_reference"]
                            .as_string()
                            .in_(
                                select(CaseImportReference.payment_reference).where(
                                    CaseImportReference.operations_team_id
                                    == run.operations_team_id,
                                    CaseImportReference.case_id == case.id,
                                )
                            )
                        )
                        & (
                            ActualPaymentImportRow.submitted_payload[
                                "payment_reference_type"
                            ].as_string()
                            == "external_obligation"
                        ),
                    ),
                )
            ),
        ),
    )
    # UUID casts differ between SQLite (hex) and PostgreSQL (hyphenated).
    newer_evidence = db.scalar(
        select(AuditChainEntry.sequence)
        .join(AuditEvent, AuditEvent.id == AuditChainEntry.audit_event_id)
        .where(
            AuditEvent.entity_kind == "payment_import",
            AuditEvent.operations_team_id == run.operations_team_id,
            func.replace(AuditEvent.entity_id, "-", "").in_(
                select(func.replace(sql_cast(ActualPaymentImport.id, String), "-", "")).where(
                    ActualPaymentImport.id.in_(related_imports)
                )
            ),
            AuditChainEntry.sequence > run_sequence,
        )
        .limit(1)
    )
    later_allocations = db.execute(
        select(AuditChainEntry.sequence, AuditEvent.after_values)
        .join(AuditEvent, AuditEvent.id == AuditChainEntry.audit_event_id)
        .where(
            AuditEvent.entity_kind == "allocation",
            AuditEvent.event_type == "allocation.applied",
            AuditEvent.operations_team_id == run.operations_team_id,
            AuditChainEntry.sequence > run_sequence,
        )
        .order_by(AuditChainEntry.sequence)
    )
    allocation_changed = any(
        str(case.id) in str(values.get("changed_case_ids", "")).split(",")
        for _, values in later_allocations
    )
    return newer_evidence is not None or allocation_changed


def get_reconciliation(
    db: Session,
    principal: Principal,
    case_id: int,
    *,
    commit: bool = True,
    include_workflow: bool = True,
    source_projection: bool = False,
    now: datetime | None = None,
    loaded_case: Case | None = None,
) -> ReconciliationReadOut:
    team_id = require_operations(principal)
    # A list read may pass the active team Case it already loaded, saving a lookup.
    case = (
        loaded_case
        if loaded_case is not None
        and loaded_case.id == case_id
        and loaded_case.operations_team_id == team_id
        and loaded_case.deprecated_at is None
        else case_queries.get_case(
            db,
            team_id,
            case_id,
            include_deprecated=source_projection or case_queries.can_view_deprecated(principal),
        )
    )
    if case is None:
        raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
    run = db.scalar(
        select(CaseReconciliationRun)
        .where(
            CaseReconciliationRun.case_id == case.id,
            CaseReconciliationRun.operations_team_id == team_id,
        )
        .order_by(CaseReconciliationRun.run_version.desc())
        .limit(1)
    )
    snapshot = None
    links = []
    if run is not None:
        stale = _run_is_stale(db, case, run)
        links = list(
            db.execute(
                select(ReconciliationPayment, ActualPayment)
                .join(ActualPayment, ActualPayment.id == ReconciliationPayment.actual_payment_id)
                .where(ReconciliationPayment.run_id == run.id)
                .order_by(ActualPayment.created_at, ActualPayment.external_row_id)
            )
        )
        payment_rows = []
        for link, payment in links:
            marker = (link.reason or "").split("|")
            allocation_version = None
            allocation_amount = None
            if len(marker) in {3, 4} and marker[0] in {
                "allocation-snapshot:v1",
                "allocation-snapshot:v2",
            }:
                try:
                    allocation_version = int(marker[1])
                    allocation_amount = marker[2]
                except ValueError:
                    allocation_version = None
                    allocation_amount = None
            payment_rows.append(
                {
                    **_payment_out(payment).model_dump(mode="json"),
                    "disposition": link.disposition,
                    "reason": (None if allocation_amount is not None else link.reason),
                    "allocation_version": allocation_version,
                    "allocation_amount": allocation_amount,
                }
            )
        exceptions: list[dict] = []
        if stale:
            exceptions.append(
                {
                    "code": "RECONCILIATION_STALE",
                    "reason": "Case, calculation, or selected source input changed after this run.",
                    "related_payment_ids": [],
                    "blocking": True,
                }
            )
        if run.actual_basis != "above_ea_supplement":
            exceptions.append(
                {
                    "code": "AMOUNT_BASIS_NOT_COMPARABLE",
                    "reason": "Source amount basis is not Above EA supplement.",
                    "related_payment_ids": [
                        row["id"] for row in payment_rows if row["disposition"] != "excluded"
                    ],
                    "blocking": True,
                }
            )
        if run.expected_amount is None:
            exceptions.append(
                {
                    "code": "EXPECTED_AMOUNT_UNKNOWN",
                    "reason": "Saved calculation has no Above EA amount.",
                    "related_payment_ids": [],
                    "blocking": True,
                }
            )
        calculation_row = db.get(CalculationResult, run.calculation_result_id)
        if calculation_row is None or calculation_row.validation_status != "valid":
            exceptions.append(
                {
                    "code": "CALCULATION_REVIEW_REQUIRED",
                    "reason": "The saved calculation is not valid for a definitive comparison.",
                    "related_payment_ids": [],
                    "blocking": True,
                }
            )
        if run.actual_amount is None:
            exceptions.append(
                {
                    "code": "ACTUAL_AMOUNT_UNKNOWN",
                    "reason": "Actual amount is unknown or unresolved.",
                    "related_payment_ids": [
                        row["id"] for row in payment_rows if row["disposition"] == "candidate"
                    ],
                    "blocking": True,
                }
            )
        if run.coverage_status != "complete":
            exceptions.append(
                {
                    "code": "COVERAGE_INCOMPLETE",
                    "reason": (
                        "Source coverage is not complete; no definitive variance is available."
                    ),
                    "related_payment_ids": [],
                    "blocking": True,
                }
            )
        if run.match_status == "ambiguous":
            exceptions.append(
                {
                    "code": "MATCH_AMBIGUOUS",
                    "reason": "One or more candidate rows need Ops review.",
                    "related_payment_ids": [
                        row["id"] for row in payment_rows if row["disposition"] == "candidate"
                    ],
                    "blocking": True,
                }
            )
        if (
            run.actual_currency is None
            or run.actual_currency.casefold() != (run.expected_currency or "").casefold()
        ):
            exceptions.append(
                {
                    "code": "CURRENCY_NOT_COMPARABLE",
                    "reason": "Expected and actual currencies are missing or differ.",
                    "related_payment_ids": [
                        row["id"] for row in payment_rows if row["disposition"] == "included"
                    ],
                    "blocking": True,
                }
            )
        if run.match_status == "unmatched" and run.variance is not None:
            exceptions.append(
                {
                    "code": "NO_PAYMENT_MATCH",
                    "reason": (
                        "Complete source coverage has no matching payment row; actual is "
                        "zero for this stated period and cutoff."
                    ),
                    "related_payment_ids": [],
                    "blocking": True,
                }
            )
        if run.variance is not None and Decimal(run.variance) != 0:
            exceptions.append(
                {
                    "code": "AMOUNT_DIFFERENCE",
                    "reason": "Variance is Actual minus Expected; no tolerance is applied.",
                    "related_payment_ids": [
                        row["id"] for row in payment_rows if row["disposition"] == "included"
                    ],
                    "blocking": True,
                }
            )
        source_attempts = list(
            db.scalars(
                select(ActualPaymentImportRow).where(
                    ActualPaymentImportRow.import_id == run.source_import_id
                )
            )
        )
        duplicate_attempts = [item for item in source_attempts if item.outcome == "duplicate"]
        relevant_ids = {row["id"] for row in payment_rows if row["disposition"] != "excluded"}
        conflict_attempts = [
            item
            for item in source_attempts
            if item.outcome == "conflict"
            and str(item.actual_payment_id) in relevant_ids
            and not superseded_row(db, item)
        ]
        if duplicate_attempts:
            exceptions.append(
                {
                    "code": "DUPLICATE_SOURCE_ROWS_DEDUPED",
                    "reason": (
                        "Repeated source identities were counted once by canonical payment-row ID."
                    ),
                    "related_payment_ids": [
                        str(item.actual_payment_id)
                        for item in duplicate_attempts
                        if item.actual_payment_id is not None
                    ],
                    "blocking": False,
                }
            )
        if conflict_attempts:
            exceptions.append(
                {
                    "code": "SOURCE_ROW_CONFLICT",
                    "reason": (
                        "A source identity was resent with changed content; the original "
                        "row was retained."
                    ),
                    "related_payment_ids": [
                        str(item.actual_payment_id)
                        for item in conflict_attempts
                        if item.actual_payment_id is not None
                    ],
                    "blocking": True,
                }
            )
        source_batch = db.scalar(
            select(ActualPaymentImport).where(
                ActualPaymentImport.id == run.source_import_id,
                ActualPaymentImport.operations_team_id == team_id,
            )
        )
        if source_batch is None:
            raise ApiError(404, "NOT_FOUND", "The comparison source was not found.")
        expected_money = (
            MoneyOut(amount=run.expected_amount, currency=run.expected_currency)
            if run.expected_amount is not None and run.expected_currency
            else None
        )
        actual_money = (
            MoneyOut(amount=run.actual_amount, currency=run.actual_currency)
            if run.actual_amount is not None and run.actual_currency
            else None
        )
        variance_money = (
            MoneyOut(amount=run.variance, currency=run.expected_currency)
            if run.variance is not None and run.expected_currency
            else None
        )
        if conflict_attempts:
            # Also protect reads of snapshots created before conflict gating was fixed.
            comparison_kind = "ambiguous"
            variance_money = None
        elif (
            run.match_status == "unmatched"
            and run.actual_amount is not None
            and Decimal(run.actual_amount) == 0
            and run.actual_basis == "above_ea_supplement"
            and run.actual_currency is not None
        ):
            comparison_kind = "missing"
        elif run.variance is not None:
            comparison_kind = (
                "equal"
                if Decimal(run.variance) == 0
                else "under"
                if Decimal(run.variance) < 0
                else "over"
            )
        elif run.match_status == "ambiguous":
            comparison_kind = "ambiguous"
        elif run.coverage_status != "complete":
            comparison_kind = "partial"
        else:
            comparison_kind = "unknown"
        finding_titles = {
            "RECONCILIATION_STALE": "Comparison is out of date",
            "AMOUNT_BASIS_NOT_COMPARABLE": "Payment basis cannot be compared",
            "EXPECTED_AMOUNT_UNKNOWN": "Expected amount is unavailable",
            "CALCULATION_REVIEW_REQUIRED": "Calculation needs review",
            "ACTUAL_AMOUNT_UNKNOWN": "Actual payment is unavailable",
            "COVERAGE_INCOMPLETE": "Payment coverage is incomplete",
            "MATCH_AMBIGUOUS": "Payment match needs review",
            "CURRENCY_NOT_COMPARABLE": "Payment currency cannot be compared",
            "NO_PAYMENT_MATCH": "No payment in complete coverage",
            "AMOUNT_DIFFERENCE": "Payment differs from expected",
            "DUPLICATE_SOURCE_ROWS_DEDUPED": "Duplicate source rows were excluded",
            "SOURCE_ROW_CONFLICT": "Source row changed after import",
        }
        findings = [
            FindingProjectionOut(
                id=exception["code"],
                title=finding_titles.get(
                    exception["code"], exception["code"].replace("_", " ").title()
                )
                or exception["code"].replace("_", " ").title(),
                explanation=exception["reason"],
                blocking=exception["blocking"],
                state="open",
                source_row_ids=[str(item) for item in exception["related_payment_ids"]],
            )
            for exception in exceptions
        ]
        source_rows = [
            SourceRowProjectionOut(
                id=row["id"],
                source=row["source_name"],
                source_row=row["external_row_id"],
                reference=row["payment_reference"] or "",
                reference_type=cast(Any, row.get("payment_reference_type", "unknown")),
                paid_on=iso_utc(datetime.fromisoformat(row["paid_at"])) if row["paid_at"] else None,
                amount=(
                    MoneyOut(
                        amount=row["amount"],
                        currency=cast(str, row["currency"] or source_batch.currency),
                    )
                    if row["amount"] is not None and (row["currency"] or source_batch.currency)
                    else None
                ),
                allocated_amount=(
                    MoneyOut(amount=row["allocation_amount"], currency=cast(str, row["currency"]))
                    if row.get("allocation_amount") is not None and row.get("currency")
                    else None
                ),
                allocation_version=row.get("allocation_version"),
                allocation=row["disposition"],
                explanation=(
                    f"Confirmed allocation of {row['allocation_amount']} {row['currency']} "
                    f"from ledger version {row['allocation_version']}."
                    if row.get("allocation_amount") is not None
                    else row["reason"] or f"Disposition recorded under {run.match_rule_version}."
                ),
            )
            for row in payment_rows
        ]
        source_basis_to_view = {
            "above_ea_supplement": "above_ea",
            "total_pay": None,
            "base_ea": "base_ea",
            "unknown": None,
        }
        snapshot = ReconciliationSnapshotOut(
            data_origin=cast(SourceKind, run.source_kind),
            case_id=case.id,
            payment_reference=case.payment_id,
            run_id=run.id,
            run_version=run.run_version,
            generated_at=run.created_at,
            expected=ExpectedProjectionOut(
                amount=expected_money,
                basis="above_ea",
                calculation_version=run.calculation_version,
                rule_version=run.rule_version,
            ),
            actual=ActualProjectionOut(
                amount=actual_money,
                basis=source_basis_to_view.get(run.actual_basis or "unknown"),
                source=f"{run.source_name} / {run.source_reference}",
            ),
            comparison=ComparisonProjectionOut(
                kind=comparison_kind,
                variance=variance_money,
                explanation=(
                    "Actual minus Expected; no tolerance is applied."
                    if run.variance is not None
                    else "; ".join(item["reason"] for item in exceptions)
                    or "A definitive comparison is not available from the supplied evidence."
                ),
                rule_version=run.match_rule_version,
                tolerance=MoneyOut(amount="0", currency=run.expected_currency or "AUD"),
            ),
            coverage=CoverageProjectionOut(
                status=cast(CoverageStatus, run.coverage_status),
                period=(
                    f"{run.period_start.isoformat()}/{run.period_end.isoformat()}"
                    if run.period_start is not None and run.period_end is not None
                    else None
                ),
                cutoff=iso_utc(run.cutoff_at) if run.cutoff_at is not None else None,
                explanation=run.coverage_explanation or "No coverage explanation was supplied.",
            ),
            sources=source_rows,
            findings=findings,
            stale=stale,
        )
    if snapshot:
        from app.modules.payments.projections import attribution_blockers

        included = [payment for link, payment in links if link.disposition == "included"]
        for field in attribution_blockers(db, case, included):
            snapshot.findings.append(
                FindingProjectionOut(
                    id="ATTRIBUTION_" + field["key"].upper(),
                    title="Payment attribution needs evidence",
                    explanation=field["explanation"],
                    blocking=True,
                    state="open",
                    source_row_ids=[str(p.id) for p in included],
                )
            )
    investigation = _investigation_record(db, case.id, team_id)
    can_accept = bool(
        snapshot
        and not snapshot.stale
        and snapshot.comparison.variance
        and Decimal(snapshot.comparison.variance.amount) != 0
        and not any(f.blocking and f.id != "AMOUNT_DIFFERENCE" for f in snapshot.findings)
    )
    latest_entry = investigation.entries[-1] if investigation.entries else None
    if (
        snapshot
        and can_accept
        and latest_entry
        and latest_entry.status == "accepted_difference"
        and latest_entry.review_of_id is not None
        and latest_entry.run_id == snapshot.run_id
    ):
        snapshot.difference_reviewed = True
        for finding in snapshot.findings:
            if finding.id == "AMOUNT_DIFFERENCE":
                finding.state = "reviewed"
                finding.explanation += (
                    " Approved by an independent supervisor with recorded reasons and evidence; "
                    "the amount remains unchanged."
                )
    if snapshot:
        snapshot.financial_completion_blockers = [
            finding.id
            for finding in snapshot.findings
            if finding.blocking
            and not (finding.id == "AMOUNT_DIFFERENCE" and finding.state == "reviewed")
        ]
        if snapshot.stale:
            snapshot.financial_completion_blockers.insert(0, "STALE_RECONCILIATION_RUN")
        snapshot.financial_completion_eligible = (
            not snapshot.stale and not snapshot.financial_completion_blockers
        )
    result = ReconciliationReadOut(
        case_id=case.id,
        snapshot=snapshot,
        investigation=investigation,
        permissions=ReconciliationPermissionsOut(
            can_record_investigation=True,
            can_accept_difference=can_accept,
            can_review_difference=bool(
                can_accept
                and snapshot is not None
                and latest_entry
                and latest_entry.status == "pending_review"
                and latest_entry.run_id == snapshot.run_id
                and "case_supervisor" in principal.capabilities
                and latest_entry.actor_user_id != principal.user_id
            ),
        ),
    )
    if now is not None:
        from app.modules.cases.late_payment import current_policy
        from app.modules.payments.assessment import assess

        result.assessment = assess(case, result, current_policy(db, now), now, db)
    if include_workflow:
        from app.modules.payments.workflow import reconciliation_extensions

        extensions = reconciliation_extensions(db, principal, case, snapshot)
        result.workflow = extensions["workflow"]
        result.workflow_options = extensions["workflow_options"]
        result.detail_comparison = extensions["detail_comparison"]
    if commit:
        db.commit()
    return result


def record_investigation(
    db: Session,
    principal: Principal,
    case_id: int,
    payload: InvestigationCreate,
    *,
    now: datetime,
) -> InvestigationRecordOut:
    team_id = require_operations(principal)
    now = now.astimezone(UTC)
    request_hash = _sha256(
        {"case_id": case_id, "actor": str(principal.user_id), **payload.model_dump(mode="json")}
    )
    try:
        if payload.status in {"accepted_difference", "changes_requested"}:
            raise ApiError(
                422,
                "SUPERVISOR_REVIEW_REQUIRED",
                "Submit pending_review for independent supervisor approval.",
            )
        if db.get_bind().dialect.name == "postgresql":
            db.execute(
                text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"),
                {"lock_key": f"reconciliation-investigation:{team_id}:{case_id}"},
            )
        case = case_queries.get_case(db, team_id, case_id, lock=True)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
        duplicate = db.scalar(
            select(ReconciliationInvestigationEntry).where(
                ReconciliationInvestigationEntry.operations_team_id == team_id,
                ReconciliationInvestigationEntry.submission_id == payload.submission_id,
            )
        )
        if duplicate is not None:
            if duplicate.request_sha256 != request_hash:
                raise ApiError(
                    409, "SUBMISSION_ID_REUSED", "submission_id was used with different content."
                )
            result = _investigation_record(db, case.id, team_id)
            db.commit()
            return result
        run = db.scalar(
            select(CaseReconciliationRun).where(
                CaseReconciliationRun.id == payload.run_id,
                CaseReconciliationRun.case_id == case.id,
                CaseReconciliationRun.operations_team_id == team_id,
            )
        )
        if run is None:
            raise ApiError(
                404, "NOT_FOUND", "The referenced comparison run was not found for this Case."
            )
        if run.run_version != payload.run_version:
            raise ApiError(
                409, "RECONCILIATION_RUN_CONFLICT", "The comparison run version does not match."
            )
        latest_run = db.scalar(
            select(func.max(CaseReconciliationRun.run_version)).where(
                CaseReconciliationRun.case_id == case.id
            )
        )
        if latest_run != run.run_version or _run_is_stale(db, case, run):
            raise ApiError(
                409, "RECONCILIATION_RUN_STALE", "Refresh the comparison before adding follow-up."
            )
        latest_version = (
            db.scalar(
                select(func.max(ReconciliationInvestigationEntry.version)).where(
                    ReconciliationInvestigationEntry.case_id == case.id
                )
            )
            or 0
        )
        if payload.expected_version != latest_version:
            raise ApiError(
                409,
                "INVESTIGATION_VERSION_CONFLICT",
                "Investigation history changed; refresh and confirm.",
                details={"current_version": latest_version},
            )
        if payload.status == "pending_review":
            review = get_reconciliation(db, principal, case_id, commit=False)
            if not review.permissions.can_accept_difference:
                raise ApiError(
                    422,
                    "DIFFERENCE_NOT_ACCEPTABLE",
                    "Only a current, complete, unambiguous monetary difference can be accepted. "
                    "Resolve other evidence issues first.",
                )
        entry = ReconciliationInvestigationEntry(
            operations_team_id=team_id,
            case_id=case.id,
            version=latest_version + 1,
            submission_id=payload.submission_id,
            run_id=run.id,
            run_version=run.run_version,
            status=payload.status,
            note=payload.note,
            note_format=payload.note_format,
            finance_contact=payload.finance_contact,
            evidence_reference=payload.evidence_reference,
            evidence_ids=bind_evidence(db, principal, case_id, payload.evidence_ids),
            request_sha256=request_hash,
            actor_user_id=principal.user_id,
            created_at=now,
        )
        db.add(entry)
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="reconciliation",
            entity_id=str(run.id),
            event_type="reconciliation.investigation_recorded",
            before_values={"investigation_version": latest_version},
            after_values={
                "investigation_version": entry.version,
                "submission_id": entry.submission_id,
                "run_id": str(run.id),
                "status": entry.status,
                "finance_contact": entry.finance_contact,
                "evidence_reference": entry.evidence_reference,
                "evidence_ids": json.dumps(entry.evidence_ids),
                "note_format": entry.note_format,
            },
            operations_team_id=team_id,
            reason=payload.note,
        )
        result = _investigation_record(db, case.id, team_id)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def review_investigation(
    db: Session,
    principal: Principal,
    case_id: int,
    entry_id: UUID,
    payload: InvestigationReview,
    *,
    now: datetime,
) -> InvestigationRecordOut:
    team_id = require_operations(principal)
    require_capability(principal, "case_supervisor")
    request_hash = _sha256(
        {
            "case_id": case_id,
            "review_of_id": str(entry_id),
            "actor": str(principal.user_id),
            **payload.model_dump(mode="json"),
        }
    )
    try:
        request = db.scalar(
            select(ReconciliationInvestigationEntry).where(
                ReconciliationInvestigationEntry.id == entry_id,
                ReconciliationInvestigationEntry.case_id == case_id,
                ReconciliationInvestigationEntry.operations_team_id == team_id,
            )
        )
        if request is None:
            raise ApiError(404, "NOT_FOUND", "The requested review was not found.")
        request_run = db.scalar(
            select(CaseReconciliationRun).where(
                CaseReconciliationRun.id == request.run_id,
                CaseReconciliationRun.case_id == case_id,
                CaseReconciliationRun.operations_team_id == team_id,
            )
        )
        if request_run is None:
            raise ApiError(404, "NOT_FOUND", "The comparison run was not found.")
        request_links = list(
            db.execute(
                select(ReconciliationPayment, ActualPayment)
                .join(ActualPayment, ActualPayment.id == ReconciliationPayment.actual_payment_id)
                .where(
                    ReconciliationPayment.run_id == request_run.id,
                    ReconciliationPayment.disposition == "included",
                    ActualPayment.operations_team_id == team_id,
                )
            )
        )
        lock_payments(
            db,
            team_id,
            [(payment.id, payment.source_name) for _, payment in request_links],
        )
        case = case_queries.get_case(db, team_id, case_id, lock=True)
        if case is None:
            raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
        duplicate = db.scalar(
            select(ReconciliationInvestigationEntry).where(
                ReconciliationInvestigationEntry.operations_team_id == team_id,
                ReconciliationInvestigationEntry.submission_id == payload.submission_id,
            )
        )
        if duplicate is not None:
            if duplicate.request_sha256 != request_hash:
                raise ApiError(
                    409,
                    "SUBMISSION_ID_REUSED",
                    "The submission identifier was used with different content.",
                )
            result = _investigation_record(db, case.id, team_id)
            db.commit()
            return result
        latest_version = db.scalar(
            select(func.max(ReconciliationInvestigationEntry.version)).where(
                ReconciliationInvestigationEntry.case_id == case.id
            )
        )
        if (
            latest_version is None
            or latest_version != payload.expected_version
            or request.version != latest_version
            or request.status != "pending_review"
        ):
            raise ApiError(
                409,
                "INVESTIGATION_VERSION_CONFLICT",
                "Review the latest pending request before deciding.",
            )
        if request.actor_user_id == principal.user_id:
            raise ApiError(
                403, "SELF_REVIEW_FORBIDDEN", "Another supervisor must review this request."
            )
        review = get_reconciliation(db, principal, case_id, commit=False)
        if (
            not review.snapshot
            or review.snapshot.run_id != request.run_id
            or not review.permissions.can_accept_difference
        ):
            raise ApiError(
                409,
                "RECONCILIATION_RUN_STALE",
                "A current complete comparison and a new review request are required.",
            )
        if payload.decision == "approve":
            for link, payment in request_links:
                marker = (link.reason or "").split("|")
                if len(marker) not in {3, 4} or marker[0] not in {
                    "allocation-snapshot:v1",
                    "allocation-snapshot:v2",
                }:
                    raise ApiError(
                        409,
                        "ALLOCATION_BASIS_UNAVAILABLE",
                        "The comparison has no effective-allocation version to protect.",
                    )
                try:
                    allocation_version = int(marker[1])
                except ValueError as error:
                    raise ApiError(
                        409,
                        "ALLOCATION_BASIS_UNAVAILABLE",
                        "The comparison allocation version is invalid.",
                    ) from error
                allocation_store.protect_ledger_in_transaction(
                    db,
                    principal,
                    payment_id=payment.id,
                    expected_version=allocation_version,
                    case_ids={case.id},
                    conclusion_reference=f"reconciliation:{request.run_id}:accepted-difference",
                    now=now,
                )
        entry = ReconciliationInvestigationEntry(
            operations_team_id=team_id,
            case_id=case.id,
            version=latest_version + 1,
            submission_id=payload.submission_id,
            run_id=request.run_id,
            run_version=request.run_version,
            status="accepted_difference" if payload.decision == "approve" else "changes_requested",
            note=payload.note,
            note_format=payload.note_format,
            review_of_id=request.id,
            finance_contact=request.finance_contact,
            evidence_reference=request.evidence_reference,
            evidence_ids=bind_evidence(db, principal, case_id, request.evidence_ids),
            request_sha256=request_hash,
            actor_user_id=principal.user_id,
            created_at=now.astimezone(UTC),
        )
        db.add(entry)
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="reconciliation",
            entity_id=str(request.run_id),
            event_type="reconciliation.resolution_reviewed",
            before_values={"investigation_version": latest_version, "status": "pending_review"},
            after_values={
                "investigation_version": entry.version,
                "submission_id": entry.submission_id,
                "run_id": str(request.run_id),
                "status": entry.status,
                "review_of_id": request.id,
                "note_format": entry.note_format,
                "evidence_reference": entry.evidence_reference,
                "evidence_ids": json.dumps(entry.evidence_ids),
                "expected_amount": review.snapshot.expected.amount.amount
                if review.snapshot.expected.amount
                else None,
                "actual_amount": review.snapshot.actual.amount.amount
                if review.snapshot.actual.amount
                else None,
                "variance": review.snapshot.comparison.variance.amount
                if review.snapshot.comparison.variance
                else None,
            },
            operations_team_id=team_id,
            reason=payload.note,
        )
        result = _investigation_record(db, case.id, team_id)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
