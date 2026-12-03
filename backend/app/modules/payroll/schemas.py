from datetime import date, datetime
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

from app.core.deadlines import SYDNEY, parse_deadline, utc_string
from app.modules.audit.schemas import AuditEventOut


class PayrollHistoryOut(AuditEventOut):
    actor_name: str


class SettingsValues(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    warning_days: int | None = Field(default=None, ge=0, le=365, strict=True)
    escalation_contact: str | None = Field(default=None, min_length=1, max_length=200)
    special_deadline: datetime | None = None

    @field_validator("special_deadline", mode="before")
    @classmethod
    def _deadline(cls, value):
        return parse_deadline(value)

    @field_serializer("special_deadline")
    def _deadline_string(self, value):
        return utc_string(value)

    special_label: str | None = Field(default=None, min_length=1, max_length=120)
    special_source: str | None = Field(default=None, min_length=1, max_length=500)

    @model_validator(mode="after")
    def sourced_deadline(self):
        fields = (self.special_deadline, self.special_label, self.special_source)
        if any(v is not None for v in fields) and not all(v is not None for v in fields):
            raise ValueError("A special deadline needs both a label and a source.")
        return self


class SettingsWrite(SettingsValues):
    expected_version: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=1000)


class SettingsOut(SettingsValues):
    version: int
    timezone: str = "Australia/Sydney"
    day_basis: str = "calendar_days"


class CycleValues(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    label: str = Field(min_length=1, max_length=120)
    period_start: date
    period_end: date
    cutoff: datetime

    @field_validator("cutoff", mode="before")
    @classmethod
    def _cutoff(cls, value):
        return parse_deadline(value)

    @field_serializer("cutoff")
    def _cutoff_string(self, value):
        return utc_string(value)

    pay_date: date
    source: str = Field(min_length=1, max_length=500)
    active: bool = True

    @model_validator(mode="after")
    def dates_in_order(self):
        if (
            self.period_end < self.period_start
            or self.pay_date < self.cutoff.astimezone(SYDNEY).date()
        ):
            raise ValueError(
                "Period end must follow its start, and pay date must not precede cutoff."
            )
        return self


class CycleWrite(CycleValues):
    expected_version: int = Field(ge=0)
    reason: str = Field(min_length=1, max_length=1000)


class CycleOut(CycleValues):
    id: UUID
    version: int


class CycleAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    expected_case_version: int = Field(ge=1)
    cycle_id: UUID | None
    reason: str = Field(min_length=1, max_length=1000)


class RiskReason(BaseModel):
    code: str
    label: str
    deadline: datetime
    minutes_remaining: int

    @field_serializer("deadline")
    def _deadline_string(self, value):
        return utc_string(value)

    source: str
    state: str
    days_remaining: int


class CasePayrollOut(BaseModel):
    case_id: int
    case_version: int
    cycle: CycleOut | None
    settings: SettingsOut
    state: str
    explanation: str
    evaluated_on: date
    evaluated_at: datetime
    timezone: str = "Australia/Sydney"

    @field_serializer("evaluated_at")
    def _evaluated_string(self, value):
        return utc_string(value)

    reasons: list[RiskReason]
