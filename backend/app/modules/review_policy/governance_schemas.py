"""Backend contract for 67; no UI or payment-assessment decisions live here."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.modules.cases.workflow import Stage
from app.modules.review_policy.schemas import AmountBasis, ReviewBoundary, _decimal_string

PolicyKind = Literal["review", "late_payment", "ps_code"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ReviewValues(Strict):
    kind: Literal["review"]
    amount_basis: AmountBasis
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    threshold: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    boundary: ReviewBoundary
    confirmation_reference: str = Field(min_length=1, max_length=500)

    @field_validator("threshold", mode="before")
    @classmethod
    def amount(cls, value: object) -> Decimal:
        return _decimal_string(value).quantize(Decimal("0.01"))


class LateValues(Strict):
    kind: Literal["late_payment"]
    follow_up_after_days: int = Field(ge=0, le=365, strict=True)
    decision_reference: str | None = Field(default=None, min_length=1, max_length=300)


class PsValues(Strict):
    kind: Literal["ps_code"]
    required_from_stage: Stage | None
    decision_reference: str = Field(min_length=1, max_length=500)


class PreviewIn(Strict):
    expected_draft_version: int = Field(ge=0, strict=True)
    expected_policy_version: int = Field(ge=0, strict=True)
    values: Annotated[ReviewValues | LateValues | PsValues, Field(discriminator="kind")]
    reason: str = Field(min_length=1, max_length=1000)
    # NULL means effective at confirmation, not at preview creation.
    effective_at: datetime | None = None

    @field_validator("effective_at")
    @classmethod
    def timezone_required(cls, value: datetime | None) -> datetime | None:
        if value is not None:
            if value.tzinfo is None or value.utcoffset() is None:
                raise ValueError("Supply an explicit timezone for the effective time.")
            return value.astimezone(UTC)
        return None


class PublishIn(Strict):
    submission_id: str = Field(min_length=1, max_length=100)
    preview_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    confirmed: Literal[True]

    @field_validator("confirmed", mode="before")
    @classmethod
    def explicit_confirmation(cls, value: object) -> object:
        if value is not True:
            raise ValueError("Explicit Admin confirmation is required.")
        return value


class PreviewOut(BaseModel):
    id: UUID
    draft_id: UUID
    draft_version: int
    policy_kind: PolicyKind
    expected_version: int
    before_values: dict
    proposed_values: dict
    impact: dict
    preview_sha256: str
    reason: str
    created_at: datetime
    expires_at: datetime
    effective_at: datetime | None


class PublicationOut(BaseModel):
    submission_id: str
    preview_id: UUID
    policy_kind: PolicyKind
    version: int
    effective_at: datetime
    created_at: datetime


class PolicyRevisionOut(BaseModel):
    kind: PolicyKind
    version: int
    values: dict
    reason: str | None
    created_at: datetime | None
    effective_at: datetime | None
    changed_by_user_id: UUID | None
    status: Literal["unconfigured", "effective", "scheduled", "superseded"]


class CatalogOut(BaseModel):
    write_mode: Literal["compatibility", "preview_required"]
    policies: list[PolicyRevisionOut]
    latest_versions: dict[PolicyKind, int]
    scheduled: list[PolicyRevisionOut]
    effective_versions: dict[PolicyKind, int]
    permissions: dict[str, bool]
