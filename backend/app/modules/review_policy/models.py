from datetime import datetime
from decimal import Decimal
from uuid import UUID

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Numeric,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ReviewPolicyRevision(Base):
    """An immutable system-wide review policy revision."""

    __tablename__ = "review_policy_revisions"

    version: Mapped[int] = mapped_column(primary_key=True)
    submission_id: Mapped[str] = mapped_column(String(100))
    request_sha256: Mapped[str] = mapped_column(String(64))
    amount_basis: Mapped[str | None] = mapped_column(String(40))
    currency: Mapped[str | None] = mapped_column(String(3))
    threshold: Mapped[Decimal | None] = mapped_column(Numeric(14, 2))
    boundary: Mapped[str | None] = mapped_column(String(32))
    confirmed: Mapped[bool] = mapped_column(Boolean)
    confirmation_reference: Mapped[str | None] = mapped_column(String(500))
    reason: Mapped[str] = mapped_column(String(1000))
    changed_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # NULL on pre-governance rows means effective at their original creation time.
    effective_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_review_policy_version"),
        CheckConstraint("length(trim(submission_id)) > 0", name="ck_review_policy_submission"),
        CheckConstraint("length(request_sha256) = 64", name="ck_review_policy_request_hash"),
        CheckConstraint(
            "(confirmed IS FALSE AND amount_basis IS NULL AND currency IS NULL "
            "AND threshold IS NULL "
            "AND boundary IS NULL AND confirmation_reference IS NULL) OR "
            "(confirmed IS TRUE AND amount_basis IN ('absolute_variance', 'actual_payment_amount') "
            "AND length(currency) = 3 AND currency = upper(currency) AND threshold > 0 "
            "AND boundary IN ('greater_than', 'greater_than_or_equal') "
            "AND length(trim(confirmation_reference)) > 0)",
            name="ck_review_policy_confirmation",
        ),
        CheckConstraint("length(trim(reason)) > 0", name="ck_review_policy_reason"),
        UniqueConstraint("submission_id", name="uq_review_policy_submission"),
    )


class PsCodePolicyRevision(Base):
    __tablename__ = "ps_code_policy_revisions"

    version: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    required_from_stage: Mapped[str | None] = mapped_column(String(40))
    decision_reference: Mapped[str] = mapped_column(String(500))
    reason: Mapped[str] = mapped_column(String(1000))
    changed_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    effective_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("version >= 1", name="ck_ps_policy_version"),
        CheckConstraint(
            "required_from_stage IS NULL OR required_from_stage IN "
            "('Requested', 'Approved', 'Submitted to HR', "
            "'Payroll Processing', 'Paid', 'Reconciled')",
            name="ck_ps_policy_stage",
        ),
        CheckConstraint("length(trim(reason)) > 0", name="ck_ps_policy_reason"),
        CheckConstraint("length(trim(decision_reference)) > 0", name="ck_ps_policy_reference"),
    )


class PolicyPreview(Base):
    """A frozen draft revision; editing appends another revision and invalidates this one."""

    __tablename__ = "policy_previews"

    id: Mapped[UUID] = mapped_column(primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(index=True)
    draft_version: Mapped[int] = mapped_column()
    policy_kind: Mapped[str] = mapped_column(String(20))
    expected_version: Mapped[int] = mapped_column()
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    before_values: Mapped[dict] = mapped_column(JSON)
    proposed_values: Mapped[dict] = mapped_column(JSON)
    impact: Mapped[dict] = mapped_column(JSON)
    state_sha256: Mapped[str] = mapped_column(String(64))
    preview_sha256: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str] = mapped_column(String(1000))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    effective_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("draft_id", "draft_version", name="uq_policy_draft_revision"),
        CheckConstraint("draft_version > 0 AND expected_version >= 0", name="ck_preview_versions"),
        CheckConstraint(
            "policy_kind IN ('review', 'late_payment', 'ps_code')", name="ck_preview_kind"
        ),
        CheckConstraint("length(preview_sha256) = 64", name="ck_preview_hash"),
    )


class PolicyPublication(Base):
    __tablename__ = "policy_publications"

    submission_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    preview_id: Mapped[UUID] = mapped_column(ForeignKey("policy_previews.id"), unique=True)
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    request_sha256: Mapped[str] = mapped_column(String(64))
    policy_kind: Mapped[str] = mapped_column(String(20))
    version: Mapped[int] = mapped_column()
    effective_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("policy_kind", "version", name="uq_policy_publication_version"),
    )
