"""SQLAlchemy mappings for payment cases.

User and team references are UUIDs that point at the shared accounts tables.
Case and blocker IDs are integers.
"""

from datetime import date, datetime
from decimal import Decimal
from uuid import UUID, uuid4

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
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class PaymentIdSequence(Base):
    """Hands out the running number inside a Payment ID, once each."""

    __tablename__ = "payment_id_sequence"

    id: Mapped[int] = mapped_column(primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Case(Base):
    """One independently tracked expected payment obligation."""

    __tablename__ = "cases"

    id: Mapped[int] = mapped_column(primary_key=True)
    payment_id: Mapped[str] = mapped_column(String(32), unique=True)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"), index=True)

    # Required at creation
    subject: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(String(2000))

    # May be completed later. None means "not supplied"; it is never stored as zero.
    business_reference: Mapped[str | None] = mapped_column(String(100), index=True)
    approved_hours: Mapped[Decimal | None] = mapped_column(Numeric(10, 2))
    agreed_rate: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    work_start_date: Mapped[date | None] = mapped_column(Date)
    work_end_date: Mapped[date | None] = mapped_column(Date)
    expected_pay_cycle: Mapped[str | None] = mapped_column(String(50))
    ps_code: Mapped[str | None] = mapped_column(String(50))
    chartfield: Mapped[str | None] = mapped_column(String(100))

    stage: Mapped[str] = mapped_column(String(40), index=True)
    # The owner records responsibility. It never limits which colleagues can see the case.
    owner_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"), index=True)

    # Trusted metadata, always set by the server.
    source: Mapped[str] = mapped_column(String(30))
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    # Optimistic locking: every UPDATE carries "WHERE version = <loaded version>"
    # and raises StaleDataError if another request changed the row first.
    version: Mapped[int] = mapped_column(Integer)

    # Soft deletion (EA-57). A Deprecated Case keeps its business stage,
    # evidence and history permanently; it only leaves ordinary work lists.
    deprecated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    deprecated_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    deprecation_reason: Mapped[str | None] = mapped_column(String(1000))
    # When the Case last moved into Paid; cleared if it is moved back before Paid.
    # Completed-Case history is filtered on this instant (EA-57).
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    # Phase 3 R31: the evidenced date payment is expected, with where it came from.
    actual_paid_on: Mapped[date | None] = mapped_column(Date)
    financial_recheck_reason: Mapped[str | None] = mapped_column(String(1000))
    expected_payment_date: Mapped[date | None] = mapped_column(Date)
    expected_payment_date_source: Mapped[str | None] = mapped_column(String(300))

    __mapper_args__ = {"version_id_col": version}
    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_cases_version"),
        CheckConstraint(
            "approved_hours IS NULL OR approved_hours >= 0", name="ck_cases_approved_hours"
        ),
        CheckConstraint("agreed_rate IS NULL OR agreed_rate >= 0", name="ck_cases_agreed_rate"),
    )

    blockers: Mapped[list["CaseBlocker"]] = relationship(
        back_populates="case", order_by="CaseBlocker.id", lazy="selectin"
    )

    @property
    def open_blockers(self) -> list["CaseBlocker"]:
        return [blocker for blocker in self.blockers if blocker.resolved_at is None]


class CaseBlocker(Base):
    """Something holding a case up. Kept separate from the lifecycle stage."""

    __tablename__ = "case_blockers"

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id"), index=True)
    description: Mapped[str] = mapped_column(Text)
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    resolution_note: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(24), default="ordinary", server_default="ordinary")

    case: Mapped[Case] = relationship(back_populates="blockers")
    resolution_entries: Mapped[list["CaseBlockerResolution"]] = relationship(
        order_by="CaseBlockerResolution.case_version", lazy="selectin"
    )


