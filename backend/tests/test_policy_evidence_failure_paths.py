"""Retention and independent verification must report unavailable or conflicting evidence."""

import io
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from botocore.exceptions import ClientError

from app.modules.policy_evidence import packages, service
from app.modules.policy_evidence.store import (
    Inventory,
    RetentionError,
    S3ObjectLockStore,
    retain_until,
)


def aws_error(code):
    return ClientError({"Error": {"Code": code}}, "SyntheticTest")


@pytest.fixture
def retained():
    settings = SimpleNamespace(evidence_storage_mode="moto", evidence_bucket="synthetic-bucket")
    client = Mock()
    client.get_object_lock_configuration.return_value = {
        "ObjectLockConfiguration": {"ObjectLockEnabled": "Enabled"}
    }
    client.put_object.return_value = {"VersionId": "version-1"}
    client.get_object.return_value = {"Body": io.BytesIO(b"retained bytes")}
    client.head_object.return_value = {
        "ObjectLockMode": "COMPLIANCE",
        "ObjectLockRetainUntilDate": datetime.now(UTC) + timedelta(days=2),
    }
    client.get_paginator.return_value.paginate.return_value = [
        {"Versions": [{"Key": "key", "VersionId": "version-1"}]}
    ]
    return SimpleNamespace(
        client=client,
        store=S3ObjectLockStore(settings, client),
        until=datetime.now(UTC) + timedelta(days=2),
    )


def test_missing_retention_policy_or_storage_is_never_reported_as_retained():
    with pytest.raises(RetentionError, match="retention_not_configured"):
        retain_until(SimpleNamespace(evidence_retention_days=None), datetime.now(UTC))
    with pytest.raises(RetentionError, match="storage_disabled"):
        S3ObjectLockStore(SimpleNamespace(evidence_storage_mode="disabled"), Mock())


@pytest.mark.parametrize(
    "failure,expected",
    [
        (aws_error("ObjectLockConfigurationNotFoundError"), "object_lock_not_enabled"),
        (aws_error("AccessDenied"), "object_lock_unavailable"),
    ],
)
def test_object_lock_configuration_failure_does_not_attempt_a_write(retained, failure, expected):
    retained.client.get_object_lock_configuration.side_effect = failure
    with pytest.raises(RetentionError, match=expected):
        retained.store.retain("key", b"retained bytes", retained.until)
    retained.client.put_object.assert_not_called()


def test_a_bucket_without_explicit_object_lock_is_rejected(retained):
    retained.client.get_object_lock_configuration.return_value = {}
    with pytest.raises(RetentionError, match="object_lock_not_enabled"):
        retained.store.retain("key", b"retained bytes", retained.until)


def test_nonconditional_write_failure_stays_retryable(retained):
    retained.client.put_object.side_effect = aws_error("AccessDenied")
    with pytest.raises(RetentionError, match="write_failed"):
        retained.store.retain("key", b"retained bytes", retained.until)
    retained.client.get_object.assert_not_called()


@pytest.mark.parametrize("code", ["PreconditionFailed", "412", "ConditionalRequestConflict"])
def test_conditional_write_collision_requires_exact_existing_version_readback(retained, code):
    retained.client.put_object.side_effect = aws_error(code)
    result = retained.store.retain("key", b"retained bytes", retained.until)
    assert result.version_id == "version-1" and result.assurance == "mock_only"
    retained.client.get_object.assert_called_once_with(
        Bucket="synthetic-bucket", Key="key", VersionId="version-1"
    )


@pytest.mark.parametrize(
    "versions,expected", [([], "write_not_found"), (["v1", "v2"], "multiple_versions")]
)
def test_missing_write_version_cannot_be_guessed_from_ambiguous_inventory(
    retained, versions, expected
):
    retained.client.put_object.return_value = {}
    retained.client.get_paginator.return_value.paginate.return_value = [
        {"Versions": [{"Key": "key", "VersionId": version} for version in versions]}
    ]
    with pytest.raises(RetentionError, match=expected):
        retained.store.retain("key", b"retained bytes", retained.until)


@pytest.mark.parametrize(
    "code,expected",
    [
        ("NoSuchVersion", "object_missing"),
        ("NoSuchKey", "object_missing"),
        ("404", "object_missing"),
        ("AccessDenied", "read_failed"),
    ],
)
def test_readback_failure_never_counts_as_verified(retained, code, expected):
    retained.client.get_object.side_effect = aws_error(code)
    with pytest.raises(RetentionError, match=expected):
        retained.store.check("key", "version-1", b"retained bytes")


