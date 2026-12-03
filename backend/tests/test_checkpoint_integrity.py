"""Retained object history must detect rewritten database tails."""

import os

import pytest
from sqlalchemy import delete
from test_audit_checkpoints import _append_and_anchor, _remove_append_only_test_guards

from app.modules.audit.chain import verify_chain
from app.modules.audit.checkpoints import _client, deliver_pending, verify_checkpoint_history
from app.modules.audit.models import AuditChainEntry, AuditEvent, CheckpointOutbox
from app.modules.audit.service import append_event
from app.security.principal import Principal


def test_retained_checkpoint_detects_rewritten_tail_after_delivery(runtime):
    """A restored DB must not be declared intact after it grows a different tail."""
    if not os.environ.get("CHECKPOINT_TEST_ENDPOINT"):
        pytest.skip("Requires the local Moto checkpoint fixture.")
    settings = runtime["settings"]
    _append_and_anchor(runtime, settings, 2)
    client = _client(settings)

    def external_keys():
        return {
            item["Key"]
            for page in client.get_paginator("list_object_versions").paginate(
                Bucket=settings.checkpoint_bucket, Prefix="audit-checkpoints/"
            )
            for item in page.get("Versions", [])
        }

    retained = external_keys()
    with runtime["factory"]() as db:
        original_event = db.get(AuditChainEntry, 2).audit_event_id
        assert verify_checkpoint_history(db, settings)["status"] == "anchored"
    with runtime["engine"].begin() as connection:
        _remove_append_only_test_guards(connection)
        connection.execute(delete(CheckpointOutbox).where(CheckpointOutbox.chain_sequence == 2))
        connection.execute(delete(AuditChainEntry).where(AuditChainEntry.sequence == 2))
        connection.execute(delete(AuditEvent).where(AuditEvent.id == original_event))
    with runtime["factory"]() as db:
        assert verify_checkpoint_history(db, settings)["status"] == "conflict"
        append_event(
            db,
            Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"})),
            runtime["clock"],
            entity_kind="case",
            entity_id="synthetic-replacement-event",
            event_type="case.updated",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "draft"},
            after_values={"stage": "different-tail"},
        )
        db.commit()
        assert verify_chain(db) == (True, None)
        assert verify_checkpoint_history(db, settings)["status"] == "conflict"
    assert deliver_pending(runtime["factory"], settings) == 1
    assert retained < external_keys(), "Original external objects must remain untouched."
    with runtime["factory"]() as db:
        report = verify_checkpoint_history(db, settings)
    assert report["status"] == "conflict", report
    assert report["reason"] == "external_history_hash_conflict"
    assert report["broken_sequence"] == 2
