"""SQLAlchemy mappings for versioned EA rules and calculation snapshots."""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.types import ExactMoney


class CalculationRuleVersion(Base):
    __tablename__ = "calculation_rule_versions"

    id: Mapped[int] = mapped_column(primary_key=True)
    version: Mapped[str] = mapped_column(String(50), unique=True)
    ea_rate: Mapped[Decimal] = mapped_column(Numeric(12, 4))
    effective_from: Mapped[date] = mapped_column(Date)
    effective_to: Mapped[date] = mapped_column(Date)
    business_validation_status: Mapped[str] = mapped_column(String(30))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    source_reference: Mapped[str | None] = mapped_column(String(500), nullable=True)
    formula_version: Mapped[str] = mapped_column(String(50), default="above-ea-v1")
    rounding_version: Mapped[str] = mapped_column(String(50), default="half-up-cents-v1")
    supersedes_rule_id: Mapped[int | None] = mapped_column(
        ForeignKey(
            "calculation_rule_versions.id",
            ondelete="RESTRICT",
            name="fk_calculation_rule_versions_supersedes",
        ),
        nullable=True,
    )
    __table_args__ = (
        CheckConstraint("ea_rate > 0", name="ck_calculation_rules_positive_rate"),
        CheckConstraint(
            "effective_to >= effective_from", name="ck_calculation_rules_effective_dates"
        ),
        CheckConstraint(
            "business_validation_status IN ('confirmed', 'demonstrator', 'pending')",
            name="ck_calculation_rules_business_validation_status",
        ),
        Index("ix_calculation_rules_effective_dates", "effective_from", "effective_to"),
    )


class EARuleLifecycleEvent(Base):
    """Append-only state transition for an immutable EA rule revision."""

    __tablename__ = "ea_rule_lifecycle_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    rule_id: Mapped[int] = mapped_column(
        ForeignKey("calculation_rule_versions.id", ondelete="RESTRICT"), index=True
    )
    lifecycle_version: Mapped[int] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(String(16))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    audit_event_id: Mapped[UUID] = mapped_column(
        ForeignKey("audit_events.id", ondelete="RESTRICT"), unique=True
    )
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str] = mapped_column(String(2000))
    validation_evidence: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    __table_args__ = (
        UniqueConstraint("rule_id", "lifecycle_version", name="uq_ea_rule_lifecycle_version"),
        CheckConstraint("lifecycle_version >= 1", name="ck_ea_rule_lifecycle_version"),
        CheckConstraint(
            "action IN ('created', 'validated', 'published', 'retired')",
            name="ck_ea_rule_lifecycle_action",
        ),
    )


class CalculationResult(Base):
    __tablename__ = "calculation_results"

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    calculation_version: Mapped[int] = mapped_column(Integer)
    case_version: Mapped[int] = mapped_column(Integer)

    approved_hours: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
    agreed_rate: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    work_start_date: Mapped[date | None] = mapped_column(Date)
    work_end_date: Mapped[date | None] = mapped_column(Date)

    rule_version_id: Mapped[int | None] = mapped_column(
        ForeignKey("calculation_rule_versions.id", ondelete="RESTRICT")
    )
    rule_version: Mapped[str | None] = mapped_column(String(50))
    ea_rate: Mapped[Decimal | None] = mapped_column(Numeric(12, 4))
    rule_effective_from: Mapped[date | None] = mapped_column(Date)
    rule_effective_to: Mapped[date | None] = mapped_column(Date)
    rule_business_validation_status: Mapped[str | None] = mapped_column(String(30))

    agreed_amount: Mapped[Decimal | None] = mapped_column(ExactMoney())
    base_ea: Mapped[Decimal | None] = mapped_column(ExactMoney())
    above_ea: Mapped[Decimal | None] = mapped_column(ExactMoney())
    formula_version: Mapped[str] = mapped_column(String(50))
    formula_expression: Mapped[str] = mapped_column(String(500))
    rounding_mode: Mapped[str] = mapped_column(String(30))
    rounding_scale: Mapped[int] = mapped_column(Integer)
    calculation_steps: Mapped[list[dict]] = mapped_column(JSON)
    validation_status: Mapped[str] = mapped_column(String(30))
    validation_issues: Mapped[list[dict]] = mapped_column(JSON)

    calculated_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    calculated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint(
            "case_id", "calculation_version", name="uq_calculation_results_case_version"
        ),
        CheckConstraint("calculation_version >= 1", name="ck_calculation_version"),
        CheckConstraint("case_version >= 1", name="ck_calculation_case_version"),
        CheckConstraint("rounding_scale = 2", name="ck_calculation_rounding_scale"),
        CheckConstraint(
            "(rule_version_id IS NULL AND rule_version IS NULL AND ea_rate IS NULL "
            "AND rule_effective_from IS NULL AND rule_effective_to IS NULL) OR "
            "(rule_version_id IS NOT NULL AND rule_version IS NOT NULL AND ea_rate IS NOT NULL "
            "AND rule_effective_from IS NOT NULL AND rule_effective_to IS NOT NULL)",
            name="ck_calculation_rule_snapshot_complete",
        ),
        CheckConstraint(
            "(agreed_amount IS NULL AND base_ea IS NULL AND above_ea IS NULL) OR "
            "(agreed_amount IS NOT NULL AND base_ea IS NOT NULL AND above_ea IS NOT NULL)",
            name="ck_calculation_amounts_complete",
        ),
        CheckConstraint(
            "validation_status != 'valid' OR agreed_amount IS NOT NULL",
            name="ck_calculation_valid_has_amounts",
        ),
        CheckConstraint(
            "validation_status IN ('valid', 'review_required', 'invalid')",
            name="ck_calculation_validation_status",
        ),
        CheckConstraint(
            "rule_business_validation_status IS NULL OR "
            "rule_business_validation_status IN ('confirmed', 'demonstrator', 'pending')",
            name="ck_calculation_rule_business_validation_status",
        ),
        Index("ix_calculation_results_case_time", "case_id", "calculated_at", "id"),
    )
