"""Append-only drafts, fixed proposals and effective allocation snapshots.

Only ledger entries consume funds. Proposal events and draft saves never do.
There is intentionally no single pending proposal pointer on a payment.
"""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

HISTORY_TABLES = (
    "allocation_draft_revisions",
    "allocation_proposals",
    "allocation_proposal_lines",
    "allocation_proposal_events",
    "allocation_ledger_entries",
    "allocation_operations",
    "allocation_protections",
)


class AllocationDraftRevision(Base):
    __tablename__ = "allocation_draft_revisions"
    __table_args__ = (
        UniqueConstraint("draft_id", "version", name="uq_allocation_draft_version"),
        CheckConstraint("version >= 1", name="ck_allocation_draft_version"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    draft_id: Mapped[UUID] = mapped_column(index=True)
    version: Mapped[int]
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT")
    )
    owner_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    payment_id: Mapped[UUID] = mapped_column(ForeignKey("actual_payments.id", ondelete="RESTRICT"))
    # Retained resubmission lineage; trusted store validation binds it to the same payment.
    based_on_proposal_id: Mapped[UUID | None] = mapped_column(nullable=True)
    content: Mapped[dict] = mapped_column(JSON)
    material_editor_ids: Mapped[list[str]] = mapped_column(JSON)
    saved_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AllocationProposal(Base):
    __tablename__ = "allocation_proposals"
    __table_args__ = (
        CheckConstraint("base_version >= 0", name="ck_allocation_proposal_base"),
        CheckConstraint("length(source_token) = 64", name="ck_allocation_proposal_source"),
        CheckConstraint("currency = 'AUD'", name="ck_allocation_proposal_currency"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    payment_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payments.id", ondelete="RESTRICT"), index=True
    )
    draft_revision_id: Mapped[UUID] = mapped_column(
        ForeignKey("allocation_draft_revisions.id", ondelete="RESTRICT")
    )
    base_version: Mapped[int]
    source_token: Mapped[str] = mapped_column(String(64))
    currency: Mapped[str] = mapped_column(String(3))
    changed_case_ids: Mapped[list[int]] = mapped_column(JSON)
    material_editor_ids: Mapped[list[str]] = mapped_column(JSON)
    submitted_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    requires_review: Mapped[bool] = mapped_column(Boolean)
    reason: Mapped[str] = mapped_column(String(2000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AllocationProposalLine(Base):
    __tablename__ = "allocation_proposal_lines"
    __table_args__ = (
        UniqueConstraint("proposal_id", "case_id", name="uq_allocation_proposal_case"),
        # Bounded integer cents avoid SQLite's binary-float affinity and
        # PostgreSQL NUMERIC silently rounding before a CHECK can inspect it.
        CheckConstraint(
            "amount_minor > 0 AND amount_minor <= 999999999999999999",
            name="ck_allocation_line_positive",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    proposal_id: Mapped[UUID] = mapped_column(
        ForeignKey("allocation_proposals.id", ondelete="RESTRICT"), index=True
    )
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    amount_minor: Mapped[int] = mapped_column(BigInteger)
    attribution: Mapped[str] = mapped_column(String(2000))


class AllocationProposalEvent(Base):
    __tablename__ = "allocation_proposal_events"
    __table_args__ = (
        UniqueConstraint("proposal_id", "version", name="uq_allocation_proposal_event_version"),
        CheckConstraint("version >= 1", name="ck_allocation_event_version"),
        CheckConstraint(
            "status IN ('ready', 'pending_review', 'applied', 'returned', "
            "'rejected_issue_remains', 'rejected_original_preserved', 'withdrawn', 'needs_update')",
            name="ck_allocation_event_status",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    proposal_id: Mapped[UUID] = mapped_column(
        ForeignKey("allocation_proposals.id", ondelete="RESTRICT"), index=True
    )
    version: Mapped[int]
    status: Mapped[str] = mapped_column(String(32))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    reason: Mapped[str] = mapped_column(String(2000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AllocationLedgerEntry(Base):
    __tablename__ = "allocation_ledger_entries"
    __table_args__ = (
        UniqueConstraint("payment_id", "version", name="uq_allocation_ledger_version"),
        UniqueConstraint("proposal_id", name="uq_allocation_ledger_proposal"),
        CheckConstraint("version >= 1", name="ck_allocation_ledger_version"),
        CheckConstraint("length(source_token) = 64", name="ck_allocation_ledger_source"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT")
    )
    payment_id: Mapped[UUID] = mapped_column(
        ForeignKey("actual_payments.id", ondelete="RESTRICT"), index=True
    )
    version: Mapped[int]
    proposal_id: Mapped[UUID] = mapped_column(
        ForeignKey("allocation_proposals.id", ondelete="RESTRICT")
    )
    source_token: Mapped[str] = mapped_column(String(64))
    applied_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AllocationOperation(Base):
    __tablename__ = "allocation_operations"
    __table_args__ = (
        UniqueConstraint("operations_team_id", "operation_id", name="uq_allocation_operation"),
        CheckConstraint("length(request_sha256) = 64", name="ck_allocation_operation_hash"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT")
    )
    operation_id: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(32))
    request_sha256: Mapped[str] = mapped_column(String(64))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    result: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class AllocationProtection(Base):
    """Permanent dependencies recorded by approval/completion services in their transaction."""

    __tablename__ = "allocation_protections"
    __table_args__ = (
        UniqueConstraint("ledger_entry_id", "case_id", name="uq_allocation_protection"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    ledger_entry_id: Mapped[UUID] = mapped_column(
        ForeignKey("allocation_ledger_entries.id", ondelete="RESTRICT")
    )
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"))
    conclusion_reference: Mapped[str] = mapped_column(String(200))
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
