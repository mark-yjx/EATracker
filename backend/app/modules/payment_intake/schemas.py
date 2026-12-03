"""HTTP contracts for actual-payment evidence previews (Phase 3 package 03)."""

import base64
import binascii
from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.modules.calculations.schemas import iso_utc
from app.modules.payment_intake.template import FIELDS

AmountBasis = Literal["above_ea_supplement", "total_pay", "base_ea", "unknown"]
Coverage = Literal["complete", "partial", "unknown"]
RowStatus = Literal["new", "repeat", "source_conflict", "possible_duplicate", "invalid"]


def _text(value: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError("Must not be blank.")
    return value


class _SourceContext(BaseModel):
    """Where the evidence comes from. The file name is never part of its identity."""

    model_config = ConfigDict(extra="forbid")

    source_name: str = Field(min_length=1, max_length=120, description="Provider or system")
    source_context: str = Field(
        min_length=1,
        max_length=300,
        description="Stable context within the provider, for example a ledger or export",
    )
    source_kind: Literal["synthetic", "supplied"]
    amount_basis: AmountBasis
    currency: str | None = Field(default=None, pattern=r"^[A-Za-z]{3}$")
    period_start: date | None = None
    period_end: date | None = None
    cutoff_at: datetime | None = None
    coverage_status: Coverage

    @field_validator("source_name", "source_context")
    @classmethod
    def _required(cls, value: str) -> str:
        return _text(value)

    @field_validator("currency")
    @classmethod
    def _upper(cls, value: str | None) -> str | None:
        return value.upper() if value else None

    @field_validator("cutoff_at")
    @classmethod
    def _aware(cls, value: datetime | None) -> datetime | None:
        if value is not None and (value.tzinfo is None or value.utcoffset() is None):
            raise ValueError("cutoff_at must include a timezone.")
        return value


class FileUploadIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    file_name: str = Field(min_length=1, max_length=255)
    file_format: Literal["csv", "xlsx"]
    content_base64: str = Field(min_length=1, max_length=1_500_000)

    def content(self) -> bytes:
        try:
            return base64.b64decode(self.content_base64, validate=True)
        except (binascii.Error, ValueError):
            raise ValueError("content_base64 is not valid base64.") from None


class FilePreviewIn(_SourceContext, FileUploadIn):
    pass


class FileInspectionOut(BaseModel):
    file_name: str
    row_count: int
    detected: dict[str, str]
    needs_review: dict[str, str]
    previous_source: dict[str, str] | None = None


class ReviewedCandidateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidate_id: str = Field(min_length=1, max_length=200)
    values: dict[str, str | None]

    @field_validator("values")
    @classmethod
    def _template_fields(cls, values: dict[str, str | None]) -> dict[str, str | None]:
        unknown = set(values) - set(FIELDS)
        if unknown:
            raise ValueError(f"Unsupported fields: {', '.join(sorted(unknown))}.")
        return values


class EmailPreviewIn(_SourceContext):
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    extraction_version: str = Field(min_length=1, max_length=80)
    rows: list[ReviewedCandidateIn] = Field(min_length=1, max_length=100)
    review_note: str = Field(min_length=1, max_length=1800)

    @field_validator("review_note")
    @classmethod
    def _note(cls, value: str) -> str:
        return _text(value)


class CaseMatchOut(BaseModel):
    case_id: int
    payment_id: str
    evidence: list[str]
    conflicts: list[str]


class PaymentRowOut(BaseModel):
    row_id: UUID
    row_number: int
    location: str
    status: RowStatus
    selectable: bool
    selected_by_default: bool
    requires_decision: bool  # possible duplicates need an explicit keep_separate
    original: dict[str, str | None]
    values: dict[str, str | None]
    normalizations: list[dict[str, str]]
    errors: dict[str, str]
    issues: list[str]
    provenance: dict
    external_row_id: str | None
    reliable_identity: bool
    match_payment_id: UUID | None
    similar_payment_ids: list[UUID]
    similar_row_numbers: list[int]
    case_matches: list[CaseMatchOut]
    decision: str | None
    actual_payment_id: UUID | None


class PaymentPreviewOut(BaseModel):
    id: UUID
    status: Literal["previewed", "confirmed", "expired"]
    source_name: str
    source_context: str
    source_kind: str
    amount_basis: AmountBasis
    currency: str | None
    period_start: date | None
    period_end: date | None
    cutoff_at: datetime | None
    coverage_status: Coverage
    file_name: str
    file_format: str
    source_sha256: str
    email_message_id: UUID | None
    review_note: str | None
    row_count: int
    counts: dict[str, int]
    rows: list[PaymentRowOut]
    created_by_user_id: UUID
    created_at: datetime
    expires_at: datetime
    confirmed_by_user_id: UUID | None
    confirmed_at: datetime | None
    import_id: UUID | None

    @field_serializer("cutoff_at", "created_at", "expires_at", "confirmed_at")
    def _time(self, value: datetime | None) -> str | None:
        return None if value is None else iso_utc(value)


class PaymentConfirmIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    selected_row_ids: list[UUID] = Field(max_length=500)
    # Explicit human adjudication for each selected possible duplicate.
    keep_separate_row_ids: list[UUID] = Field(default_factory=list, max_length=500)
