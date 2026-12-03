"""Storage faults and competing workers must never turn unverified history into anchored data."""

import io
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from botocore.exceptions import ClientError

from app.modules.audit import chain
from app.modules.audit import checkpoints as cp


def storage_error(code):
    return ClientError({"Error": {"Code": code}}, "GetObject")


@pytest.fixture
def storage(monkeypatch):
    client = MagicMock()
    client.get_bucket_versioning.return_value = {"Status": "Enabled"}
    client.put_object.return_value = {"VersionId": "v1"}
    client.list_object_versions.return_value = {
        "Versions": [{"Key": "key", "VersionId": "v1", "IsLatest": True}]
    }
    client.get_object.return_value = {"Body": io.BytesIO(b"checkpoint")}
    client.get_paginator.return_value.paginate.return_value = []
    monkeypatch.setattr(cp, "_client", lambda _: client)
    return SimpleNamespace(checkpoint_bucket="synthetic-bucket"), client


def test_disabled_storage_fails_before_constructing_a_client():
    with pytest.raises(RuntimeError, match="disabled"):
        cp._client(SimpleNamespace(checkpoint_storage_mode="disabled"))


def test_document_treats_sqlite_naive_timestamp_as_trusted_utc():
    chain_id = uuid4()
    entry = SimpleNamespace(sequence=1, event_hash="a" * 64, created_at=datetime(2026, 11, 13))
    _, naive = cp.checkpoint_document(chain_id, entry)
    entry.created_at = entry.created_at.replace(tzinfo=UTC)
    _, aware = cp.checkpoint_document(chain_id, entry)
    assert naive == aware


@pytest.mark.parametrize("operation", [cp.store_and_verify, cp.verify_stored_version])
def test_missing_bucket_is_never_an_anchored_result(storage, operation):
    settings, client = storage
    settings.checkpoint_bucket = None
    with pytest.raises(RuntimeError, match="not configured"):
        operation(
            settings,
            "key",
            b"checkpoint",
            *(["v1"] if operation is cp.verify_stored_version else []),
        )
    client.put_object.assert_not_called()


def test_disabled_bucket_versioning_prevents_create_and_confirms_conflict(storage):
    settings, client = storage
    client.get_bucket_versioning.return_value = {}
    with pytest.raises(RuntimeError, match="versioning"):
        cp.store_and_verify(settings, "key", b"checkpoint")
    assert cp.verify_stored_version(settings, "key", b"checkpoint", "v1") == "conflict"
    client.put_object.assert_not_called()


@pytest.mark.parametrize("code", ["PreconditionFailed", "412", "ConditionalRequestConflict", "409"])
def test_conditional_create_retry_requires_exact_latest_version_readback(storage, code):
    settings, client = storage
    client.put_object.side_effect = storage_error(code)
    assert cp.store_and_verify(settings, "key", b"checkpoint") == "v1"
    client.get_object.assert_called_once_with(Bucket="synthetic-bucket", Key="key", VersionId="v1")


def test_unrelated_storage_failure_is_not_treated_as_idempotent_success(storage):
    settings, client = storage
    client.put_object.side_effect = storage_error("AccessDenied")
    with pytest.raises(ClientError):
        cp.store_and_verify(settings, "key", b"checkpoint")
    client.get_object.assert_not_called()


@pytest.mark.parametrize(
    "versions,problem",
    [
        ([], "absent"),
        ([{"Key": "key", "IsLatest": True}], "version ID"),
        ([{"Key": "key", "IsLatest": True, "VersionId": "null"}], "version ID"),
    ],
)
def test_missing_create_version_cannot_be_inferred_from_an_unversioned_object(
    storage, versions, problem
):
    settings, client = storage
    client.put_object.return_value = {}
    client.list_object_versions.return_value = {"Versions": versions}
    with pytest.raises(RuntimeError, match=problem):
        cp.store_and_verify(settings, "key", b"checkpoint")


def test_different_readback_bytes_reject_the_create_attempt(storage):
    settings, client = storage
    client.get_object.return_value = {"Body": io.BytesIO(b"other checkpoint")}
    with pytest.raises(RuntimeError, match="content conflicts"):
        cp.store_and_verify(settings, "key", b"checkpoint")


@pytest.mark.parametrize(
    "code,expected",
    [
        ("NoSuchKey", "missing"),
        ("NoSuchVersion", "missing"),
        ("404", "missing"),
        ("AccessDenied", "conflict"),
    ],
)
def test_readback_faults_have_fail_closed_states(storage, code, expected):
    settings, client = storage
    client.get_object.side_effect = storage_error(code)
    assert cp.verify_stored_version(settings, "key", b"checkpoint", "v1") == expected


@pytest.mark.parametrize(
    "key,reason",
    [
        ("not-a-checkpoint", "malformed_external_checkpoint_key"),
        (f"audit-checkpoints/{'a' * 35}-/{1:020d}-{'a' * 64}.json", "malformed_external_chain_id"),
        (
            f"audit-checkpoints/00000000-0000-4000-8000-000000000123/{0:020d}-{'a' * 64}.json",
            "malformed_external_checkpoint_key",
        ),
    ],
)
def test_external_history_keys_are_validated_before_local_database_trust(storage, key, reason):
    settings, client = storage
    client.get_paginator.return_value.paginate.return_value = [{"Versions": [{"Key": key}]}]
    db = MagicMock()
    assert cp.verify_checkpoint_history(db, settings) == {"status": "conflict", "reason": reason}
    db.get.assert_not_called()