class CaseBlockerResolution(Base):
    """Append-only resolution requests and independent supervisor decisions."""

    __tablename__ = "case_blocker_resolutions"
    __table_args__ = (
        UniqueConstraint(
            "operations_team_id", "submission_id", name="uq_blocker_resolution_submission"
        ),
        CheckConstraint(
            "status IN ('resolved', 'pending_review', 'approved', 'changes_requested')",
            name="ck_blocker_resolution_status",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    blocker_id: Mapped[int] = mapped_column(ForeignKey("case_blockers.id"), index=True)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"))
    submission_id: Mapped[str] = mapped_column(String(100))
    request_sha256: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(24))
    note: Mapped[str] = mapped_column(Text)
    note_format: Mapped[str] = mapped_column(String(16), default="plain")
    evidence_reference: Mapped[str] = mapped_column(String(500))
    evidence_ids: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    blocker_description: Mapped[str] = mapped_column(Text)
    review_of_id: Mapped[UUID | None] = mapped_column(ForeignKey("case_blocker_resolutions.id"))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    case_version: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


ACTION_ACTIVE, ACTION_COMPLETED = "active", "completed"


class CaseAction(Base):
    """The current next action of a case, and the completed ones before it (EA-48).

    At most one action per case is active (a partial unique index enforces it).
    Responsibility follows the case owner while the action is active; completing
    it records the owner at that moment, so later transfers never rewrite who was
    responsible. Completing an action never changes the case's stage, amounts or
    findings.
    """

    __tablename__ = "case_actions"
    __table_args__ = (
        CheckConstraint("status IN ('active', 'completed')", name="ck_case_actions_status"),
        # A deadline is always entered with its source, and a source never without one.
        CheckConstraint(
            "(deadline IS NULL) = (deadline_source IS NULL)", name="ck_case_actions_sourced"
        ),
        CheckConstraint(
            "(status = 'active' AND completed_at IS NULL AND completed_by_user_id IS NULL "
            "AND responsible_user_id_at_completion IS NULL) OR "
            "(status = 'completed' AND completed_at IS NOT NULL "
            "AND completed_by_user_id IS NOT NULL "
            "AND responsible_user_id_at_completion IS NOT NULL)",
            name="ck_case_actions_completion",
        ),
        Index(
            "uq_case_actions_one_active",
            "case_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
            sqlite_where=text("status = 'active'"),
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id"), index=True)
    description: Mapped[str] = mapped_column(String(500))
    # Exact UTC instant; user input and display use the Australia/Sydney timezone.
    deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deadline_source: Mapped[str | None] = mapped_column(String(500))  # e.g. a client email
    status: Mapped[str] = mapped_column(String(16))
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    updated_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    completed_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completion_note: Mapped[str | None] = mapped_column(String(1000))
    responsible_user_id_at_completion: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))


class IdempotencyKey(Base):
    """Remembers a write request so that a retry returns the original result."""

    __tablename__ = "idempotency_keys"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "operation", "key", name="uq_idempotency_keys_user_operation_key"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    operation: Mapped[str] = mapped_column(String(60))
    key: Mapped[str] = mapped_column(String(100))
    request_hash: Mapped[str] = mapped_column(String(64))
    resource_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LatePaymentPolicy(Base):
    """Append-only delayed-payment follow-up threshold versions (Phase 3 R31).

    No row means "not configured": no number of days is assumed.
    """

    __tablename__ = "late_payment_policies"
    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_late_payment_policy_version"),
        CheckConstraint(
            "follow_up_after_days >= 0 AND follow_up_after_days <= 365",
            name="ck_late_payment_policy_days",
        ),
        CheckConstraint("length(trim(reason)) > 0", name="ck_late_payment_policy_reason"),
    )

    version: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    follow_up_after_days: Mapped[int] = mapped_column(Integer)
    day_basis: Mapped[str] = mapped_column(String(40))
    decision_reference: Mapped[str | None] = mapped_column(String(300))
    reason: Mapped[str] = mapped_column(String(1000))
    changed_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    effective_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CaseFinancialEvent(Base):
    """Immutable explicit payment/completion/recheck decisions and retry receipts."""

    __tablename__ = "case_financial_events"
    __table_args__ = (
        UniqueConstraint("operations_team_id", "operation_id", name="uq_case_financial_operation"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"))
    operation_id: Mapped[str] = mapped_column(String(100))
    request_sha256: Mapped[str] = mapped_column(String(64))
    kind: Mapped[str] = mapped_column(String(40))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    case_version: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(String(1000))
    snapshot: Mapped[dict] = mapped_column(JSON)
    result: Mapped[dict] = mapped_column(JSON)
