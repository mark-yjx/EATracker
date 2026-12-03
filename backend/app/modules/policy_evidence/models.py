"""Evidence jobs (an operational outbox) and the insert-only proof, verification and
bulletin histories. The insert-only tables are protected by migration 0034."""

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


class PolicyEvidenceJob(Base):
    """One object to retain. Status and attempts change; the bytes never do."""

    __tablename__ = "policy_evidence_jobs"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    subject_kind: Mapped[str] = mapped_column(String(20))
    subject_ref: Mapped[str] = mapped_column(String(80))
    object_key: Mapped[str] = mapped_column(String(300), unique=True)
    body: Mapped[str] = mapped_column(Text)
    content_sha256: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(20), default="pending")
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    last_error_code: Mapped[str | None] = mapped_column(String(64))
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint(
            "subject_kind IN ('policy_revision', 'bulletin')", name="ck_evidence_job_subject"
        ),
        CheckConstraint("status IN ('pending', 'retained')", name="ck_evidence_job_status"),
        CheckConstraint("length(content_sha256) = 64", name="ck_evidence_job_hash"),
        UniqueConstraint("subject_kind", "subject_ref", name="uq_evidence_job_subject"),
    )


class PolicyEvidenceProof(Base):
    """A successful write plus exact read-back and retention check."""

    __tablename__ = "policy_evidence_proofs"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    job_id: Mapped[UUID] = mapped_column(ForeignKey("policy_evidence_jobs.id"), unique=True)
    object_key: Mapped[str] = mapped_column(String(300))
    object_version_id: Mapped[str] = mapped_column(String(200))
    content_sha256: Mapped[str] = mapped_column(String(64))
    lock_mode: Mapped[str] = mapped_column(String(20))
    retain_until: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    storage_mode: Mapped[str] = mapped_column(String(20))
    assurance: Mapped[str] = mapped_column(String(40))
    custodian: Mapped[str | None] = mapped_column(String(200))
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("storage_mode IN ('moto', 's3')", name="ck_evidence_proof_storage"),
        CheckConstraint(
            "(storage_mode = 's3' AND assurance = 'locked_retention_verified') OR "
            "(storage_mode = 'moto' AND assurance = 'mock_only')",
            name="ck_evidence_proof_assurance",
        ),
    )


class PolicyEvidenceVerification(Base):
    """The result of one independent verification run."""

    __tablename__ = "policy_evidence_verifications"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    status: Mapped[str] = mapped_column(String(20))
    assurance: Mapped[str] = mapped_column(String(40))
    summary: Mapped[dict] = mapped_column(JSON)
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint(
            "status IN ('verified', 'pending', 'conflict', 'unavailable', 'not_configured')",
            name="ck_evidence_verification_status",
        ),
    )


class PolicyBulletin(Base):
    """A weekly internal snapshot. A correction is a new linked row."""

    __tablename__ = "policy_bulletins"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    period_key: Mapped[str] = mapped_column(String(10))
    revision: Mapped[int] = mapped_column(Integer)
    supersedes_id: Mapped[UUID | None] = mapped_column(ForeignKey("policy_bulletins.id"))
    period_start: Mapped[date] = mapped_column(Date)
    period_end: Mapped[date] = mapped_column(Date)
    content: Mapped[dict] = mapped_column(JSON)
    content_sha256: Mapped[str] = mapped_column(String(64))
    correction_reason: Mapped[str | None] = mapped_column(String(1000))
    created_by_user_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        UniqueConstraint("period_key", "revision", name="uq_policy_bulletin_period_revision"),
        CheckConstraint("revision >= 1", name="ck_policy_bulletin_revision"),
        CheckConstraint(
            "(revision = 1 AND supersedes_id IS NULL AND correction_reason IS NULL) OR "
            "(revision > 1 AND supersedes_id IS NOT NULL "
            "AND length(trim(correction_reason)) > 0)",
            name="ck_policy_bulletin_correction",
        ),
        CheckConstraint("length(content_sha256) = 64", name="ck_policy_bulletin_hash"),
    )