@pytest.mark.parametrize("fault", ["missing-bucket", "unreadable"])
def test_external_history_unavailability_never_reports_empty_history(storage, fault):
    settings, client = storage
    if fault == "missing-bucket":
        settings.checkpoint_bucket = None
    else:
        client.get_paginator.return_value.paginate.side_effect = OSError("Synthetic outage")
    assert cp.verify_checkpoint_history(MagicMock(), settings) == {
        "status": "unavailable",
        "reason": "external_history_unavailable",
    }


def test_missing_metadata_with_no_entries_is_empty_but_local_entries_are_a_conflict(storage):
    settings, _ = storage
    db = MagicMock()
    db.get.return_value = None
    db.scalar.return_value = None
    assert cp.verify_checkpoint_history(db, settings)["status"] == "empty"
    db.scalar.return_value = 1
    assert cp.verify_checkpoint_history(db, settings)["reason"] == "database_history_missing"


def test_broken_local_chain_is_reported_before_any_outbox_status(storage, monkeypatch):
    settings, _ = storage
    db = MagicMock()
    db.get.return_value = SimpleNamespace(chain_id=uuid4())
    monkeypatch.setattr(chain, "verify_chain", lambda _: (False, 3))
    assert cp.verify_checkpoint_history(db, settings) == {
        "status": "conflict",
        "broken_sequence": 3,
    }


@pytest.mark.parametrize(
    "outbox,expected",
    [
        (None, "missing"),
        (SimpleNamespace(status="pending"), "pending"),
        (SimpleNamespace(status="failed"), "conflict"),
        (
            SimpleNamespace(status="anchored", object_key="wrong", object_version_id="v1"),
            "conflict",
        ),
    ],
)
def test_outbox_gaps_are_visible_even_with_a_valid_chain(storage, monkeypatch, outbox, expected):
    settings, _ = storage
    db = MagicMock()
    db.get.return_value = SimpleNamespace(chain_id=uuid4())
    db.scalar.side_effect = [1, outbox]
    db.scalars.return_value = [
        SimpleNamespace(sequence=1, event_hash="a" * 64, created_at=datetime.now(UTC))
    ]
    monkeypatch.setattr(chain, "verify_chain", lambda _: (True, None))
    report = cp.verify_checkpoint_history(db, settings)
    assert report["status"] == expected
    assert report["entries"] == [{"sequence": 1, "status": expected}]
    assert report["highest_anchored_sequence"] == 0


def test_empty_metadata_and_chain_produce_empty_report(storage, monkeypatch):
    settings, _ = storage
    db = MagicMock()
    db.get.return_value = SimpleNamespace(chain_id=uuid4())
    db.scalar.return_value = 0
    db.scalars.return_value = []
    monkeypatch.setattr(chain, "verify_chain", lambda _: (True, None))
    assert cp.verify_checkpoint_history(db, settings)["status"] == "empty"


@pytest.mark.parametrize("missing", ["entry", "metadata"])
def test_delivery_rejects_outbox_without_corresponding_chain_state(storage, missing):
    settings, _ = storage
    db = MagicMock()
    db.scalar.return_value = SimpleNamespace(id=uuid4(), chain_sequence=1)
    db.get.side_effect = [None, object()] if missing == "entry" else [object(), None]
    with pytest.raises(RuntimeError, match="missing chain state"):
        cp.deliver_one(db, settings)
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    "claimed,marked,status,expected",
    [(0, 0, "pending", False), (1, 0, "anchored", False), (1, 0, "pending", None)],
)
def test_competing_deliveries_do_not_double_count_or_hide_conflicting_state(
    storage, monkeypatch, claimed, marked, status, expected
):
    settings, _ = storage
    db = MagicMock()
    db.scalar.side_effect = [SimpleNamespace(id=uuid4(), chain_sequence=1), status]
    db.get.side_effect = [
        SimpleNamespace(sequence=1, event_hash="a" * 64, created_at=datetime.now(UTC)),
        SimpleNamespace(chain_id=uuid4()),
    ]
    db.execute.side_effect = [SimpleNamespace(rowcount=claimed), SimpleNamespace(rowcount=marked)]
    stored = MagicMock(return_value="v1")
    monkeypatch.setattr(cp, "store_and_verify", stored)
    if expected is None:
        with pytest.raises(RuntimeError, match="changed during delivery"):
            cp.deliver_one(db, settings)
    else:
        assert cp.deliver_one(db, settings) is expected
    if not claimed:
        stored.assert_not_called()
        db.rollback.assert_called_once_with()


@pytest.mark.parametrize("limit", [0, 1001])
def test_delivery_limit_is_bounded(storage, limit):
    with pytest.raises(ValueError, match="between 1 and 1000"):
        cp.deliver_pending(MagicMock(), storage[0], limit=limit)


def test_delivery_failure_without_pending_record_is_not_silently_swallowed(storage, monkeypatch):
    factory = MagicMock()
    factory.return_value.__enter__.return_value.scalar.return_value = None

    def fail(*args):
        raise OSError("Synthetic storage failure")

    monkeypatch.setattr(cp, "deliver_one", fail)
    with pytest.raises(OSError, match="Synthetic storage failure"):
        cp.deliver_pending(factory, storage[0])
