from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

Assurance = Literal["not_configured", "mock_only", "locked_retention_verified"]


class StorageOut(BaseModel):
    mode: Literal["disabled", "moto", "s3"]
    assurance: Assurance
    retention_days: int | None
    custodian: str | None
    # True only for a real S3 store whose latest independent verification passed.
    locked_retention_verified: bool


class FailingJobOut(BaseModel):
    subject_kind: Literal["policy_revision", "bulletin"]
    subject_ref: str
    attempts: int
    last_error_code: str | None
    last_attempt_at: str | None


class EvidenceOut(BaseModel):
    pending: int
    failing: list[FailingJobOut]
    retained: int


class VerificationOut(BaseModel):
    status: Literal["verified", "pending", "conflict", "unavailable", "not_configured"]
    assurance: Assurance
    verified_at: str | None
    finding_count: int


class BulletinStateOut(BaseModel):
    schedule_configured: bool
    latest_period: str | None
    missing_periods: list[str]
    stale: bool


class ScheduledPolicyOut(BaseModel):
    policy_kind: Literal["review", "late_payment", "ps_code"]
    version: int
    effective_at: str | None
    evidence: Literal["not_recorded", "pending", "retained"]
    evidence_ready: bool


class EvidenceStatusOut(BaseModel):
    storage: StorageOut
    evidence: EvidenceOut
    verification: VerificationOut | None
    bulletins: BulletinStateOut
    scheduled_policies: list[ScheduledPolicyOut]
    decisions_pending: list[str]


class BulletinSummaryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    period_key: str
    revision: int
    supersedes_id: UUID | None
    period_start: date
    period_end: date
    content_sha256: str
    correction_reason: str | None
    created_at: datetime


class BulletinOut(BulletinSummaryOut):
    content: dict


class CorrectionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=1000)
