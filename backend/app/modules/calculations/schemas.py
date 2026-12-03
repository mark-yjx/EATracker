"""API contracts for calculation rules and immutable calculation results."""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer


def iso_utc(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


class CalculationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_version: int = Field(ge=1)


class CalculationRuleOut(BaseModel):
    id: int
    version: str
    ea_rate: Decimal
    effective_from: date
    effective_to: date
    business_validation_status: Literal["confirmed", "demonstrator", "pending"]
    created_at: datetime

    @field_serializer("ea_rate")
    def _rate(self, value: Decimal) -> str:
        return f"{value:.4f}"

    @field_serializer("created_at")
    def _time(self, value: datetime) -> str:
        return iso_utc(value)


class CalculationInputOut(BaseModel):
    approved_hours: Decimal | None
    agreed_rate: Decimal | None
    work_start_date: date | None
    work_end_date: date | None

    @field_serializer("approved_hours", "agreed_rate")
    def _decimal(self, value: Decimal | None) -> str | None:
        return None if value is None else f"{value:.2f}"


class CalculationRuleSnapshotOut(BaseModel):
    id: int
    version: str
    ea_rate: Decimal
    effective_from: date
    effective_to: date
    business_validation_status: Literal["confirmed", "demonstrator", "pending"] | None = None

    @field_serializer("ea_rate")
    def _rate(self, value: Decimal) -> str:
        return f"{value:.4f}"


class CalculationAmountsOut(BaseModel):
    agreed_amount: Decimal | None
    base_ea: Decimal | None
    above_ea: Decimal | None

    @field_serializer("agreed_amount", "base_ea", "above_ea")
    def _money(self, value: Decimal | None) -> str | None:
        return None if value is None else f"{value:.2f}"


class CalculationStepOut(BaseModel):
    name: str
    expression: str
    operands: dict[str, str]
    unrounded_result: str
    rounded_result: str


class CalculationIssueOut(BaseModel):
    code: str
    message: str
    field: str | None
    severity: Literal["review_required", "invalid"]


class CalculationValidationOut(BaseModel):
    status: Literal["valid", "review_required", "invalid"]
    issues: list[CalculationIssueOut]


class CalculationFormulaOut(BaseModel):
    version: str
    expression: str


class CalculationRoundingOut(BaseModel):
    mode: str
    scale: int


class CalculationOut(BaseModel):
    id: int
    case_id: int
    calculation_version: int
    case_version: int
    inputs: CalculationInputOut
    rule: CalculationRuleSnapshotOut | None
    amounts: CalculationAmountsOut
    formula: CalculationFormulaOut
    rounding: CalculationRoundingOut
    steps: list[CalculationStepOut]
    validation: CalculationValidationOut
    calculated_by_user_id: UUID
    calculated_at: datetime

    @field_serializer("calculated_at")
    def _time(self, value: datetime) -> str:
        return iso_utc(value)
