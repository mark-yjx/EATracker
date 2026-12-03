"""Read payment imports, reconciliation runs and their investigation trail.

These projections can query recorded evidence and allocation state. The calling
service owns authorization, currency comparisons and the transaction boundary.
"""

from typing import Any, cast
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.accounts.models import User
from app.modules.allocations import store as allocation_store
from app.modules.cases.models import Case
from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    CaseReconciliationRun,
    ReconciliationInvestigationEntry,
    ReconciliationPayment,
)
from app.modules.payments.schemas import (
    ActualPaymentImportOut,
    ActualPaymentImportRowOut,
    ActualPaymentOut,
    AggregationMethod,
    AllocationProgressOut,
    AmountBasis,
    CoverageStatus,
    ImportOutcome,
    InvestigationEntryOut,
    InvestigationRecordOut,
    MatchStatus,
    ReconciliationRunOut,
    SourceKind,
)
from app.security.principal import Principal


def _payment_out(row: ActualPayment) -> ActualPaymentOut:
    return ActualPaymentOut(
        id=row.id,
        source_name=row.source_name,
        source_reference=row.source_reference,
        first_import_id=row.first_import_id,
        external_row_id=row.external_row_id,
        payment_reference=row.payment_reference,
        payment_reference_type=cast(
            Any, row.source_payload.get("payment_reference_type", "unknown")
        ),
        amount=row.amount,
        amount_basis=cast(AmountBasis, row.amount_basis),
        currency=row.currency,
        paid_at=row.paid_at,
    )


def _import_out(
    db: Session, principal: Principal, batch: ActualPaymentImport
) -> ActualPaymentImportOut:
    records = list(
        db.scalars(
            select(ActualPaymentImportRow)
            .where(ActualPaymentImportRow.import_id == batch.id)
            .order_by(ActualPaymentImportRow.row_number)
        )
    )
    payment_ids = {row.actual_payment_id for row in records if row.actual_payment_id is not None}
    payments = (
        {
            row.id: row
            for row in db.scalars(
                select(ActualPayment).where(
                    ActualPayment.id.in_(payment_ids),
                    ActualPayment.operations_team_id == batch.operations_team_id,
                )
            )
        }
        if payment_ids
        else {}
    )
    allocation_snapshots = {
        payment_id: allocation_store.read_snapshot(db, principal, payment_id)
        for payment_id in payments
    }
    affected_case_ids = {
        line.case_id for snapshot in allocation_snapshots.values() for line in snapshot.lines
    }
    deprecated_case_ids = (
        set(
            db.scalars(
                select(Case.id).where(
                    Case.operations_team_id == batch.operations_team_id,
                    Case.id.in_(affected_case_ids),
                    Case.deprecated_at.is_not(None),
                )
            )
        )
        if affected_case_ids
        else set()
    )

    def allocation_progress(payment_id: UUID | None) -> AllocationProgressOut | None:
        if payment_id is None:
            return None
        snapshot = allocation_snapshots.get(payment_id)
        if snapshot is None:
            return None
        case_ids = [line.case_id for line in snapshot.lines]
        return AllocationProgressOut(
            version=snapshot.version,
            allocated=format(snapshot.allocated, "f"),
            remaining=None if snapshot.remaining is None else format(snapshot.remaining, "f"),
            case_ids=sorted(case_ids),
            deprecated_case_ids=sorted(deprecated_case_ids.intersection(case_ids)),
        )

    return ActualPaymentImportOut(
        id=batch.id,
        source_name=batch.source_name,
        source_reference=batch.source_reference,
        source_kind=cast(SourceKind, batch.source_kind),
        amount_basis=cast(AmountBasis, batch.amount_basis),
        currency=batch.currency,
        period_start=batch.period_start,
        period_end=batch.period_end,
        cutoff_at=batch.cutoff_at,
        coverage_status=cast(CoverageStatus, batch.coverage_status),
        created_by_user_id=batch.created_by_user_id,
        created_at=batch.created_at,
        rows=[
            ActualPaymentImportRowOut(
                row_number=row.row_number,
                outcome=cast(ImportOutcome, row.outcome),
                submitted=row.submitted_payload,
                actual_payment=(
                    _payment_out(payments[row.actual_payment_id])
                    if row.actual_payment_id is not None and row.actual_payment_id in payments
                    else None
                ),
                allocation_progress=allocation_progress(row.actual_payment_id),
            )
            for row in records
        ],
    )


