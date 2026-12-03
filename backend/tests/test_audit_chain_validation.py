"""A damaged audit chain must return a conflict, including malformed canonical payloads."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.modules.audit import chain
from app.modules.audit.models import AuditChainEntry, AuditEvent


@pytest.fixture
def history():
    chain_id = uuid4()
    event = AuditEvent(
        id=uuid4(),
        actor_user_id=uuid4(),
        operations_team_id=None,
        entity_kind="case",
        entity_id="12",
        event_type="case.updated",
        occurred_at=datetime(2026, 11, 13, tzinfo=UTC),
        before_values={},
        after_values={"stage": "Approved"},
        reason=None,
    )
    payload = chain.canonical_payload(event, chain_id, 1, chain.GENESIS_HASH)
    entry = AuditChainEntry(
        sequence=1,
        chain_id=chain_id,
        audit_event_id=event.id,
        previous_hash=chain.GENESIS_HASH,
        event_hash=chain.event_digest(payload),
        canonical_payload=payload,
        created_at=event.occurred_at,
    )
    db = MagicMock()
    db.bind.dialect.name = "postgresql"
    db.get.side_effect = [SimpleNamespace(chain_id=chain_id), event]
    db.scalars.return_value = [entry]
    return db, event, entry


def test_valid_chain_matches_the_original_persisted_event(history):
    assert chain.verify_chain(history[0]) == (True, None)


def test_untrusted_naive_event_timestamp_is_rejected_but_sqlite_readback_is_explicit(history):
    _, event, entry = history
    event.occurred_at = event.occurred_at.replace(tzinfo=None)
    with pytest.raises(ValueError, match="timezone-aware"):
        chain.canonical_payload(event, entry.chain_id, 1, chain.GENESIS_HASH)
    assert (
        chain.canonical_payload(
            event, entry.chain_id, 1, chain.GENESIS_HASH, sqlite_utc_timestamp=True
        )
        == entry.canonical_payload
    )


@pytest.mark.parametrize(
    "field,value",
    [
        ("sequence", 2),
        ("previous_hash", "f" * 64),
        ("chain_id", uuid4()),
        ("event_hash", "f" * 64),
    ],
)
def test_chain_link_tampering_fails_at_the_modified_sequence(history, field, value):
    db, _, entry = history
    setattr(entry, field, value)
    assert chain.verify_chain(db) == (False, entry.sequence)


@pytest.mark.parametrize("payload", ["not json", "[]", "null", "42", '"text"'])
def test_non_object_canonical_payload_is_a_conflict_instead_of_a_crash(history, payload):
    db, _, entry = history
    entry.canonical_payload = payload
    entry.event_hash = chain.event_digest(payload)
    assert chain.verify_chain(db) == (False, 1)


@pytest.mark.parametrize(
    "field,value",
    [
        ("previous_hash", "bad"),
        ("encoding_version", "unknown"),
        ("sequence", 2),
        ("chain_id", "00000000-0000-4000-8000-000000000123"),
    ],
)
def test_rehashed_payload_still_must_match_chain_metadata(history, field, value):
    db, _, entry = history
    payload = json.loads(entry.canonical_payload)
    payload[field] = value
    entry.canonical_payload = json.dumps(payload)
    entry.event_hash = chain.event_digest(entry.canonical_payload)
    assert chain.verify_chain(db) == (False, 1)


@pytest.mark.parametrize("missing", [True, False])
def test_missing_or_changed_audit_event_is_a_conflict(history, missing):
    db, event, entry = history
    if not missing:
        event.after_values = {"stage": "Paid"}
    db.get.side_effect = [SimpleNamespace(chain_id=entry.chain_id), None if missing else event]
    assert chain.verify_chain(db) == (False, 1)


def test_missing_metadata_and_unflushed_events_are_not_chainable(history):
    db, event, _ = history
    db.get.side_effect = None
    db.get.return_value = None
    assert chain.verify_chain(db) == (False, 1)
    event.id = None
    with pytest.raises(ValueError, match="flushed"):
        chain.append_chain_entry(db, event)
    event.id = uuid4()
    db.scalar.side_effect = [0, None]
    with pytest.raises(RuntimeError, match="metadata is missing"):
        chain.append_chain_entry(db, event)
    db.add.assert_not_called()
