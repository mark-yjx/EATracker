"""Pydantic request and response models for payment cases.

Conventions (backend guide): money is a decimal string, timestamps are UTC
ISO 8601, missing optional values stay null, unknown input fields are rejected.
"""

from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_serializer,
    field_validator,
    model_validator,
)

from app.core.deadlines import parse_deadline
from app.core.resolution_text import validate_note, validate_reference
from app.modules.cases.workflow import Stage

Hours = Annotated[Decimal, Field(ge=0, max_digits=10, decimal_places=2)]
Rate = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=2)]

_OPTIONAL = (
    "business_reference",
    "approved_hours",
    "agreed_rate",
    "work_start_date",
    "work_end_date",
    "expected_pay_cycle",
    "ps_code",
    "chartfield",
)


def iso_utc(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:  # SQLite returns naive datetimes; they are stored as UTC
        value = value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


# ---------------- requests ----------------


class _StrictModel(BaseModel):
    # Unknown fields (e.g. a client-supplied created_by or payment_id) are rejected.
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class _OptionalCaseFields(_StrictModel):
    business_reference: str | None = Field(default=None, max_length=100)  # engagement / SOW
    approved_hours: Hours | None = None
    agreed_rate: Rate | None = None
    work_start_date: date | None = None
    work_end_date: date | None = None
    expected_pay_cycle: str | None = Field(default=None, max_length=50)
    ps_code: str | None = Field(default=None, max_length=50)
    chartfield: str | None = Field(default=None, max_length=100)
    # Phase 3 R31: an evidenced expected payment date and its source, set together.
    expected_payment_date: date | None = None
    expected_payment_date_source: str | None = Field(default=None, max_length=300)

    @field_validator(
        *_OPTIONAL, "expected_payment_date", "expected_payment_date_source", mode="before"
    )
    @classmethod
    def _blank_means_not_supplied(cls, v: Any) -> Any:
        # An empty form input is "not supplied": it is stored as null. It must never
        # turn into zero, and a real zero must never be read as "not supplied".
        if isinstance(v, str) and v.strip() == "":
            return None
        return v

    @field_validator("approved_hours", "agreed_rate", mode="before")
    @classmethod
    def _numbers_only(cls, v: Any) -> Any:
        if isinstance(v, bool):
            raise ValueError("must be a number")
        return v


class CaseCreate(_OptionalCaseFields):
    """Only the subject and description are needed to create a case.

    Everything else can be completed later with a versioned update.
    """

    subject: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=2000)


class OutcomeIn(_StrictModel):
    """Something that happened outside the system, recorded by Operations."""

    source: str = Field(min_length=1, max_length=120)  # who or where it came from
    reference: str | None = Field(default=None, max_length=120)  # e.g. an HR ticket number
    note: str | None = Field(default=None, max_length=1000)


class CaseUpdate(_OptionalCaseFields):
    """Versioned partial update. Only the fields that are sent are changed.

    An optional field sent as null (or as an empty string) is cleared. The
    subject and description cannot be cleared.
    """

    expected_version: int
    subject: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, min_length=1, max_length=2000)
    stage: Stage | None = None
    outcome: OutcomeIn | None = None
    reason: str | None = Field(default=None, max_length=1000)


class CaseTransfer(_StrictModel):
    """Hand a case over to another colleague (EA-48)."""

    expected_version: int = Field(ge=1)
    new_owner_user_id: UUID
    reason: str = Field(min_length=1, max_length=1000)


class CaseDeprecate(_StrictModel):
    """Archive a Case with a retained audit reason (Phase 3 R27).

    The legacy /deprecate route accepts the same body.
    """

    expected_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=1000)


CaseArchive = CaseDeprecate


class CaseRestore(_StrictModel):
    """Restore an Archived Case. Supervisor only; a reason is retained (Phase 3 R29)."""

    expected_version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=1000)


class CaseDeprecationReceipt(BaseModel):
    """An idempotent acknowledgement, not access to an Archived Case's contents."""

    id: int
    deprecated: Literal[True] = True
    archived: Literal[True] = True


class _ActionDeadline(_StrictModel):
    deadline: datetime | None = None

    @field_validator("deadline", mode="before")
    @classmethod
    def _deadline_with_zone(cls, value: Any) -> datetime | None:
        return parse_deadline(value)

    deadline_source: str | None = Field(default=None, max_length=500)

    @field_validator("deadline_source", mode="before")
    @classmethod
    def _blank_source_is_none(cls, v: Any) -> Any:
        return None if isinstance(v, str) and not v.strip() else v


class ActionCreate(_ActionDeadline):
    """Record the case's current next action (EA-48)."""

    expected_version: int | None = Field(default=None, ge=1)
    description: str = Field(min_length=1, max_length=500)


