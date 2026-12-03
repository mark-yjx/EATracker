from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import JSON, CheckConstraint, DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    entity_kind: Mapped[str] = mapped_column(String(16))
    entity_id: Mapped[str] = mapped_column(String(128))
    event_type: Mapped[str] = mapped_column(String(64))
    actor_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    operations_team_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("operations_teams.id", ondelete="RESTRICT")
    )
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    before_values: Mapped[dict] = mapped_column(JSON)
    after_values: Mapped[dict] = mapped_column(JSON)
    reason: Mapped[str | None] = mapped_column(String(2000))
    __table_args__ = (
        CheckConstraint(
            "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', "
            "'reconciliation', 'payroll', 'email_intake', 'review_policy', 'allocation', "
            "'late_policy', 'ps_policy')",
            name="ck_audit_entity_kind",
        ),
        CheckConstraint(
            "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
            "(entity_kind = 'payment_import' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'reconciliation' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'payroll' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'email_intake' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'allocation' AND operations_team_id IS NOT NULL) OR "
            "entity_kind IN ('ea_rule', 'review_policy') OR "
            "(entity_kind IN ('late_policy', 'ps_policy') AND operations_team_id IS NULL)",
            name="ck_audit_team_scope",
        ),
        Index("ix_audit_entity_time", "entity_kind", "entity_id", "occurred_at", "id"),
    )


class AuditChainEntry(Base):
    """Immutable, globally ordered digest record for an audit event."""

    __tablename__ = "audit_chain_entries"

    sequence: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    chain_id: Mapped[UUID] = mapped_column()
    audit_event_id: Mapped[UUID] = mapped_column(
        ForeignKey("audit_events.id", ondelete="RESTRICT"), unique=True
    )
    previous_hash: Mapped[str] = mapped_column(String(64))
    event_hash: Mapped[str] = mapped_column(String(64), unique=True)
    canonical_payload: Mapped[str] = mapped_column(String(65536))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        CheckConstraint("sequence > 0", name="ck_audit_chain_sequence_positive"),
        CheckConstraint("length(previous_hash) = 64", name="ck_audit_chain_previous_hash"),
        CheckConstraint("length(event_hash) = 64", name="ck_audit_chain_event_hash"),
        Index("ix_audit_chain_event", "audit_event_id"),
    )


class CheckpointOutbox(Base):
    """Transactional work queue; storage I/O runs after the business transaction."""

    __tablename__ = "audit_checkpoint_outbox"

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    chain_sequence: Mapped[int] = mapped_column(
        ForeignKey("audit_chain_entries.sequence", ondelete="RESTRICT"), unique=True
    )
    status: Mapped[str] = mapped_column(String(16), default="pending")
    attempts: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    delivered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    object_key: Mapped[str | None] = mapped_column(String(512))
    object_version_id: Mapped[str | None] = mapped_column(String(256))
    last_error_code: Mapped[str | None] = mapped_column(String(64))
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'anchored', 'failed')", name="ck_checkpoint_outbox_status"
        ),
        CheckConstraint("attempts >= 0", name="ck_checkpoint_outbox_attempts"),
        Index("ix_checkpoint_outbox_status_created", "status", "created_at"),
    )


class AuditChainMetadata(Base):
    """Stable identity for this database's append-only audit chain."""

    __tablename__ = "audit_chain_metadata"

    singleton_id: Mapped[int] = mapped_column(primary_key=True)
    chain_id: Mapped[UUID] = mapped_column(unique=True)
    encoding_version: Mapped[str] = mapped_column(String(32), default="donut-audit-jcs-v1")
