import json
import os
from uuid import uuid4

import pytest

from app.core.config import Settings
from app.modules.audit.checkpoints import (
    _client,
    checkpoint_document,
    deliver_one,
    deliver_pending,
    store_and_verify,
    verify_checkpoint_history,
)
from app.modules.audit.models import CheckpointOutbox
from app.modules.audit.service import append_event
from app.security.principal import Principal


def moto_settings(endpoint: str) -> Settings:
    return Settings(
        environment="test",
        checkpoint_storage_mode="moto",
        checkpoint_endpoint_url=endpoint,
        checkpoint_bucket="donut-ea-checkpoints-local",
        checkpoint_region="ap-southeast-2",
        checkpoint_access_key_id="mock-only",
        checkpoint_secret_access_key="mock-only",
        checkpoint_session_token="mock-only",
    )


def test_moto_configuration_rejects_remote_or_implicit_credentials():
    with pytest.raises(ValueError, match="local mock endpoint"):
        moto_settings("https://s3.amazonaws.com")
    with pytest.raises(ValueError, match="explicit credentials"):
        Settings(
            environment="test",
            checkpoint_storage_mode="moto",
            checkpoint_endpoint_url="http://127.0.0.1:5527",
            checkpoint_bucket="donut-ea-checkpoints-local",
            checkpoint_region="ap-southeast-2",
        )


def test_checkpoint_is_deterministic_and_contains_only_integrity_metadata(runtime):
    with runtime["factory"]() as db:
        event = append_event(
            db,
            Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"})),
            runtime["clock"],
            entity_kind="case",
            entity_id="sensitive-case-id",
            event_type="case.updated",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "draft"},
            after_values={"stage": "review"},
        )
        db.flush()
        from app.modules.audit.models import AuditChainEntry, AuditChainMetadata

        entry = db.query(AuditChainEntry).one()
        metadata = db.get(AuditChainMetadata, 1)
        key, body = checkpoint_document(metadata.chain_id, entry)
        second_key, second_body = checkpoint_document(metadata.chain_id, entry)
        checkpoint = json.loads(body)
        assert (key, body) == (second_key, second_body)
        assert "sensitive-case-id" not in body.decode()
        assert "before_values" not in checkpoint and "after_values" not in checkpoint
        assert checkpoint["sequence"] == entry.sequence
        assert checkpoint["head_hash"] == entry.event_hash
        assert checkpoint["checkpoint_id"]
        assert event.id == entry.audit_event_id


def test_moto_object_retry_is_idempotent_and_read_back_verified():
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = moto_settings(endpoint)
    key = f"tests/{uuid4()}.json"
    body = b'{"checkpoint_format":"test-only","sequence":1}'
    first_version = store_and_verify(settings, key, body)
    second_version = store_and_verify(settings, key, body)
    assert first_version == second_version
    with pytest.raises(RuntimeError, match="conflicts"):
        store_and_verify(settings, key, b'{"checkpoint_format":"different"}')


def test_outbox_delivery_requires_verified_moto_readback(runtime):
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = runtime["settings"]
    with runtime["factory"]() as db:
        append_event(
            db,
            Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"})),
            runtime["clock"],
            entity_kind="case",
            entity_id="synthetic-checkpoint-case",
            event_type="case.updated",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "draft"},
            after_values={"stage": "review"},
        )
        db.commit()
        assert deliver_one(db, settings)
        outbox = db.query(CheckpointOutbox).one()
        assert outbox.status == "anchored"
        assert outbox.object_key and outbox.object_version_id
        assert outbox.delivered_at is not None
        assert verify_checkpoint_history(db, settings)["status"] == "anchored"
        _client(settings).put_object(
            Bucket=settings.checkpoint_bucket,
            Key=outbox.object_key,
            Body=b"a later conflicting version",
        )
        assert verify_checkpoint_history(db, settings)["status"] == "conflict"


def _append_and_anchor(runtime, settings, count: int) -> None:
    with runtime["factory"]() as db:
        for index in range(count):
            append_event(
                db,
                Principal(
                    runtime["users"]["ops-a"],
                    runtime["team_id"],
                    frozenset({"operations"}),
                ),
                runtime["clock"],
                entity_kind="case",
                entity_id=f"synthetic-checkpoint-case-{index}",
                event_type="case.updated",
                operations_team_id=runtime["team_id"],
                before_values={"stage": "draft"},
                after_values={"stage": "review"},
            )
        db.commit()
    from app.db.session import make_session_factory

    assert deliver_pending(make_session_factory(runtime["engine"]), settings) == count


