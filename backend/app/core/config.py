from datetime import date
from typing import Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="DONUT_", env_file=".env", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    database_url: SecretStr = SecretStr(
        "postgresql+psycopg://donut:local-development-only@localhost:55432/donut"
    )
    allowed_origins: list[str] = ["http://localhost:8000", "http://127.0.0.1:8000"]
    session_idle_seconds: int = Field(default=1800, ge=60, le=86400)
    session_absolute_seconds: int = Field(default=28800, ge=60, le=604800)
    # Prefix of generated Payment IDs, for example AEA-2026-000123.
    payment_id_prefix: str = Field(default="AEA", pattern=r"^[A-Z]{2,8}$")
    # Enable with the migrated Settings UI. Compatibility mode preserves the
    # current main frontend until that release is independently accepted.
    policy_publication_required: bool = False
    email_intake_mock_enabled: bool = False
    email_intake_enabled: bool = False
    email_intake_token: SecretStr | None = None
    email_intake_user_id: UUID | None = None
    email_intake_team_id: UUID | None = None
    email_intake_recipient: str | None = Field(default=None, max_length=254)
    smtp_mailbox_config_file: str = ""
    checkpoint_storage_mode: Literal["disabled", "moto", "s3"] = "disabled"
    checkpoint_endpoint_url: str | None = None
    checkpoint_bucket: str | None = None
    checkpoint_region: str | None = None
    checkpoint_access_key_id: SecretStr | None = None
    checkpoint_secret_access_key: SecretStr | None = None
    checkpoint_session_token: SecretStr | None = None
    # EA-68: separately controlled policy-evidence store. Retention days,
    # custodian and the bulletin start are deployment decisions with no default.
    evidence_storage_mode: Literal["disabled", "moto", "s3"] = "disabled"
    evidence_endpoint_url: str | None = None
    evidence_bucket: str | None = None
    evidence_region: str | None = None
    evidence_access_key_id: SecretStr | None = None
    evidence_secret_access_key: SecretStr | None = None
    evidence_session_token: SecretStr | None = None
    evidence_retention_days: int | None = Field(default=None, ge=1, le=36500)
    evidence_custodian: str | None = Field(default=None, max_length=200)
    bulletin_start_date: date | None = None

    @model_validator(mode="after")
    def validate_security(self) -> "Settings":
        if self.smtp_mailbox_config_file:
            from app.core.smtp_mailbox import read_config

            mailbox = read_config(self.smtp_mailbox_config_file)
            self.email_intake_enabled = True
            self.email_intake_token = mailbox.receiver_token
            self.email_intake_user_id = mailbox.user_id
            self.email_intake_team_id = mailbox.team_id
            self.email_intake_recipient = mailbox.recipient
        if self.email_intake_enabled:
            import re

            if (
                self.email_intake_token is None
                or len(self.email_intake_token.get_secret_value()) < 32
                or self.email_intake_user_id is None
                or self.email_intake_team_id is None
                or not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+", self.email_intake_recipient or "")
            ):
                raise ValueError(
                    "Email intake requires a 32+ character secret, user, team and recipient"
                )
            self.email_intake_recipient = (self.email_intake_recipient or "").casefold()
        if not self.allowed_origins:
            raise ValueError("At least one explicit browser origin is required")
        for origin in self.allowed_origins:
            parts = urlsplit(origin)
            if (
                parts.scheme not in {"http", "https"}
                or not parts.netloc
                or parts.path
                or parts.query
                or parts.fragment
                or parts.username
                or parts.password
            ):
                raise ValueError("Origins must be exact scheme://host[:port] values")
            if self.environment == "production" and parts.scheme != "https":
                raise ValueError("Production browser origins require HTTPS")
        if self.session_idle_seconds > self.session_absolute_seconds:
            raise ValueError("Idle expiry cannot exceed absolute expiry")
        _validate_store(
            "Checkpoint",
            self.checkpoint_storage_mode,
            self.checkpoint_endpoint_url,
            self.checkpoint_bucket,
            self.checkpoint_region,
            (
                self.checkpoint_access_key_id,
                self.checkpoint_secret_access_key,
                self.checkpoint_session_token,
            ),
            {"127.0.0.1", "localhost", "checkpoint-mock"},
        )
        _validate_store(
            "Evidence",
            self.evidence_storage_mode,
            self.evidence_endpoint_url,
            self.evidence_bucket,
            self.evidence_region,
            (
                self.evidence_access_key_id,
                self.evidence_secret_access_key,
                self.evidence_session_token,
            ),
            {"127.0.0.1", "localhost", "checkpoint-mock"},
        )
        if self.evidence_storage_mode != "disabled":
            if self.evidence_retention_days is None:
                raise ValueError("Evidence storage requires an explicit retention period")
            if self.evidence_bucket == self.checkpoint_bucket:
                raise ValueError("Evidence storage must use a separately controlled bucket")
        if self.environment != "test" and not self.database_url.get_secret_value().startswith(
            "postgresql+psycopg://"
        ):
            raise ValueError("Application runtime requires PostgreSQL with psycopg")
        return self

    @property
    def secure_cookies(self) -> bool:
        return self.environment == "production"

    @property
    def session_cookie(self) -> str:
        return "__Host-donut-session" if self.secure_cookies else "donut-dev-session"

    @property
    def csrf_cookie(self) -> str:
        return "__Host-donut-csrf" if self.secure_cookies else "donut-dev-csrf"


def _validate_store(
    label: str,
    mode: str,
    endpoint_url: str | None,
    bucket: str | None,
    region: str | None,
    credentials: tuple[SecretStr | None, SecretStr | None, SecretStr | None],
    mock_hosts: set[str],
) -> None:
    if mode == "disabled":
        return
    if not all((bucket, region)):
        raise ValueError(f"{label} storage requires an explicit bucket and region")
    if any(value is None for value in credentials):
        raise ValueError(f"{label} storage requires explicit credentials")
    if mode == "moto":
        endpoint = urlsplit(endpoint_url or "")
        if (
            endpoint.scheme != "http"
            or endpoint.hostname not in mock_hosts
            or endpoint.username
            or endpoint.password
            or endpoint.path
            or endpoint.query
            or endpoint.fragment
            or any(
                value is None or value.get_secret_value() != "mock-only" for value in credentials
            )
        ):
            raise ValueError("Moto mode accepts only the explicit local mock endpoint/credentials")
    elif endpoint_url is not None:
        raise ValueError("Production S3 mode uses the configured AWS endpoint, not a custom URL")
