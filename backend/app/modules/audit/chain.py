"""Canonical hash-chain primitives for append-only audit history."""

import hashlib
import json
from datetime import UTC
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.modules.audit.models import (
    AuditChainEntry,
    AuditChainMetadata,
    AuditEvent,
    CheckpointOutbox,
)

GENESIS_HASH = "0" * 64
CHAIN_FORMAT = "donut-audit-jcs-v1"


def canonical_payload(
    event: AuditEvent,
    chain_id: UUID,
    sequence: int,
    previous_hash: str,
    *,
    sqlite_utc_timestamp: bool = False,
) -> str:
    """Return the one stable UTF-8 JSON representation used by writers/verifiers."""
    occurred_at = event.occurred_at
    if occurred_at.tzinfo is None or occurred_at.utcoffset() is None:
        # SQLAlchemy's SQLite test backend strips tzinfo from an already trusted UTC
        # server timestamp; the append service validates awareness before persistence.
        if not sqlite_utc_timestamp:
            raise ValueError("Audit event timestamps must be timezone-aware.")
        occurred_at = occurred_at.replace(tzinfo=UTC)
    payload = {
        "actor_user_id": str(event.actor_user_id),
        "after_values": event.after_values,
        "before_values": event.before_values,
        "entity_id": event.entity_id,
        "entity_kind": event.entity_kind,
        "event_id": str(event.id),
        "event_type": event.event_type,
        "chain_id": str(chain_id),
        "encoding_version": CHAIN_FORMAT,
        "occurred_at": occurred_at.astimezone(UTC).isoformat(timespec="microseconds"),
        "operations_team_id": str(event.operations_team_id) if event.operations_team_id else None,
        "previous_hash": previous_hash,
        "reason": event.reason,
        "sequence": sequence,
    }
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def event_digest(payload: str) -> str:
    return hashlib.sha256(b"DONUT-AUDIT-EVENT\0v1\0" + payload.encode("utf-8")).hexdigest()


def _serialize_chain_writes(db: Session) -> None:
    # PostgreSQL serializes writers for the duration of the caller's transaction.
    # SQLite's write transaction serializes inserts; this branch is for unit tests.
    if db.bind is not None and db.bind.dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(724911, 7)"))


def append_chain_entry(db: Session, event: AuditEvent) -> AuditChainEntry:
    """Append chain row and outbox item in the same transaction as the event."""
    if event.id is None:
        raise ValueError("Audit event must be flushed before it is chained.")
    _serialize_chain_writes(db)
    sequence = (db.scalar(select(func.max(AuditChainEntry.sequence))) or 0) + 1
    chain_id = db.scalar(
        select(AuditChainMetadata.chain_id).where(AuditChainMetadata.singleton_id == 1)
    )
    if chain_id is None:
        raise RuntimeError("Audit chain metadata is missing.")
    previous_hash = (
        db.scalar(
            select(AuditChainEntry.event_hash).order_by(AuditChainEntry.sequence.desc()).limit(1)
        )
        or GENESIS_HASH
    )
    payload = canonical_payload(event, chain_id, sequence, previous_hash)
    entry = AuditChainEntry(
        sequence=sequence,
        chain_id=chain_id,
        audit_event_id=event.id,
        previous_hash=previous_hash,
        event_hash=event_digest(payload),
        canonical_payload=payload,
        created_at=event.occurred_at,
    )
    db.add(entry)
    db.flush()
    db.add(
        CheckpointOutbox(
            chain_sequence=sequence,
            status="pending",
            attempts=0,
            created_at=event.occurred_at,
        )
    )
    db.flush()
    return entry


def verify_chain(db: Session) -> tuple[bool, int | None]:
    """Verify canonical bytes, digest, sequence and previous-hash linkage."""
    previous_hash = GENESIS_HASH
    expected_sequence = 1
    metadata = db.get(AuditChainMetadata, 1)
    if metadata is None:
        return False, 1
    rows = db.scalars(select(AuditChainEntry).order_by(AuditChainEntry.sequence))
    for entry in rows:
        if entry.sequence != expected_sequence or entry.previous_hash != previous_hash:
            return False, entry.sequence
        if entry.chain_id != metadata.chain_id:
            return False, entry.sequence
        if event_digest(entry.canonical_payload) != entry.event_hash:
            return False, entry.sequence
        try:
            payload = json.loads(entry.canonical_payload)
        except (TypeError, json.JSONDecodeError):
            return False, entry.sequence
        if (
            not isinstance(payload, dict)
            or payload.get("previous_hash") != previous_hash
            or payload.get("encoding_version") != CHAIN_FORMAT
            or payload.get("sequence") != entry.sequence
            or payload.get("chain_id") != str(entry.chain_id)
        ):
            return False, entry.sequence
        event = db.get(AuditEvent, entry.audit_event_id)
        if (
            event is None
            or canonical_payload(
                event,
                entry.chain_id,
                entry.sequence,
                previous_hash,
                sqlite_utc_timestamp=db.bind is not None and db.bind.dialect.name == "sqlite",
            )
            != entry.canonical_payload
        ):
            return False, entry.sequence
        previous_hash = entry.event_hash
        expected_sequence += 1
    return True, None