def _remove_append_only_test_guards(connection) -> None:
    if connection.dialect.name == "sqlite":
        for trigger in (
            "audit_no_delete",
            "audit_chain_entries_no_delete",
            "audit_chain_metadata_no_delete",
        ):
            connection.exec_driver_sql(f'DROP TRIGGER "{trigger}"')
    else:
        connection.exec_driver_sql("ALTER TABLE audit_events DISABLE TRIGGER audit_no_mutation")
        connection.exec_driver_sql(
            "ALTER TABLE audit_chain_entries DISABLE TRIGGER audit_chain_no_mutation"
        )
        connection.exec_driver_sql(
            "ALTER TABLE audit_chain_metadata DISABLE TRIGGER audit_chain_metadata_no_mutation"
        )


def test_retained_external_history_detects_database_rollback(runtime):
    """A privileged local rollback cannot erase independently retained sequence 2."""
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = runtime["settings"]
    _append_and_anchor(runtime, settings, 2)
    from sqlalchemy import delete

    from app.modules.audit.models import AuditChainEntry, AuditEvent

    with runtime["factory"]() as db:
        second_entry = db.get(AuditChainEntry, 2)
        assert second_entry is not None
        event_id = second_entry.audit_event_id
    with runtime["engine"].begin() as connection:
        _remove_append_only_test_guards(connection)
        connection.execute(delete(CheckpointOutbox).where(CheckpointOutbox.chain_sequence == 2))
        connection.execute(delete(AuditChainEntry).where(AuditChainEntry.sequence == 2))
        connection.execute(delete(AuditEvent).where(AuditEvent.id == event_id))
    with runtime["factory"]() as db:
        report = verify_checkpoint_history(db, settings)
    assert report["status"] == "conflict"
    assert report["reason"] == "database_history_truncated_or_replaced"
    assert report["entry_count"] == 1
    assert report["external_highest_sequence"] == 2


def test_external_history_detects_empty_or_reset_database(runtime):
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = runtime["settings"]
    _append_and_anchor(runtime, settings, 1)
    from sqlalchemy import delete

    from app.modules.audit.models import AuditChainEntry, AuditChainMetadata, AuditEvent

    with runtime["engine"].begin() as connection:
        _remove_append_only_test_guards(connection)
        connection.execute(delete(CheckpointOutbox))
        connection.execute(delete(AuditChainEntry))
        connection.execute(delete(AuditEvent))
        connection.execute(delete(AuditChainMetadata))
    with runtime["factory"]() as db:
        report = verify_checkpoint_history(db, settings)
    assert report["status"] == "conflict"
    assert report["reason"] == "database_history_missing"
    assert report["entry_count"] == 0
    assert report["external_highest_sequence"] == 1


def test_empty_database_without_retained_checkpoints_is_empty(runtime):
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    with runtime["factory"]() as db:
        report = verify_checkpoint_history(db, runtime["settings"])
    assert report["status"] == "empty"
    assert report["entry_count"] == 0


def test_outage_retry_and_recovery_uses_real_moto_delivery(runtime):
    endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("Set CHECKPOINT_TEST_ENDPOINT to run against the local Moto fixture.")
    settings = runtime["settings"]
    with runtime["factory"]() as db:
        append_event(
            db,
            Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"})),
            runtime["clock"],
            entity_kind="case",
            entity_id="synthetic-outage-case",
            event_type="case.updated",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "draft"},
            after_values={"stage": "review"},
        )
        db.commit()
    from app.db.session import make_session_factory

    unavailable = settings.model_copy(update={"checkpoint_endpoint_url": "http://127.0.0.1:1"})
    factory = make_session_factory(runtime["engine"])
    assert deliver_pending(factory, unavailable) == 0
    with factory() as db:
        pending = db.query(CheckpointOutbox).one()
        assert pending.status == "pending"
        assert pending.last_error_code
    assert deliver_pending(factory, settings) == 1
    with factory() as db:
        assert db.query(CheckpointOutbox).one().status == "anchored"
        assert verify_checkpoint_history(db, settings)["status"] == "anchored"
