"""Contracts for provenance-preserving actual-payment imports."""

from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Literal
from uuid import UUID

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    JsonValue,
    field_serializer,
    field_validator,
    model_validator,
)

from app.core.resolution_text import validate_note, validate_reference
from app.modules.calculations.schemas import iso_utc

CoverageStatus = Literal["complete", "partial", "unknown"]
ImportOutcome = Literal["imported", "duplicate", "conflict"]
AmountBasis = Literal["above_ea_supplement", "total_pay", "base_ea", "unknown"]
PaymentReferenceType = Literal["external_obligation", "internal_payment_id", "unknown"]
SourceKind = Literal["synthetic", "supplied"]
ExpectedBasis = Literal["above_ea_supplement"]


class ActualPaymentRowIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    external_row_id: str = Field(min_length=1, max_length=200)
    payment_reference: str | None = Field(default=None, max_length=200)
    payment_reference_type: PaymentReferenceType = "unknown"
    amount: Decimal | None = None
    currency: str | None = Field(default=None, max_length=12)
    paid_at: datetime | None = None

    @field_validator("external_row_id", "payment_reference", "currency")
    @classmethod
    def trim_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("Must not be blank.")
        return normalized

    @field_validator("amount", mode="before")
    @classmethod
    def decimal_string_only(cls, value):
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("Amount must be a decimal string or null.")
        try:
            amount = Decimal(value)
        except InvalidOperation as exc:
            raise ValueError("Amount must be a valid decimal string.") from exc
        if not amount.is_finite() or len(value) > 100:
            raise ValueError("Amount must be a finite decimal with at most 100 characters.")
        return amount

    @field_validator("paid_at")
    @classmethod
    def require_aware_time(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("paid_at must include a timezone.")
        return value


class ActualPaymentImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_name: str = Field(min_length=1, max_length=120)
    source_reference: str = Field(min_length=1, max_length=300)
    source_kind: SourceKind
    amount_basis: AmountBasis
    currency: str | None = Field(default=None, max_length=12)
    period_start: date | None = None
    period_end: date | None = None
    cutoff_at: datetime | None = None
    coverage_status: CoverageStatus
    rows: list[ActualPaymentRowIn] = Field(max_length=500)

    @field_validator("source_name", "source_reference")
    @classmethod
    def trim_source(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Must not be blank.")
        return value

    @field_validator("currency")
    @classmethod
    def trim_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("Currency must not be blank.")
        return normalized

    @field_validator("period_end")
    @classmethod
    def valid_period(cls, value: date | None, info):
        start = info.data.get("period_start")
        if value is not None and start is not None and value < start:
            raise ValueError("period_end must not be before period_start.")
        return value

    @field_validator("cutoff_at")
    @classmethod
    def aware_cutoff(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("cutoff_at must include a timezone.")
        return value

    @model_validator(mode="after")
    def complete_coverage_has_window(self):
        if self.coverage_status == "complete" and (
            self.period_start is None or self.period_end is None or self.cutoff_at is None
        ):
            raise ValueError("Complete coverage requires period_start, period_end and cutoff_at.")
        return self


class ActualPaymentOut(BaseModel):
    id: UUID
    source_name: str
    source_reference: str
    first_import_id: UUID
    external_row_id: str
    payment_reference: str | None
    payment_reference_type: PaymentReferenceType = "unknown"
    amount: str | None
    amount_basis: AmountBasis
    currency: str | None
    paid_at: datetime | None

    @field_serializer("paid_at")
    def time(self, value: datetime | None) -> str | None:
        return None if value is None else iso_utc(value)


class AllocationProgressOut(BaseModel):
    version: int
    allocated: str
    remaining: str | None
    case_ids: list[int]
    deprecated_case_ids: list[int]


class ActualPaymentImportRowOut(BaseModel):
    row_number: int
    outcome: ImportOutcome
    submitted: dict
    actual_payment: ActualPaymentOut | None
    allocation_progress: AllocationProgressOut | None = None


class ActualPaymentImportOut(BaseModel):
    id: UUID
    source_name: str
    source_reference: str
    source_kind: SourceKind
    amount_basis: AmountBasis
    currency: str | None
    period_start: date | None
    period_end: date | None
    cutoff_at: datetime | None
    coverage_status: CoverageStatus
    created_by_user_id: UUID
    created_at: datetime
    rows: list[ActualPaymentImportRowOut]

    @field_serializer("cutoff_at", "created_at")
    def time(self, value: datetime | None) -> str | None:
        return None if value is None else iso_utc(value)


MatchStatus = Literal["matched", "partial", "ambiguous", "unmatched", "unknown", "duplicate"]
AggregationMethod = Literal["single", "sum"]


class ReconciliationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_case_version: int = Field(ge=1)
    calculation_result_id: int = Field(ge=1)
    expected_currency: str = Field(min_length=1, max_length=12)
    source_import_id: UUID
    reason: str | None = Field(default=None, max_length=2000)

    @field_validator("expected_currency")
    @classmethod
    def trim_currency(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Expected currency must not be blank.")
        return normalized

    @field_validator("reason")
    @classmethod
    def trim_reason(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None


class ReconciliationRunOut(BaseModel):
    id: UUID
    case_id: int
    run_version: int
    case_version: int
    calculation_result_id: int
    calculation_version: int
    rule_version: str | None
    expected_basis: Literal["above_ea_supplement"]
    expected_currency: str
    expected_amount: str | None
    actual_amount: str | None
    actual_currency: str | None
    actual_basis: AmountBasis | None = None
    variance_formula: str
    variance: str | None
    match_status: MatchStatus
    coverage_status: CoverageStatus
    aggregation_method: AggregationMethod | None
    comparison_status: Literal["comparable", "not_comparable", "review_required"]
    reason: str | None
    actual_payments: list[ActualPaymentOut]
    allocation_versions: dict[str, int] = Field(default_factory=dict)
    source_kind: SourceKind | None = None
    source_name: str | None = None
    source_reference: str | None = None
    source_import_id: UUID | None = None
    match_rule_version: str = "payment-id-exact-v1"
    period_start: date | None = None
    period_end: date | None = None
    cutoff_at: datetime | None = None
    coverage_explanation: str | None = None
    stale: bool = False
    created_by_user_id: UUID
    created_at: datetime

    @field_serializer("created_at")
    def time(self, value: datetime) -> str:
        return iso_utc(value)


InvestigationStatus = Literal[
    "investigating",
    "awaiting_finance",
    "awaiting_payment",
    "accepted_difference",
    "pending_review",
    "changes_requested",
]


class InvestigationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    submission_id: str = Field(min_length=1, max_length=100)
    expected_version: int = Field(ge=0)
    run_id: UUID
    run_version: int = Field(ge=1)
    status: InvestigationStatus
    note: str = Field(min_length=1, max_length=2000)
    note_format: Literal["plain", "markdown"] = "plain"
    finance_contact: str | None = Field(default=None, max_length=200)
    evidence_reference: str = Field(default="", max_length=500)
    evidence_ids: list[UUID] = Field(default_factory=list, max_length=10)

    @field_validator("submission_id", "note", "finance_contact")
    @classmethod
    def required_text_not_blank(cls, value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        if not normalized:
            raise ValueError("Must not be blank.")
        return normalized

    @model_validator(mode="after")
    def finance_contact_for_waiting_statuses(self):
        validate_note(self.note, self.note_format)
        self.evidence_reference = self.evidence_reference.strip()
        validate_reference(self.evidence_reference)
        if not self.evidence_reference and not self.evidence_ids:
            raise ValueError("Attach evidence or provide a traceable reference.")
        if self.status in {"awaiting_finance", "awaiting_payment"} and not self.finance_contact:
            raise ValueError("finance_contact is required for this status.")
        return self


class InvestigationEntryOut(BaseModel):
    id: UUID
    submission_id: str
    run_id: UUID
    run_version: int
    status: InvestigationStatus
    note: str
    note_format: str
    review_of_id: UUID | None
    actor_user_id: UUID
    finance_contact: str
    evidence_reference: str
    evidence_ids: list[UUID] = Field(default_factory=list)
    actor_name: str
    recorded_at: datetime

    @field_serializer("recorded_at")
    def time(self, value: datetime) -> str:
        return iso_utc(value)


class InvestigationRecordOut(BaseModel):
    version: int
    entries: list[InvestigationEntryOut]


class ReconciliationPermissionsOut(BaseModel):
    can_record_investigation: bool
    can_accept_difference: bool = False
    can_review_difference: bool = False


class InvestigationReview(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    submission_id: str = Field(min_length=1, max_length=100)
    expected_version: int = Field(ge=1)
    decision: Literal["approve", "request_changes"]
    note: str = Field(min_length=1, max_length=2000)
    note_format: Literal["plain", "markdown"] = "plain"

    @model_validator(mode="after")
    def safe_content(self):
        validate_note(self.note, self.note_format)
        return self


class MoneyOut(BaseModel):
    amount: str
    currency: str


ViewPaymentBasis = Literal["above_ea", "agreed_amount", "base_ea"]
ComparisonKind = Literal["equal", "under", "over", "missing", "unknown", "partial", "ambiguous"]


class ExpectedProjectionOut(BaseModel):
    amount: MoneyOut | None
    basis: ViewPaymentBasis | None
    calculation_version: int | None
    rule_version: str | None


class ActualProjectionOut(BaseModel):
    amount: MoneyOut | None
    basis: ViewPaymentBasis | None
    source: str | None


class ComparisonProjectionOut(BaseModel):
    kind: ComparisonKind
    variance: MoneyOut | None
    explanation: str
    rule_version: str | None
    tolerance: MoneyOut | None


class CoverageProjectionOut(BaseModel):
    status: CoverageStatus
    period: str | None
    cutoff: str | None
    explanation: str


class SourceRowProjectionOut(BaseModel):
    id: str
    source: str
    source_row: str
    reference: str
    reference_type: PaymentReferenceType = "unknown"
    paid_on: str | None
    amount: MoneyOut | None
    allocated_amount: MoneyOut | None = None
    allocation_version: int | None = None
    allocation: Literal["included", "candidate", "excluded"]
    explanation: str


class FindingProjectionOut(BaseModel):
    id: str
    title: str
    explanation: str
    blocking: bool
    state: Literal["open", "reviewed"]
    source_row_ids: list[str]


class ReconciliationSnapshotOut(BaseModel):
    difference_reviewed: bool = False
    financial_completion_eligible: bool = False
    financial_completion_blockers: list[str] = Field(default_factory=list)
    data_origin: SourceKind
    case_id: int
    payment_reference: str
    run_id: UUID
    run_version: int
    generated_at: datetime
    expected: ExpectedProjectionOut
    actual: ActualProjectionOut
    comparison: ComparisonProjectionOut
    coverage: CoverageProjectionOut
    sources: list[SourceRowProjectionOut]
    findings: list[FindingProjectionOut]
    # Additive extension: ReconciliationViewState has a distinct stale variant.
    stale: bool

    @field_serializer("generated_at")
    def generated_at_utc(self, value: datetime) -> str:
        return iso_utc(value)


class PaymentAssessmentReasonOut(BaseModel):
    code: str
    message: str
    kind: Literal["action", "pending", "information"]


class PaymentAssessmentOut(BaseModel):
    state: Literal["needs_action", "pending_verification", "no_open_exception", "not_due"]
    reasons: list[PaymentAssessmentReasonOut]
    freshness: Literal["not_compared", "stale", "current"]
    case_version: int
    comparison_version: int | None
    expected: MoneyOut | None
    actual: MoneyOut | None
    variance: MoneyOut | None
    amount_basis: str | None
    policy_version: int
    policy_versions: dict[str, int]
    late_payment: dict[str, Any]
    next_action: dict[str, str] | None
    evaluated_at: str


class ReconciliationReadOut(BaseModel):
    assessment: PaymentAssessmentOut | None = None
    workflow: dict[str, Any] | None = None
    workflow_options: list[dict[str, Any]] = Field(default_factory=list)
    detail_comparison: dict[str, Any] | None = None
    case_id: int
    snapshot: ReconciliationSnapshotOut | None
    investigation: InvestigationRecordOut
    permissions: ReconciliationPermissionsOut


class AllocationLineOut(BaseModel):
    case_id: int
    amount: str
    attribution: str


class AllocationDraftSaveIn(BaseModel):
    """Client-owned operation identity; payment/team/actor remain server-bound."""

    model_config = ConfigDict(extra="forbid")

    expected_version: int = Field(ge=0)
    operation_id: str = Field(min_length=1, max_length=100)
    fields: dict[str, JsonValue] = Field(default_factory=dict)
    based_on_proposal_id: UUID | None = None


class AllocationDraftOut(BaseModel):
    draft_id: UUID
    payment_id: UUID
    version: int
    fields: dict[str, JsonValue]
    updated_at: datetime

    @field_serializer("updated_at")
    def updated_at_utc(self, value: datetime) -> str:
        return iso_utc(value)


class AllocationSnapshotOut(BaseModel):
    payment_id: UUID
    version: int
    source_token: str
    source_amount: str | None
    source_currency: str | None
    source_basis: str
    source_usable: bool
    source_issues: list[str]
    lines: list[AllocationLineOut]
    allocated: str
    remaining: str | None


class AllocationProposalSubmitIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_draft_version: int = Field(ge=1)
    operation_id: str = Field(min_length=1, max_length=100)


class AllocationProposalApplyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_event_version: int = Field(ge=1)
    operation_id: str = Field(min_length=1, max_length=100)


class AllocationReviewOutcomeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_event_version: int = Field(ge=1)
    operation_id: str = Field(min_length=1, max_length=100)
    outcome: Literal[
        "returned", "rejected_issue_remains", "rejected_original_preserved", "withdrawn"
    ]
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason")
    @classmethod
    def reason_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Explain this decision.")
        return value


class AllocationOperationOut(BaseModel):
    operation_id: str
    kind: str
    resource_id: UUID
    version: int
    changed_case_ids: list[int]


class AllocationProposalOut(BaseModel):
    id: UUID
    payment_id: UUID
    version: int
    status: str
    source_token: str
    base_version: int
    currency: str
    requires_review: bool
    submitted_by_user_id: UUID
    material_editor_ids: list[UUID]
    changed_case_ids: list[int]
    reason: str
    lines: list[AllocationLineOut]