def _reconciliation_out(db: Session, run: CaseReconciliationRun) -> ReconciliationRunOut:
    links = list(
        db.scalars(
            select(ReconciliationPayment)
            .where(ReconciliationPayment.run_id == run.id)
            .order_by(ReconciliationPayment.id)
        )
    )
    payment_ids = [link.actual_payment_id for link in links]
    allocation_versions: dict[str, int] = {}
    for link in links:
        marker = (link.reason or "").split("|")
        if len(marker) in {3, 4} and marker[0] in {
            "allocation-snapshot:v1",
            "allocation-snapshot:v2",
        }:
            try:
                allocation_versions[str(link.actual_payment_id)] = int(marker[1])
            except ValueError:
                continue
    payments = (
        {
            row.id: row
            for row in db.scalars(
                select(ActualPayment).where(
                    ActualPayment.id.in_(payment_ids),
                    ActualPayment.operations_team_id == run.operations_team_id,
                )
            )
        }
        if payment_ids
        else {}
    )
    return ReconciliationRunOut(
        id=run.id,
        case_id=run.case_id,
        run_version=run.run_version,
        case_version=run.case_version,
        calculation_result_id=run.calculation_result_id,
        calculation_version=run.calculation_version,
        rule_version=run.rule_version,
        expected_basis="above_ea_supplement",
        expected_currency=run.expected_currency or "",
        expected_amount=run.expected_amount,
        actual_amount=run.actual_amount,
        actual_currency=run.actual_currency,
        actual_basis=cast(AmountBasis | None, run.actual_basis),
        variance_formula=run.variance_formula,
        variance=run.variance,
        match_status=cast(MatchStatus, run.match_status),
        coverage_status=cast(CoverageStatus, run.coverage_status),
        aggregation_method=cast(AggregationMethod | None, run.aggregation_method),
        comparison_status=(
            "comparable"
            if run.variance is not None
            else "not_comparable"
            if run.actual_basis != "above_ea_supplement"
            or run.actual_currency is None
            or run.actual_currency.casefold() != (run.expected_currency or "").casefold()
            else "review_required"
        ),
        reason=run.reason,
        actual_payments=[_payment_out(payments[payment_id]) for payment_id in payment_ids],
        allocation_versions=allocation_versions,
        source_kind=cast(Any, run.source_kind),
        source_name=run.source_name,
        source_reference=run.source_reference,
        source_import_id=run.source_import_id,
        match_rule_version=run.match_rule_version,
        period_start=run.period_start,
        period_end=run.period_end,
        cutoff_at=run.cutoff_at,
        coverage_explanation=run.coverage_explanation,
        created_by_user_id=run.created_by_user_id,
        created_at=run.created_at,
    )


def _investigation_record(db: Session, case_id: int, team_id: UUID) -> InvestigationRecordOut:
    entries = list(
        db.scalars(
            select(ReconciliationInvestigationEntry)
            .where(
                ReconciliationInvestigationEntry.case_id == case_id,
                ReconciliationInvestigationEntry.operations_team_id == team_id,
            )
            .order_by(ReconciliationInvestigationEntry.version)
        )
    )
    actors = (
        {
            user.id: user
            for user in db.scalars(
                select(User).where(User.id.in_({entry.actor_user_id for entry in entries}))
            )
        }
        if entries
        else {}
    )
    return InvestigationRecordOut(
        version=entries[-1].version if entries else 0,
        entries=[
            InvestigationEntryOut(
                id=entry.id,
                submission_id=entry.submission_id,
                run_id=entry.run_id,
                run_version=entry.run_version,
                status=cast(Any, entry.status),
                note=entry.note,
                note_format=entry.note_format,
                review_of_id=entry.review_of_id,
                actor_user_id=entry.actor_user_id,
                finance_contact=entry.finance_contact or "",
                evidence_reference=entry.evidence_reference,
                evidence_ids=[UUID(value) for value in entry.evidence_ids],
                actor_name=(
                    actors[entry.actor_user_id].display_name
                    if entry.actor_user_id in actors
                    else "Former Operations user"
                ),
                recorded_at=entry.created_at,
            )
            for entry in entries
        ],
    )
