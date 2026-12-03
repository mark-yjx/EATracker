from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.imports.schemas import ImportBatchOut


class PartOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    position: int
    filename: str
    media_type: str
    sha256: str
    size_bytes: int
    review_kind: str
    text: str
    issues: list[str]


class PreviewSourceOut(BaseModel):
    import_id: UUID
    part_id: UUID | None
    source_kind: str
    review_note: str | None
    status: str
    created_by_user_id: UUID
    created_at: datetime
    case_ids: list[int]


class MessageSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    received_by_user_id: UUID
    received_at: datetime
    recipient: str
    message_id: str
    sender: str
    subject: str
    sha256: str
    size_bytes: int
    issues: list[str]

    @field_validator("received_at")
    @classmethod
    def utc_time(cls, value: datetime) -> datetime:
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


class MessageOut(MessageSummary):
    status: Literal["review_required", "has_confirmed_imports"]
    parts: list[PartOut]
    previews: list[PreviewSourceOut]


class ReceiptOut(BaseModel):
    message_id: UUID
    duplicate: bool


class PreviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    part_id: UUID | None = None
    # Text/PDF/unsupported attachments require a human to map fields to the existing template.
    reviewed_csv: str | None = Field(default=None, min_length=1, max_length=1048576)
    review_note: str | None = Field(default=None, min_length=1, max_length=2000)

    @model_validator(mode="after")
    def selected_source(self) -> "PreviewIn":
        if self.reviewed_csv is None:
            if self.part_id is None or self.review_note is not None:
                raise ValueError("Choose a CSV/XLSX attachment or supply reviewed CSV and a note.")
        elif not self.review_note or not self.review_note.strip():
            raise ValueError("Explain the human-reviewed field mapping or corrections.")
        return self


class MockDeliveryIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    delivery_id: UUID


MaterialKind = Literal["expected_request", "actual_payment", "supporting_evidence", "unknown"]


class SourceLocation(BaseModel):
    part_id: UUID
    filename: str
    page: int | None = None
    row: int | None = None
    line: int | None = None
    cell: str | None = None
    snippet: str


class ExtractedField(BaseModel):
    """A suggestion, never a confirmed business value. Repeated labels stay separate."""

    raw: str
    suggested: str | None
    alternatives: list[str] = Field(default_factory=list)
    source: SourceLocation
    issues: list[str] = Field(default_factory=list)


class CandidateMatch(BaseModel):
    case_id: int
    payment_id: str
    subject: str
    evidence: list[str]
    conflicts: list[str]


class ExtractionCandidate(BaseModel):
    id: str
    part_id: UUID
    classification: MaterialKind
    classification_reason: str
    fields: dict[str, list[ExtractedField]]
    issues: list[str] = Field(default_factory=list)
    match_status: Literal["no_match", "candidates", "unique_candidate", "identity_conflict"] = (
        "no_match"
    )
    matches: list[CandidateMatch] = Field(default_factory=list)
    # Only existing Case-template fields. No amount is silently turned into a rate.
    proposed_case_values: dict[str, str | None] = Field(default_factory=dict)


class ExtractionOut(BaseModel):
    message_id: UUID
    source_sha256: str
    extraction_version: str
    status: Literal["review_required"] = "review_required"
    candidates: list[ExtractionCandidate]
    issues: list[str]


class ReviewedCandidateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidate_id: str = Field(min_length=1, max_length=100)
    # Explicitly choosing a request is required before the Case-import path is used.
    classification: Literal["expected_request"]
    values: dict[str, str | None]

    @field_validator("values")
    @classmethod
    def case_fields_only(cls, values: dict[str, str | None]) -> dict[str, str | None]:
        from app.modules.imports.template import FIELDS

        if set(values) - set(FIELDS):
            raise ValueError("Use the Case template fields; actual payments have a separate flow.")
        if any(value is not None and len(value) > 5000 for value in values.values()):
            raise ValueError("A reviewed field must be at most 5000 characters.")
        return values


class CandidatePreviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    extraction_version: str = Field(min_length=1, max_length=80)
    source_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    rows: list[ReviewedCandidateIn] = Field(min_length=1, max_length=100)
    review_note: str = Field(min_length=1, max_length=1800)

    @model_validator(mode="after")
    def reviewed_selection(self) -> "CandidatePreviewIn":
        if not self.review_note.strip():
            raise ValueError("Explain the classification and any field corrections.")
        if len({row.candidate_id for row in self.rows}) != len(self.rows):
            raise ValueError("Select each candidate only once.")
        return self


class CandidatePreviewOut(BaseModel):
    batch: ImportBatchOut
    extraction_version: str
    candidate_ids: list[str]
    issues: list[str]
