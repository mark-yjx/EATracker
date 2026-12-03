"""Explicitly configured object-store adapter and idempotent checkpoint worker."""

import json
import re
from datetime import UTC, datetime
from typing import Any, cast
from uuid import UUID, uuid5

from sqlalchemy import select, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import Settings
from app.modules.audit.chain import CHAIN_FORMAT
from app.modules.audit.models import AuditChainEntry, AuditChainMetadata, CheckpointOutbox

CHECKPOINT_NAMESPACE = UUID("a99c686e-a573-49c6-83f4-a3077b942a17")
_CHECKPOINT_KEY = re.compile(
    r"^audit-checkpoints/(?P<chain_id>[0-9a-f-]{36})/"
    r"(?P<sequence>[0-9]{20})-(?P<event_hash>[0-9a-f]{64})\.json$"
)


def _client(settings: Settings) -> Any:
    if settings.checkpoint_storage_mode == "disabled":
        raise RuntimeError("Checkpoint storage is disabled.")
    # Import only when an operator explicitly enables checkpoint storage.
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=settings.checkpoint_endpoint_url,
        region_name=settings.checkpoint_region,
        aws_access_key_id=settings.checkpoint_access_key_id.get_secret_value(),  # type: ignore[union-attr]
        aws_secret_access_key=settings.checkpoint_secret_access_key.get_secret_value(),  # type: ignore[union-attr]
        aws_session_token=settings.checkpoint_session_token.get_secret_value(),  # type: ignore[union-attr]
        config=Config(s3={"addressing_style": "path"}, proxies={}),
    )


def checkpoint_document(chain_id: UUID, entry: AuditChainEntry) -> tuple[str, bytes]:
    checkpoint_id = uuid5(CHECKPOINT_NAMESPACE, f"{chain_id}:{entry.sequence}:{entry.event_hash}")
    created_at = entry.created_at
    # SQLite test databases drop timezone metadata; database writes are UTC.
    if created_at.tzinfo is None:
        created_at = created_at.replace(tzinfo=UTC)
    document = {
        "checkpoint_format": "donut-audit-checkpoint-v1",
        "checkpoint_id": str(checkpoint_id),
        "chain_id": str(chain_id),
        "sequence": entry.sequence,
        "head_hash": entry.event_hash,
        "encoding_version": CHAIN_FORMAT,
        "hash_algorithm": "sha-256",
        "created_at": created_at.astimezone(UTC).isoformat(timespec="microseconds"),
    }
    body = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    key = f"audit-checkpoints/{chain_id}/{entry.sequence:020d}-{entry.event_hash}.json"
    return key, body


def store_and_verify(settings: Settings, object_key: str, body: bytes) -> str:
    """Create once or verify exact existing bytes; return the verified version ID."""
    client = _client(settings)
    bucket = settings.checkpoint_bucket
    if bucket is None:
        raise RuntimeError("Checkpoint bucket is not configured.")
    if client.get_bucket_versioning(Bucket=bucket).get("Status") != "Enabled":
        raise RuntimeError("Checkpoint bucket versioning is not enabled.")
    try:
        response = client.put_object(
            Bucket=bucket,
            Key=object_key,
            Body=body,
            ContentType="application/json",
            IfNoneMatch="*",
        )
        version_id = response.get("VersionId")
    except Exception as exc:
        # A prior attempt may have succeeded; only exact read-back makes retry safe.
        error_code = getattr(exc, "response", {}).get("Error", {}).get("Code")
        if error_code not in {"PreconditionFailed", "412", "ConditionalRequestConflict", "409"}:
            raise
        version_id = None
    if not version_id:
        versions = client.list_object_versions(Bucket=bucket, Prefix=object_key)
        matching = [
            item
            for item in versions.get("Versions", [])
            if item.get("Key") == object_key and item.get("IsLatest") is True
        ]
        if not matching:
            raise RuntimeError("Checkpoint object is absent after an idempotent create attempt.")
        version_id = matching[0].get("VersionId")
    if not version_id or version_id == "null":
        raise RuntimeError("Checkpoint store did not return a version ID.")
    if verify_stored_version(settings, object_key, body, str(version_id)) != "anchored":
        raise RuntimeError("Checkpoint object content conflicts with the expected checkpoint.")
    return str(version_id)