def test_retention_metadata_must_be_readable_compliance_and_unexpired(retained):
    for head, code in [
        ({}, "retention_not_compliance"),
        (
            {"ObjectLockMode": "GOVERNANCE", "ObjectLockRetainUntilDate": retained.until},
            "retention_not_compliance",
        ),
        (
            {
                "ObjectLockMode": "COMPLIANCE",
                "ObjectLockRetainUntilDate": datetime.now(UTC) - timedelta(days=1),
            },
            "retention_expired",
        ),
    ]:
        retained.client.get_object.return_value = {"Body": io.BytesIO(b"retained bytes")}
        retained.client.head_object.return_value = head
        with pytest.raises(RetentionError, match=code):
            retained.store.check("key", "version-1", b"retained bytes")
    retained.client.get_object.return_value = {"Body": io.BytesIO(b"retained bytes")}
    retained.client.head_object.side_effect = aws_error("AccessDenied")
    with pytest.raises(RetentionError, match="retention_unreadable"):
        retained.store.check("key", "version-1", b"retained bytes")


def test_naive_provider_retention_date_is_normalized_to_utc_without_changing_bytes(retained):
    retained.client.head_object.return_value["ObjectLockRetainUntilDate"] = retained.until.replace(
        tzinfo=None
    )
    assert (
        retained.store.check("key", "version-1", b"retained bytes").retain_until == retained.until
    )


def test_inventory_retains_all_versions_and_delete_markers_across_pages(retained):
    retained.client.get_paginator.return_value.paginate.return_value = [
        {"Versions": [{"Key": "key", "VersionId": "v1"}]},
        {"Versions": [{"Key": "key", "VersionId": "v2"}], "DeleteMarkers": [{"Key": "deleted"}]},
        {},
    ]
    inventory = retained.store.inventory("key")
    assert inventory.versions == {"key": {"v1", "v2"}} and inventory.delete_markers == {"deleted"}
    retained.client.get_paginator.side_effect = RuntimeError("Provider unavailable")
    with pytest.raises(RetentionError, match="inventory_unavailable"):
        retained.store.inventory("key")


@pytest.mark.parametrize(
    "scenario,code,status",
    [
        ("valid", None, "verified"),
        ("pending", None, "pending"),
        ("broken_chain", "audit_chain_broken", "conflict"),
        ("missing_local", "local_record_missing", "conflict"),
        ("proof_mismatch", "proof_mismatch", "conflict"),
        ("retention_failure", "retention_expired", "conflict"),
    ],
)
def test_independent_verifier_distinguishes_pending_delivery_from_conflicting_evidence(
    monkeypatch, scenario, code, status
):
    bulletin = SimpleNamespace(period_key="2026-W45", revision=1, content={"synthetic": True})
    key = service._bulletin_key(bulletin.period_key, bulletin.revision)
    body = packages.canonical(bulletin.content)
    digest = packages.sha256(body)
    job = SimpleNamespace(object_key=key, content_sha256=digest, body=body.decode())
    proof = SimpleNamespace(
        object_key=key,
        content_sha256="changed" if scenario == "proof_mismatch" else digest,
        object_version_id="version-1",
    )
    db = Mock()
    db.scalars.side_effect = [
        [job],
        [] if scenario == "pending" else [proof],
        [] if scenario == "missing_local" else [bulletin],
    ]
    store = Mock()
    store.inventory.return_value = Inventory({key: {"version-1"}}, set())
    if scenario == "retention_failure":
        store.check.side_effect = RetentionError("retention_expired")
    monkeypatch.setattr(
        service,
        "verify_chain",
        lambda _: (False, 7) if scenario == "broken_chain" else (True, None),
    )
    monkeypatch.setattr(packages, "revisions", lambda _: [])
    monkeypatch.setattr(
        service,
        "_record",
        lambda db, status, assurance, summary, now: SimpleNamespace(
            status=status, summary=summary, assurance=assurance
        ),
    )
    result = service.verify(
        db, SimpleNamespace(evidence_storage_mode="moto"), datetime.now(UTC), store=store
    )
    assert result.status == status and result.assurance == "mock_only"
    assert {item["code"] for item in result.summary["findings"]} == ({code} if code else set())
    if scenario == "pending":
        assert result.summary["pending"] == 1
