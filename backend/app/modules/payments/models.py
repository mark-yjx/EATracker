"""Immutable source batches and rows for actual-payment data."""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ActualPaymentImport(Base):
    """One source delivery, including what its sender says it covers."""

    __tablename__ = "actual_payment_imports"
    __table_args__ = (
        UniqueConstraint("operations_team_id", "idempotency_key", name="uq_payment_import_key"),
        CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_payment_import_coverage",
        ),
        CheckConstraint(
            "source_kind IN ('synthetic', 'supplied')", name="ck_payment_import_source_kind"
        ),
        CheckConstraint(
            "amount_basis IN ('above_ea_supplement', 'total_pay', 'base_ea', 'unknown')",
            name="ck_payment_import_amount_basis",
        ),
        CheckConstraint("length(request_sha256) = 64", name="ck_payment_import_hash"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    source_name: Mapped[str] = mapped_column(String(120))
    source_reference: Mapped[str] = mapped_column(String(300))
    source_kind: Mapped[str] = mapped_column(String(16))
    amount_basis: Mapped[str] = mapped_column(String(32))
    currency: Mapped[str | None] = mapped_column(String(12))
    period_start: Mapped[date | None] = mapped_column(Date)
    period_end: Mapped[date | None] = mapped_column(Date)
    cutoff_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    coverage_status: Mapped[str] = mapped_column(String(16))
    idempotency_key: Mapped[str] = mapped_column(String(100))
    request_sha256: Mapped[str] = mapped_column(String(64))
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ActualPayment(Base):
    """A versioned-source identity and the exact amount as supplied by that source."""

    __tablename__ = "actual_payments"
    __table_args__ = (
        UniqueConstraint(
            "operations_team_id",
            "source_name",
            "source_reference",
            "external_row_id",
            name="uq_actual_payment_source_row",
        ),
        CheckConstraint("length(content_sha256) = 64", name="ck_actual_payment_content_hash"),
        CheckConstraint(
            "amount_basis IN ('above_ea_supplement', 'total_pay', 'base_ea', 'unknown')",
            name="ck_actual_payment_basis",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    source_name: Mapped[str] = mapped_column(String(120))
    source_reference: Mapped[str] = mapped_column(String(300))
    external_row_id: Mapped[str] = mapped_column(String(200))
    payment_reference: Mapped[str | None] = mapped_column(String(200), index=True)
    # Text deliberately preserves the source's exact decimal value and scale;
    # currency precision/rounding has not yet been agreed.
    amount: Mapped[str | None] = mapped_column(String(100))
    amount_basis: Mapped[str] = mapped_column(String(32))
    currency: Mapped[str | None] = mapped_column(String(12))
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    source_payload: Mapped[dict] = mapped_column(JSON)
    content_sha256: Mapped[str] = mapped_column(String(64))
    first_import_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"), index=True
    )
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ActualPaymentImportRow(Base):
    """Immutable outcome for each input row, including duplicates/conflicts."""

    __tablename__ = "actual_payment_import_rows"
    __table_args__ = (
        UniqueConstraint("import_id", "row_number", name="uq_payment_import_rows_number"),
        CheckConstraint(
            "outcome IN ('imported', 'duplicate', 'conflict')",
            name="ck_payment_import_row_outcome",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    import_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"), index=True
    )
    row_number: Mapped[int]
    external_row_id: Mapped[str] = mapped_column(String(200))
    outcome: Mapped[str] = mapped_column(String(16))
    submitted_payload: Mapped[dict] = mapped_column(JSON)
    submitted_sha256: Mapped[str] = mapped_column(String(64))
    actual_payment_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("actual_payments.id", ondelete="RESTRICT"), index=True
    )


class PaymentSourceReview(Base):
    """Append-only fixed source proposals and independent decisions; originals never change."""

    __tablename__ = "payment_source_reviews"
    __table_args__ = (
        UniqueConstraint("payment_id", "version", name="uq_payment_source_review_version"),
        CheckConstraint("version >= 1", name="ck_payment_source_review_version"),
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_payment_source_review_status"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    proposal_id: Mapped[UUID] = mapped_column(index=True)
    payment_id: Mapped[UUID] = mapped_column(ForeignKey("actual_payments.id"), index=True)
    row_id: Mapped[UUID] = mapped_column(ForeignKey("actual_payment_import_rows.id"))
    version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16))
    source_token: Mapped[str] = mapped_column(String(64))
    allocation_version: Mapped[int] = mapped_column(Integer)
    superseded_hashes: Mapped[list] = mapped_column(JSON)
    material_editor_ids: Mapped[list] = mapped_column(JSON)
    submitted_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    reason: Mapped[str] = mapped_column(String(2000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CaseReconciliationRun(Base):
    """Append-only comparison against one immutable calculation snapshot."""

    __tablename__ = "case_reconciliation_runs"
    __table_args__ = (
        UniqueConstraint("case_id", "run_version", name="uq_reconciliation_case_version"),
        UniqueConstraint("operations_team_id", "idempotency_key", name="uq_reconciliation_key"),
        CheckConstraint("run_version >= 1", name="ck_reconciliation_run_version"),
        CheckConstraint("case_version >= 1", name="ck_reconciliation_case_version"),
        CheckConstraint(
            "expected_basis = 'above_ea_supplement'",
            name="ck_reconciliation_expected_basis",
        ),
        CheckConstraint(
            "match_status IN ('matched', 'partial', 'ambiguous', "
            "'unmatched', 'unknown', 'duplicate')",
            name="ck_reconciliation_match_status",
        ),
        CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_reconciliation_coverage",
        ),
        CheckConstraint(
            "aggregation_method IS NULL OR aggregation_method IN ('single', 'sum')",
            name="ck_reconciliation_aggregation",
        ),
        CheckConstraint("length(request_sha256) = 64", name="ck_reconciliation_request_hash"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    run_version: Mapped[int] = mapped_column(Integer)
    case_version: Mapped[int] = mapped_column(Integer)
    calculation_result_id: Mapped[int] = mapped_column(
        ForeignKey("calculation_results.id", ondelete="RESTRICT"), index=True
    )
    calculation_version: Mapped[int] = mapped_column(Integer)
    rule_version: Mapped[str | None] = mapped_column(String(50))
    source_kind: Mapped[str | None] = mapped_column(String(16))
    source_import_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"), index=True
    )
    source_name: Mapped[str | None] = mapped_column(String(120))
    source_reference: Mapped[str | None] = mapped_column(String(300))
    period_start: Mapped[date | None] = mapped_column(Date)
    period_end: Mapped[date | None] = mapped_column(Date)
    cutoff_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    coverage_explanation: Mapped[str | None] = mapped_column(String(1000))
    match_rule_version: Mapped[str] = mapped_column(String(50), default="payment-id-exact-v1")
    expected_basis: Mapped[str] = mapped_column(String(30))
    expected_currency: Mapped[str | None] = mapped_column(String(12))
    actual_basis: Mapped[str | None] = mapped_column(String(32))
    expected_amount: Mapped[str | None] = mapped_column(String(100))
    actual_amount: Mapped[str | None] = mapped_column(String(100))
    actual_currency: Mapped[str | None] = mapped_column(String(12))
    variance_formula: Mapped[str] = mapped_column(String(100))
    variance: Mapped[str | None] = mapped_column(String(100))
    match_status: Mapped[str] = mapped_column(String(16))
    coverage_status: Mapped[str] = mapped_column(String(16))
    aggregation_method: Mapped[str | None] = mapped_column(String(16))
    reason: Mapped[str | None] = mapped_column(String(2000))
    idempotency_key: Mapped[str] = mapped_column(String(100))
    request_sha256: Mapped[str] = mapped_column(String(64))
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class ReconciliationPayment(Base):
    """Source rows reviewed for one run; they are never copied or mutated."""

    __tablename__ = "reconciliation_payments"
    __table_args__ = (
        UniqueConstraint("run_id", "actual_payment_id", name="uq_reconciliation_payment_row"),
        CheckConstraint(
            "disposition IN ('included', 'candidate', 'excluded')",
            name="ck_reconciliation_payment_disposition",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("case_reconciliation_runs.id", ondelete="RESTRICT"), index=True
    )
    actual_payment_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payments.id", ondelete="RESTRICT"), index=True
    )
    disposition: Mapped[str] = mapped_column(String(16), default="included")
    reason: Mapped[str | None] = mapped_column(String(500))


class ReconciliationInvestigationEntry(Base):
    """Append-only Ops follow-up history tied to an exact comparison run."""

    __tablename__ = "reconciliation_investigation_entries"
    __table_args__ = (
        UniqueConstraint("case_id", "version", name="uq_reconciliation_investigation_version"),
        UniqueConstraint(
            "operations_team_id", "submission_id", name="uq_reconciliation_investigation_submission"
        ),
        CheckConstraint("version >= 1", name="ck_reconciliation_investigation_version"),
        CheckConstraint("length(request_sha256) = 64", name="ck_reconciliation_investigation_hash"),
        CheckConstraint(
            "status IN ('investigating', 'awaiting_finance', 'awaiting_payment', "
            "'accepted_difference', 'pending_review', 'changes_requested')",
            name="ck_reconciliation_investigation_status",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    submission_id: Mapped[str] = mapped_column(String(100))
    run_id: Mapped[UUID] = mapped_column(
        ForeignKey("case_reconciliation_runs.id", ondelete="RESTRICT"), index=True
    )
    run_version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(24))
    note: Mapped[str] = mapped_column(Text)
    note_format: Mapped[str] = mapped_column(String(16), default="plain", server_default="plain")
    review_of_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("reconciliation_investigation_entries.id", ondelete="RESTRICT")
    )
    finance_contact: Mapped[str | None] = mapped_column(String(200))
    evidence_reference: Mapped[str] = mapped_column(String(500))
    evidence_ids: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    request_sha256: Mapped[str] = mapped_column(String(64))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
