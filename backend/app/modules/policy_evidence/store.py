"""Provider-neutral retention store and its S3 Object Lock adapter.

Only an ``s3`` deployment whose read-back reports COMPLIANCE retention can return
``locked_retention_verified``. The local Moto fixture is labelled ``mock_only``:
it exercises the same calls but proves nothing about real WORM storage.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol

from app.core.config import Settings

Assurance = Literal["not_configured", "mock_only", "locked_retention_verified"]
REQUIRED_MODE = "COMPLIANCE"


class RetentionError(RuntimeError):
    """A write, read-back or retention check failed; the job stays retryable."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class RetainedObject:
    key: str
    version_id: str
    lock_mode: str
    retain_until: datetime
    assurance: Assurance


@dataclass(frozen=True)
class Inventory:
    versions: dict[str, set[str]]
    delete_markers: set[str]


class RetentionStore(Protocol):
    assurance: Assurance

    def retain(self, key: str, body: bytes, retain_until: datetime) -> RetainedObject: ...

    def check(self, key: str, version_id: str, body: bytes) -> RetainedObject: ...

    def inventory(self, prefix: str) -> "Inventory": ...


def assurance_for(settings: Settings) -> Assurance:
    if settings.evidence_storage_mode == "s3":
        return "locked_retention_verified"
    if settings.evidence_storage_mode == "moto":
        return "mock_only"
    return "not_configured"


def retain_until(settings: Settings, at: datetime) -> datetime:
    if settings.evidence_retention_days is None:
        raise RetentionError("retention_not_configured")
    return (at + timedelta(days=settings.evidence_retention_days)).astimezone(UTC)


def _code(exc: Exception) -> str:
    return str(getattr(exc, "response", {}).get("Error", {}).get("Code") or type(exc).__name__)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=UTC)


class S3ObjectLockStore:
    def __init__(self, settings: Settings, client: Any | None = None) -> None:
        if settings.evidence_storage_mode == "disabled" or settings.evidence_bucket is None:
            raise RetentionError("storage_disabled")
        self.bucket = settings.evidence_bucket
        self.assurance: Assurance = assurance_for(settings)
        self.client = client or self._client(settings)

    @staticmethod
    def _client(settings: Settings) -> Any:
        import boto3
        from botocore.config import Config

        return boto3.client(
            "s3",
            endpoint_url=settings.evidence_endpoint_url,
            region_name=settings.evidence_region,
            aws_access_key_id=settings.evidence_access_key_id.get_secret_value(),  # type: ignore[union-attr]
            aws_secret_access_key=settings.evidence_secret_access_key.get_secret_value(),  # type: ignore[union-attr]
            aws_session_token=settings.evidence_session_token.get_secret_value(),  # type: ignore[union-attr]
            config=Config(
                s3={"addressing_style": "path"},
                proxies={},
                retries={"max_attempts": 2, "mode": "standard"},
            ),
        )

    def _require_object_lock(self) -> None:
        try:
            config = self.client.get_object_lock_configuration(Bucket=self.bucket)
        except Exception as exc:
            if _code(exc) == "ObjectLockConfigurationNotFoundError":
                raise RetentionError("object_lock_not_enabled") from exc
            raise RetentionError("object_lock_unavailable") from exc
        if config.get("ObjectLockConfiguration", {}).get("ObjectLockEnabled") != "Enabled":
            raise RetentionError("object_lock_not_enabled")

    def retain(self, key: str, body: bytes, retain_until: datetime) -> RetainedObject:
        """Create once with COMPLIANCE retention, or verify the existing exact object."""
        self._require_object_lock()
        version_id = None
        try:
            response = self.client.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=body,
                ContentType="application/json",
                IfNoneMatch="*",
                ObjectLockMode=REQUIRED_MODE,
                ObjectLockRetainUntilDate=retain_until,
            )
            version_id = response.get("VersionId")
        except Exception as exc:
            # An earlier attempt may have succeeded; only exact read-back makes it safe.
            if _code(exc) not in {"PreconditionFailed", "412", "ConditionalRequestConflict"}:
                raise RetentionError("write_failed") from exc
        if not version_id:
            versions = self.inventory(key).versions.get(key, set())
            if len(versions) != 1:
                raise RetentionError("write_not_found" if not versions else "multiple_versions")
            version_id = next(iter(versions))
        return self.check(key, str(version_id), body)

    def check(self, key: str, version_id: str, body: bytes) -> RetainedObject:
        try:
            response = self.client.get_object(Bucket=self.bucket, Key=key, VersionId=version_id)
            content = response["Body"].read()
        except Exception as exc:
            code = _code(exc)
            missing = code in {"NoSuchKey", "NoSuchVersion", "404"}
            raise RetentionError("object_missing" if missing else "read_failed") from exc
        if content != body:
            raise RetentionError("content_mismatch")
        try:
            # HeadObject on the exact version reports its lock mode and date. It
            # needs s3:GetObjectRetention, like GetObjectRetention itself.
            head = self.client.head_object(Bucket=self.bucket, Key=key, VersionId=version_id)
        except Exception as exc:
            raise RetentionError("retention_unreadable") from exc
        mode = str(head.get("ObjectLockMode") or "")
        until = head.get("ObjectLockRetainUntilDate")
        if mode != REQUIRED_MODE or not isinstance(until, datetime):
            raise RetentionError("retention_not_compliance")
        until = _aware(until).astimezone(UTC)
        if until <= datetime.now(UTC):
            raise RetentionError("retention_expired")
        return RetainedObject(key, version_id, mode, until, self.assurance)

    def inventory(self, prefix: str) -> Inventory:
        """Every retained version, plus keys that have a delete marker, under ``prefix``."""
        versions: dict[str, set[str]] = {}
        markers: set[str] = set()
        try:
            paginator = self.client.get_paginator("list_object_versions")
            for page in paginator.paginate(Bucket=self.bucket, Prefix=prefix):
                for item in page.get("Versions", []):
                    versions.setdefault(str(item["Key"]), set()).add(str(item["VersionId"]))
                for item in page.get("DeleteMarkers", []):
                    markers.add(str(item["Key"]))
        except Exception as exc:
            raise RetentionError("inventory_unavailable") from exc
        return Inventory(versions, markers)


def open_store(settings: Settings) -> RetentionStore:
    return S3ObjectLockStore(settings)
