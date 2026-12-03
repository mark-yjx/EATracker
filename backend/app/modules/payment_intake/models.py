"""Reviewable actual-payment previews (Phase 3 package 03).

A preview stores interpreted rows and their classification against existing
payment evidence. It creates no payment. Confirmation writes the existing
`actual_payment_imports` / `actual_payments` evidence tables in one transaction
and links the preview to that import.
"""

from datetime import date, datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

PREVIEWED, CONFIRMED = "previewed", "confirmed"
# new: a payment not seen before. repeat: same identity and business content as an
# existing payment (reused, never added again). source_conflict: same identity,
# changed business content. possible_duplicate: similar person/amount/date without a
# reliable identity; a person decides. invalid: cannot be read.
ROW_STATUSES = ("new", "repeat", "source_conflict", "possible_duplicate", "invalid")


class PaymentIntakeBatch(Base):
    __tablename__ = "payment_intake_batches"
    __table_args__ = (
        CheckConstraint("status IN ('previewed', 'confirmed')", name="ck_payment_intake_status"),
        CheckConstraint("file_format IN ('csv', 'xlsx', 'email')", name="ck_payment_intake_format"),
        CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_payment_intake_coverage",
        ),
        CheckConstraint("length(source_sha256) = 64", name="ck_payment_intake_hash"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"), index=True)
    source_name: Mapped[str] = mapped_column(String(120))
    source_context: Mapped[str] = mapped_column(String(300))
    source_kind: Mapped[str] = mapped_column(String(16))
    amount_basis: Mapped[str] = mapped_column(String(32))
    currency: Mapped[str | None] = mapped_column(String(12))
    period_start: Mapped[date | None] = mapped_column(Date)
    period_end: Mapped[date | None] = mapped_column(Date)
    cutoff_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    coverage_status: Mapped[str] = mapped_column(String(16))
    file_name: Mapped[str] = mapped_column(String(255))
    file_format: Mapped[str] = mapped_column(String(8))
    source_sha256: Mapped[str] = mapped_column(String(64))
    email_message_id: Mapped[UUID | None] = mapped_column(ForeignKey("email_intake_messages.id"))
    review_note: Mapped[str | None] = mapped_column(String(2000))
    status: Mapped[str] = mapped_column(String(16))
    row_count: Mapped[int] = mapped_column(Integer)
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    confirmed_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmation_sha256: Mapped[str | None] = mapped_column(String(64))
    import_id: Mapped[UUID | None] = mapped_column(ForeignKey("actual_payment_imports.id"))


class PaymentIntakeRow(Base):
    __tablename__ = "payment_intake_rows"
    __table_args__ = (
        UniqueConstraint("batch_id", "row_number", name="uq_payment_intake_row_number"),
        CheckConstraint(
            "status IN ('new', 'repeat', 'source_conflict', 'possible_duplicate', 'invalid')",
            name="ck_payment_intake_row_status",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    batch_id: Mapped[UUID] = mapped_column(
        ForeignKey("payment_intake_batches.id", ondelete="RESTRICT"), index=True
    )
    row_number: Mapped[int] = mapped_column(Integer)
    location: Mapped[str] = mapped_column(String(100))
    original: Mapped[dict] = mapped_column(JSON)
    values: Mapped[dict] = mapped_column(JSON)
    normalizations: Mapped[list] = mapped_column(JSON)
    errors: Mapped[dict] = mapped_column(JSON)
    issues: Mapped[list] = mapped_column(JSON)
    provenance: Mapped[dict] = mapped_column(JSON)
    status: Mapped[str] = mapped_column(String(24))
    external_row_id: Mapped[str | None] = mapped_column(String(200))
    reliable_identity: Mapped[bool] = mapped_column(Boolean)
    content_sha256: Mapped[str | None] = mapped_column(String(64))
    match_payment_id: Mapped[UUID | None] = mapped_column(ForeignKey("actual_payments.id"))
    similar_payment_ids: Mapped[list] = mapped_column(JSON)
    similar_row_numbers: Mapped[list] = mapped_column(JSON)
    case_matches: Mapped[list] = mapped_column(JSON)
    decision: Mapped[str | None] = mapped_column(String(24))
    actual_payment_id: Mapped[UUID | None] = mapped_column(ForeignKey("actual_payments.id"))
