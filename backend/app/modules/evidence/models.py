from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class CaseEvidence(Base):
    """An immutable file revision. Replacing a file creates a new ID."""

    __tablename__ = "case_evidence"
    __table_args__ = (
        UniqueConstraint("case_id", "sha256", name="uq_case_evidence_content"),
        CheckConstraint("version = 1", name="ck_case_evidence_version"),
        CheckConstraint("size_bytes > 0 AND size_bytes <= 10485760", name="ck_case_evidence_size"),
        CheckConstraint("length(sha256) = 64", name="ck_case_evidence_hash"),
        CheckConstraint(
            "media_type IN ('application/pdf', 'image/png', 'image/jpeg')",
            name="ck_case_evidence_type",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id", ondelete="RESTRICT"), index=True)
    operations_team_id: Mapped[UUID] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT"), index=True
    )
    version: Mapped[int] = mapped_column(Integer, default=1)
    filename: Mapped[str] = mapped_column(String(200))
    media_type: Mapped[str] = mapped_column(String(80))
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    uploaded_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    content: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