def verify_stored_version(
    settings: Settings, object_key: str, body: bytes, expected_version_id: str
) -> str:
    """Verify the anchored object version and reject a later overwrite/delete marker."""
    client = _client(settings)
    bucket = settings.checkpoint_bucket
    if bucket is None:
        raise RuntimeError("Checkpoint bucket is not configured.")
    if client.get_bucket_versioning(Bucket=bucket).get("Status") != "Enabled":
        return "conflict"
    versions = client.list_object_versions(Bucket=bucket, Prefix=object_key)
    latest = next(
        (
            item
            for item in versions.get("Versions", []) + versions.get("DeleteMarkers", [])
            if item.get("Key") == object_key and item.get("IsLatest") is True
        ),
        None,
    )
    if latest is None or latest.get("VersionId") != expected_version_id:
        return "conflict"
    try:
        response = client.get_object(Bucket=bucket, Key=object_key, VersionId=expected_version_id)
    except Exception as exc:
        code = getattr(exc, "response", {}).get("Error", {}).get("Code")
        return "missing" if code in {"NoSuchKey", "NoSuchVersion", "404"} else "conflict"
    return "anchored" if response["Body"].read() == body else "conflict"


def verify_checkpoint_history(db: Session, settings: Settings) -> dict[str, object]:
    """Compare local history with both object versions and independently retained keys."""
    from app.modules.audit.chain import verify_chain

    try:
        client = _client(settings)
        bucket = settings.checkpoint_bucket
        if bucket is None:
            raise RuntimeError("Checkpoint bucket is not configured.")
        external: dict[str, dict[int, set[str]]] = {}
        paginator = client.get_paginator("list_object_versions")
        for page in paginator.paginate(Bucket=bucket, Prefix="audit-checkpoints/"):
            for item in page.get("Versions", []) + page.get("DeleteMarkers", []):
                key = str(item.get("Key", ""))
                match = _CHECKPOINT_KEY.fullmatch(key)
                if match is None:
                    return {"status": "conflict", "reason": "malformed_external_checkpoint_key"}
                chain_id = match.group("chain_id")
                try:
                    UUID(chain_id)
                except ValueError:
                    return {"status": "conflict", "reason": "malformed_external_chain_id"}
                sequence = int(match.group("sequence"))
                if sequence < 1:
                    return {"status": "conflict", "reason": "malformed_external_checkpoint_key"}
                external.setdefault(chain_id, {}).setdefault(sequence, set()).add(
                    match.group("event_hash")
                )
    except Exception:
        # Verification must fail closed when the independent history cannot be read.
        return {"status": "unavailable", "reason": "external_history_unavailable"}
    external_highest = max((max(sequences) for sequences in external.values()), default=0)

    metadata = db.get(AuditChainMetadata, 1)
    if metadata is None:
        local_entries = db.scalar(select(AuditChainEntry.sequence).limit(1)) is not None
        if external or local_entries:
            return {
                "status": "conflict",
                "reason": "database_history_missing",
                "external_chain_ids": sorted(external),
                "external_highest_sequence": external_highest,
                "entry_count": 0,
                "highest_anchored_sequence": 0,
            }
        return {"status": "empty", "broken_sequence": None, "entry_count": 0}

    valid, broken_sequence = verify_chain(db)
    if not valid:
        return {"status": "conflict", "broken_sequence": broken_sequence}

    local_maximum = (
        db.scalar(
            select(AuditChainEntry.sequence).order_by(AuditChainEntry.sequence.desc()).limit(1)
        )
        or 0
    )
    retained_hashes = external.get(str(metadata.chain_id), {})
    external_maximum = max(retained_hashes, default=0)
    unexpected_chains = sorted(
        chain_id for chain_id in external if chain_id != str(metadata.chain_id)
    )
    if unexpected_chains or external_maximum > local_maximum:
        return {
            "status": "conflict",
            "reason": "database_history_truncated_or_replaced",
            "chain_id": str(metadata.chain_id),
            "external_chain_ids": sorted(external),
            "unexpected_external_chain_ids": unexpected_chains,
            "entry_count": local_maximum,
            "external_highest_sequence": external_highest,
            "highest_anchored_sequence": 0,
        }
    states: list[dict[str, object]] = []
    highest_anchored = 0
    entries = db.scalars(select(AuditChainEntry).order_by(AuditChainEntry.sequence))
    for entry in entries:
        # A restored database can grow a different tail with the same sequence
        # numbers. Every retained hash must agree with the local chain, including
        # old object versions and delete markers, not just the latest sequence.
        hashes = retained_hashes.get(entry.sequence, set())
        if hashes and hashes != {entry.event_hash}:
            return {
                "status": "conflict",
                "reason": "external_history_hash_conflict",
                "chain_id": str(metadata.chain_id),
                "broken_sequence": entry.sequence,
                "entry_count": local_maximum,
                "external_highest_sequence": external_maximum,
                "highest_anchored_sequence": highest_anchored,
            }
        outbox = db.scalar(
            select(CheckpointOutbox).where(CheckpointOutbox.chain_sequence == entry.sequence)
        )
        if outbox is None:
            state = "missing"
        elif outbox.status == "pending":
            state = "pending"
        elif outbox.status != "anchored" or not outbox.object_key or not outbox.object_version_id:
            state = "conflict"
        else:
            expected_key, expected_body = checkpoint_document(metadata.chain_id, entry)
            if outbox.object_key != expected_key:
                state = "conflict"
            else:
                state = verify_stored_version(
                    settings, expected_key, expected_body, outbox.object_version_id
                )
        states.append({"sequence": entry.sequence, "status": state})
        if state == "anchored":
            highest_anchored = entry.sequence
    status = next(
        (state["status"] for state in states if state["status"] in {"missing", "conflict"}),
        None,
    )
    if status is None:
        if any(state["status"] == "pending" for state in states):
            status = "pending"
        else:
            status = "anchored" if states else "empty"
    return {
        "status": status,
        "chain_id": str(metadata.chain_id),
        "entry_count": len(states),
        "highest_anchored_sequence": highest_anchored,
        "entries": states,
        "external_highest_sequence": external_maximum,
    }


