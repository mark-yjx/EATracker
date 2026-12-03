"""Team-maintained payroll dates. No dates or policies are inferred from free text."""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PayrollSettings(Base):
    __tablename__ = "payroll_settings"
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id"), primary_key=True
    )
    warning_days: Mapped[int | None] = mapped_column(Integer)
    escalation_contact: Mapped[str | None] = mapped_column(String(200))
    special_deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    special_label: Mapped[str | None] = mapped_column(String(120))
    special_source: Mapped[str | None] = mapped_column(String(500))
    version: Mapped[int] = mapped_column(Integer)
    __table_args__ = (
        CheckConstraint(
            "warning_days IS NULL OR (warning_days >= 0 AND warning_days <= 365)",
            name="ck_payroll_warning_days",
        ),
        CheckConstraint("version >= 1", name="ck_payroll_settings_version"),
        CheckConstraint(
            "(special_deadline IS NULL AND special_label IS NULL AND special_source IS NULL) OR "
            "(special_deadline IS NOT NULL AND special_label IS NOT NULL "
            "AND special_source IS NOT NULL)",
            name="ck_payroll_special_source",
        ),
    )


class PayrollCycle(Base):
    __tablename__ = "payroll_cycles"
    id: Mapped[UUID] = mapped_column(primary_key=True)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"), index=True)
    label: Mapped[str] = mapped_column(String(120))
    period_start: Mapped[date] = mapped_column(Date)
    period_end: Mapped[date] = mapped_column(Date)
    cutoff: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    pay_date: Mapped[date] = mapped_column(Date)
    source: Mapped[str] = mapped_column(String(500))
    active: Mapped[bool] = mapped_column(Boolean)
    version: Mapped[int] = mapped_column(Integer)
    __table_args__ = (
        CheckConstraint("period_end >= period_start", name="ck_payroll_cycle_period"),
        CheckConstraint(
            "pay_date >= (cutoff AT TIME ZONE 'Australia/Sydney')::date",
            name="ck_payroll_cycle_paydate",
        ).ddl_if(dialect="postgresql"),
        CheckConstraint("version >= 1", name="ck_payroll_cycle_version"),
    )


class CasePayrollCycle(Base):
    __tablename__ = "case_payroll_cycles"
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id"), primary_key=True)
    cycle_id: Mapped[UUID | None] = mapped_column(ForeignKey("payroll_cycles.id"), index=True)
