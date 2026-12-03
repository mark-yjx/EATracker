"""Request/response contracts for supervisor EA rule lifecycle operations."""

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.modules.calculations.schemas import iso_utc


class EARuleCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: str = Field(min_length=1, max_length=50, pattern=r"^[A-Za-z0-9._-]+$")
    ea_rate: Decimal = Field(gt=0, max_digits=12, decimal_places=4)
    effective_from: date
    effective_to: date
    business_validation_status: Literal["confirmed", "demonstrator", "pending"] = "pending"
    source_reference: str = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("version", "source_reference", "reason")
    @classmethod
    def trim_nonempty_text(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This value must not be blank.")
        return value


class EARuleAction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_lifecycle_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("A reason is required.")
        return value


class EARuleSupersede(EARuleCreate):
    expected_lifecycle_version: int = Field(ge=1)


class EARuleOut(BaseModel):
    id: int
    version: str
    ea_rate: Decimal
    effective_from: date
    effective_to: date
    business_validation_status: Literal["confirmed", "demonstrator", "pending"]
    source_reference: str | None
    formula_version: str
    rounding_version: str
    supersedes_rule_id: int | None
    lifecycle_state: Literal["draft", "validated", "publish_pending", "published", "retired"]
    lifecycle_version: int
    created_at: datetime

    @field_serializer("ea_rate")
    def _rate(self, value: Decimal) -> str:
        return f"{value:.4f}"

    @field_serializer("created_at")
    def _time(self, value: datetime) -> str:
        return iso_utc(value)


class EARuleLifecycleOut(BaseModel):
    lifecycle_version: int
    action: Literal["created", "validated", "published", "retired"]
    actor_user_id: str
    occurred_at: datetime
    reason: str
    validation_evidence: dict | None

    @field_serializer("occurred_at")
    def _time(self, value: datetime) -> str:
        return iso_utc(value)


class CheckpointStatusOut(BaseModel):
    storage_mode: str
    status: str
    chain_id: str | None = None
    entry_count: int = 0
    pending_count: int
    anchored_count: int
    failed_count: int
    status_source: str
    highest_anchored_sequence: int = 0
    entries: list[dict] = Field(default_factory=list)