def deliver_one(db: Session, settings: Settings) -> bool:
    """Deliver the oldest pending entry and mark anchored only after exact read-back."""
    outbox = db.scalar(
        select(CheckpointOutbox)
        .where(CheckpointOutbox.status == "pending")
        .order_by(CheckpointOutbox.chain_sequence)
        .limit(1)
    )
    if outbox is None:
        return False
    outbox_id = outbox.id
    entry = db.get(AuditChainEntry, outbox.chain_sequence)
    metadata = db.get(AuditChainMetadata, 1)
    if entry is None or metadata is None:
        raise RuntimeError("Checkpoint outbox references missing chain state.")
    object_key, body = checkpoint_document(metadata.chain_id, entry)
    claimed = cast(
        CursorResult[Any],
        db.execute(
            update(CheckpointOutbox)
            .where(CheckpointOutbox.id == outbox_id, CheckpointOutbox.status == "pending")
            .values(attempts=CheckpointOutbox.attempts + 1)
        ),
    )
    if claimed.rowcount != 1:
        db.rollback()
        return False
    db.commit()

    # Deliberately perform network I/O outside the DB transaction.
    version_id = store_and_verify(settings, object_key, body)
    marked = cast(
        CursorResult[Any],
        db.execute(
            update(CheckpointOutbox)
            .where(
                CheckpointOutbox.id == outbox_id,
                CheckpointOutbox.status == "pending",
            )
            .values(
                status="anchored",
                object_key=object_key,
                object_version_id=version_id,
                delivered_at=datetime.now(UTC),
                last_error_code=None,
            )
        ),
    )
    db.commit()
    if marked.rowcount == 1:
        return True
    db.expire_all()
    if (
        db.scalar(select(CheckpointOutbox.status).where(CheckpointOutbox.id == outbox_id))
        == "anchored"
    ):
        return False
    raise RuntimeError("Checkpoint outbox changed during delivery.")


def deliver_pending(factory: sessionmaker[Session], settings: Settings, *, limit: int = 100) -> int:
    if not 1 <= limit <= 1000:
        raise ValueError("Checkpoint delivery limit must be between 1 and 1000.")
    delivered = 0
    with factory() as db:
        for _ in range(limit):
            try:
                if not deliver_one(db, settings):
                    break
            except Exception as exc:
                db.rollback()
                # Store only a stable error class, never an SDK message that may
                # include request details or credentials.
                pending = db.scalar(
                    select(CheckpointOutbox)
                    .where(CheckpointOutbox.status == "pending")
                    .order_by(CheckpointOutbox.chain_sequence)
                    .limit(1)
                )
                if pending is None:
                    raise
                pending.last_error_code = type(exc).__name__[:64]
                db.commit()
                break
            delivered += 1
    return delivered