class ActionUpdate(_ActionDeadline):
    """Edit the active action. Send only what changes; null clears the deadline."""

    expected_version: int | None = Field(default=None, ge=1)
    description: str | None = Field(default=None, min_length=1, max_length=500)


class ActionComplete(_StrictModel):
    expected_version: int | None = Field(default=None, ge=1)
    note: str | None = Field(default=None, max_length=1000)


class BlockerCreate(_StrictModel):
    expected_version: int | None = Field(default=None, ge=1)
    description: str = Field(min_length=1, max_length=1000)
    kind: Literal["ordinary", "business_exception"] = "ordinary"


class BlockerUpdate(_StrictModel):
    expected_version: int | None = Field(default=None, ge=1)
    description: str | None = Field(default=None, min_length=1, max_length=1000)
    resolved: bool | None = None
    resolution_note: str | None = Field(default=None, max_length=2000)
    evidence_reference: str | None = Field(default=None, max_length=500)
    evidence_ids: list[UUID] = Field(default_factory=list, max_length=10)
    note_format: Literal["plain", "markdown"] = "plain"
    submission_id: str | None = Field(default=None, min_length=1, max_length=100)

    @model_validator(mode="after")
    def safe_content(self):
        validate_note(self.resolution_note, self.note_format)
        validate_reference(self.evidence_reference)
        return self


class BlockerReview(_StrictModel):
    expected_version: int = Field(ge=1)
    submission_id: str = Field(min_length=1, max_length=100)
    decision: Literal["approve", "request_changes"]
    note: str = Field(min_length=1, max_length=2000)
    note_format: Literal["plain", "markdown"] = "plain"

    @model_validator(mode="after")
    def safe_content(self):
        validate_note(self.note, self.note_format)
        return self


class BlockerWithdraw(_StrictModel):
    """The submitter takes back a resolution that is still waiting for review."""

    expected_version: int = Field(ge=1)
    submission_id: str = Field(min_length=1, max_length=100)
    note: str = Field(min_length=1, max_length=2000)
    note_format: Literal["plain", "markdown"] = "plain"

    @model_validator(mode="after")
    def safe_content(self):
        validate_note(self.note, self.note_format)
        return self


class BlockerResolutionOut(BaseModel):
    id: UUID
    submission_id: str
    status: str
    note: str
    note_format: str
    evidence_reference: str
    evidence_ids: list[UUID] = Field(default_factory=list)
    actor_name: str
    blocker_description: str
    actor_user_id: UUID
    review_of_id: UUID | None
    created_at: datetime

    @field_serializer("created_at")
    def _dt(self, v):
        return iso_utc(v)


# ---------------- responses ----------------


class BlockerOut(BaseModel):
    id: int
    case_id: int
    description: str
    created_by_user_id: UUID
    created_at: datetime
    updated_at: datetime
    resolved_at: datetime | None
    resolved_by_user_id: UUID | None
    resolution_note: str | None
    kind: str
    resolution_status: str
    evidence_reference: str | None
    evidence_ids: list[UUID] = Field(default_factory=list)
    note_format: str
    submitted_by_user_id: UUID | None
    submitted_by_name: str | None
    submitted_at: datetime | None
    reviewed_by_user_id: UUID | None
    reviewed_by_name: str | None
    reviewed_at: datetime | None
    review_note: str | None
    resolution_entries: list[BlockerResolutionOut]
    is_resolved: bool
    case_version: int  # the case's version after this change

    @field_serializer("created_at", "updated_at", "resolved_at", "submitted_at", "reviewed_at")
    def _dt(self, v):
        return iso_utc(v)


class DueEvaluation(BaseModel):
    """How a due state was decided, so the UI can explain it."""

    evaluated_on: date  # retained for local calendar grouping
    evaluated_at: datetime

    @field_serializer("evaluated_at")
    def _dt(self, value):
        return iso_utc(value)

    timezone: str
    rule_version: str


class ActionOut(BaseModel):
    id: int
    case_id: int
    description: str
    deadline: datetime | None
    deadline_source: str | None
    status: str  # active or completed
    # Only for an active action: no_deadline, due, due_today or overdue.
    due_state: str | None
    due_evaluation: DueEvaluation | None
    # Active: the current case owner. Completed: the owner when it was completed.
    responsible_user_id: UUID
    responsible_display_name: str | None
    responsible_active: bool
    created_by_user_id: UUID
    created_at: datetime
    updated_by_user_id: UUID
    updated_at: datetime
    completed_by_user_id: UUID | None
    completed_at: datetime | None
    completion_note: str | None
    case_version: int  # the case's version after this read or change

    @field_serializer("created_at", "updated_at", "completed_at", "deadline")
    def _dt(self, v):
        return iso_utc(v)


