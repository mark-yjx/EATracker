import re
from datetime import UTC, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

AmountBasis = Literal["absolute_variance", "actual_payment_amount"]
ReviewBoundary = Literal["greater_than", "greater_than_or_equal"]
DECIMAL_AMOUNT = re.compile(r"^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$")


def _decimal_string(value: object) -> Decimal:
    if not isinstance(value, str) or DECIMAL_AMOUNT.fullmatch(value) is None:
        raise ValueError("Enter a decimal string with at most 12 whole digits and 2 decimals.")
    return Decimal(value)


class ReviewPolicyPermissions(BaseModel):
    can_edit: bool


class ReviewPolicyOut(BaseModel):
    version: int
    confirmed: bool
    amount_basis: AmountBasis | None
    currency: str | None
    threshold: Decimal | None
    boundary: ReviewBoundary | None
    permissions: ReviewPolicyPermissions
    updated_at: datetime | None
    updated_by: str | None
    audit_reference: str | None

    @field_serializer("threshold")
    def serialize_threshold(self, value: Decimal | None) -> str | None:
        return None if value is None else format(value.quantize(Decimal("0.01")), "f")

    @field_serializer("updated_at")
    def serialize_updated_at(self, value: datetime | None) -> str | None:
        if value is None:
            return None
        if value.tzinfo is None or value.utcoffset() is None:
            value = value.replace(tzinfo=UTC)
        return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


class PolicyConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    expected_version: int = Field(ge=0)
    submission_id: str = Field(min_length=1, max_length=100)
    amount_basis: AmountBasis
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    threshold: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    boundary: ReviewBoundary
    confirmation_reference: str = Field(min_length=1, max_length=500)
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("submission_id", "confirmation_reference", "reason")
    @classmethod
    def required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Must not be blank.")
        return normalized

    @field_validator("threshold", mode="before")
    @classmethod
    def decimal_string_only(cls, value: object) -> Decimal:
        return _decimal_string(value)


class ReviewPolicyThresholdUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    expected_version: int = Field(ge=1)
    submission_id: str = Field(min_length=1, max_length=100)
    threshold: Decimal = Field(gt=0, max_digits=14, decimal_places=2)
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("submission_id", "reason")
    @classmethod
    def required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Must not be blank.")
        return normalized

    @field_validator("threshold", mode="before")
    @classmethod
    def decimal_string_only(cls, value: object) -> Decimal:
        return _decimal_string(value)


class ReviewEvaluationOut(BaseModel):
    case_id: int
    case_version: int
    configuration_version: int | None
    decision: Literal["required", "not_required", "pending_confirmation"]
    explanation: str
    evaluated_amount: Decimal | None
    currency: str | None
    independent_reviewer: bool

    @field_serializer("evaluated_amount")
    def serialize_amount(self, value: Decimal | None) -> str | None:
        return None if value is None else format(value, "f")
