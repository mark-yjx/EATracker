from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class EmailIntakeMessage(Base):
    __tablename__ = "email_intake_messages"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    received_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    recipient: Mapped[str] = mapped_column(String(254))
    message_id: Mapped[str] = mapped_column(String(500))
    sender: Mapped[str] = mapped_column(String(500))
    subject: Mapped[str] = mapped_column(String(500))
    sha256: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int]
    raw_content: Mapped[bytes] = mapped_column(LargeBinary)
    issues: Mapped[list[str]] = mapped_column(JSON)
    __table_args__ = (
        UniqueConstraint("operations_team_id", "sha256", name="uq_email_intake_content"),
        CheckConstraint("length(sha256) = 64", name="ck_email_intake_hash"),
        CheckConstraint("size_bytes > 0 AND size_bytes <= 15728640", name="ck_email_intake_size"),
    )


class EmailIntakeDelivery(Base):
    __tablename__ = "email_intake_deliveries"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT")
    )
    delivery_key: Mapped[str] = mapped_column(String(128))
    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("email_intake_messages.id", ondelete="RESTRICT"), index=True
    )
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        UniqueConstraint("operations_team_id", "delivery_key", name="uq_email_intake_delivery"),
    )


class EmailIntakePart(Base):
    __tablename__ = "email_intake_parts"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("email_intake_messages.id", ondelete="RESTRICT"), index=True
    )
    position: Mapped[int]
    filename: Mapped[str] = mapped_column(String(200))
    media_type: Mapped[str] = mapped_column(String(127))
    sha256: Mapped[str] = mapped_column(String(64))
    size_bytes: Mapped[int]
    content: Mapped[bytes] = mapped_column(LargeBinary)
    review_kind: Mapped[str] = mapped_column(String(32))
    text: Mapped[str] = mapped_column(Text)
    issues: Mapped[list[str]] = mapped_column(JSON)
    __table_args__ = (
        UniqueConstraint("message_id", "position", name="uq_email_intake_part_position"),
        CheckConstraint("length(sha256) = 64", name="ck_email_intake_part_hash"),
        CheckConstraint(
            "review_kind IN ('csv', 'xlsx', 'text', 'pdf_text', 'manual_review')",
            name="ck_email_intake_part_kind",
        ),
    )


class EmailIntakePreview(Base):
    """Immutable provenance, including the human's corrected input; never overwrite a source."""

    __tablename__ = "email_intake_previews"

    import_id: Mapped[UUID] = mapped_column(
        ForeignKey("case_import_batches.id", ondelete="RESTRICT"), primary_key=True
    )
    message_id: Mapped[UUID] = mapped_column(
        ForeignKey("email_intake_messages.id", ondelete="RESTRICT"), index=True
    )
    part_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("email_intake_parts.id", ondelete="RESTRICT")
    )
    source_kind: Mapped[str] = mapped_column(String(32))
    reviewed_content: Mapped[bytes | None] = mapped_column(LargeBinary)
    review_note: Mapped[str | None] = mapped_column(String(2000))
    __table_args__ = (
        CheckConstraint(
            "(source_kind = 'attachment' AND part_id IS NOT NULL "
            "AND reviewed_content IS NULL AND review_note IS NULL) OR "
            "(source_kind = 'reviewed_csv' AND reviewed_content IS NOT NULL "
            "AND review_note IS NOT NULL)",
            name="ck_email_intake_preview_source",
        ),
    )