class CaseOut(BaseModel):
    id: int
    payment_id: str
    subject: str
    description: str
    business_reference: str | None
    # Set only for imported Cases: the Payment Reference from the file, kept
    # so Operations can find the Case by the reference they track it with.
    import_reference: str | None = None
    approved_hours: Decimal | None
    agreed_rate: Decimal | None
    work_start_date: date | None
    work_end_date: date | None
    expected_pay_cycle: str | None
    ps_code: str | None
    chartfield: str | None
    stage: str
    allowed_next_stages: list[str]
    owner_user_id: UUID
    owner_display_name: str | None
    owner_active: bool
    is_blocked: bool
    open_blockers: list[BlockerOut]
    source: str
    created_by_user_id: UUID
    created_at: datetime
    updated_at: datetime
    version: int
    current_action: ActionOut | None  # null: no active action
    # Soft deletion (EA-57): only Supervisors ever receive a deprecated Case.
    deprecated: bool = False
    deprecated_at: datetime | None = None
    deprecated_by_user_id: UUID | None = None
    deprecated_by_display_name: str | None = None
    deprecation_reason: str | None = None
    # Phase 3 product names for the same retained state (R27). The deprecated_* fields
    # above stay as legacy aliases for existing clients.
    archived: bool = False
    archived_at: datetime | None = None
    archived_by_user_id: UUID | None = None
    archived_by_display_name: str | None = None
    archive_reason: str | None = None
    # True when the recorded owner is no longer an active Operations user of this
    # team (Phase 3 R29). The owner is kept until a Supervisor hands the Case over.
    owner_needs_assignment: bool = False
    # When the Case last moved into Paid; null before Paid or when history lacks it.
    paid_at: datetime | None = None
    actual_paid_on: date | None = None
    financial_recheck_reason: str | None = None
    # Delayed-payment follow-up (Phase 3 R31), independent of payroll cutoff risk.
    expected_payment_date: date | None = None
    expected_payment_date_source: str | None = None
    late_payment: "LatePaymentOut | None" = None

    @field_serializer("created_at", "updated_at", "deprecated_at", "archived_at", "paid_at")
    def _dt(self, v):
        return None if v is None else iso_utc(v)

    @field_serializer("approved_hours", "agreed_rate")
    def _money(self, v):
        return None if v is None else f"{v:.2f}"


class CaseListOut(BaseModel):
    items: list[CaseOut]
    total: int
    limit: int
    offset: int


class CompletedCaseListOut(CaseListOut):
    """Completed Cases filtered by `paid_at` (inclusive Sydney calendar dates)."""

    date_field: Literal["paid_at"] = "paid_at"
    timezone: str = "Australia/Sydney"
    paid_from: date | None
    paid_to: date | None


class CaseOwnerOut(BaseModel):
    user_id: UUID
    display_name: str | None
    active: bool


class CaseSummaryOut(BaseModel):
    total: int
    stage_counts: dict[str, int]
    blocked_count: int


class HistoryEventOut(BaseModel):
    id: UUID
    event_type: str
    actor_user_id: UUID
    actor_display_name: str | None
    occurred_at: datetime
    case_version: int
    changes: dict
    reason: str | None
    details: dict

    @field_serializer("occurred_at")
    def _dt(self, v):
        return iso_utc(v)


LatePaymentState = Literal[
    "not_applicable",
    "missing_due_date",
    "not_configured",
    "not_late",
    "late",
    "paid",
    "paid_on_time",
    "paid_late",
]


class LatePaymentOut(BaseModel):
    """Delayed-payment follow-up for one Case (Phase 3 R31).

    `elapsed_days` counts Australia/Sydney calendar days from the expected payment
    date to today (or, once paid, to the Sydney payment day). `late` needs
    follow-up; `paid_late` is history only.
    """

    state: LatePaymentState
    expected_payment_date: date | None
    expected_payment_date_source: str | None
    elapsed_days: int | None
    follow_up_after_days: int | None
    day_basis: str
    policy_version: int


class LatePaymentPolicyIn(_StrictModel):
    expected_version: int = Field(ge=0)
    follow_up_after_days: int = Field(ge=0, le=365)
    reason: str = Field(min_length=1, max_length=1000)
    decision_reference: str | None = Field(default=None, max_length=300)


class LatePaymentPolicyOut(BaseModel):
    version: int
    configured: bool
    follow_up_after_days: int | None
    day_basis: str
    decision_reference: str | None
    reason: str | None
    updated_at: datetime | None
    updated_by: str | None

    @field_serializer("updated_at")
    def _dt(self, v):
        return None if v is None else iso_utc(v)


CaseOut.model_rebuild()
