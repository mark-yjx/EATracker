"""Response models for Case import. Timestamps are UTC ISO 8601."""

from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_serializer

from app.modules.cases.schemas import iso_utc


class GroupChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    group_id: UUID
    row_id: UUID | None  # explicit null excludes the whole group


class ImportConfirm(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preview_version: int = Field(strict=True, ge=1)
    excluded_row_ids: list[UUID] = Field(max_length=100)
    group_choices: list[GroupChoice] = Field(max_length=100)


class CreatedCase(BaseModel):
    row_id: UUID
    row_number: int
    case_id: int
    payment_id: str


class RowOutcome(BaseModel):
    row_id: UUID
    row_number: int
    location: str
    payment_reference: str | None
    outcome: Literal["created", "skipped", "rejected"]
    reason: Literal["CREATED", "DUPLICATE", "CONFLICT", "INVALID", "USER_EXCLUDED", "NOT_SELECTED"]
    case_id: int | None  # created Case, or the matching Case for a duplicate/conflict
    payment_id: str | None


class ImportResult(BaseModel):
    created: int
    skipped: int
    rejected: int
    updated: Literal[0] = 0
    cases: list[CreatedCase]
    rows: list[RowOutcome]


class RowMatch(BaseModel):
    """What made a row a duplicate or conflict: an earlier row, or an imported Case."""

    row_id: UUID | None
    row_number: int | None
    case_id: int | None
    payment_id: str | None


class Normalization(BaseModel):
    field: str
    reason: str


class ImportRowOut(BaseModel):
    row_id: UUID  # stable: confirmation refers to rows only by this ID
    row_number: int  # CSV record or Excel row; the header is 1
    location: str  # for people: "Row 4 (line 5)" or "Cases row 4"
    cell_refs: dict[str, str]  # XLSX only: field -> cell such as "Cases!C4"
    payment_reference: str | None  # canonical: trimmed; letter case kept (Phase 3 R05)
    status: str  # ready, choice_required, duplicate, conflict or invalid
    selectable: bool
    selected_by_default: bool
    conflict_group_id: UUID | None
    original: dict[str, str | None]  # what the file held
    original_kinds: dict[str, str]  # field -> cell type as read: text, number, date, ...
    values: dict[str, Any]  # what confirmation would create
    normalizations: list[Normalization]
    errors: dict[str, str]
    matches: RowMatch | None
    # An existing Case with the same SOW Reference and Title. The row can still be
    # created, but is not ticked by default so a person checks it first.
    possible_duplicate: RowMatch | None = None
    # Why the row matched an existing Case by identifier (Phase 3 R05), for example a
    # reference that differs only by letter case from an earlier import.
    identity_note: str | None = None
    case_id: int | None  # set once confirmation created a Case for this row


class ConflictGroup(BaseModel):
    """Valid rows with the same Payment Reference but different content.

    The user must choose exactly one row, or exclude the whole group.
    """

    group_id: UUID
    payment_reference: str
    row_ids: list[UUID]
    row_numbers: list[int]


class ImportCounts(BaseModel):
    ready: int
    choice_required: int
    duplicate: int
    conflict: int
    invalid: int


class ImportBatchOut(BaseModel):
    id: UUID
    status: str  # previewed, expired or confirmed
    file_name: str
    file_format: str  # csv, xlsx or email (rows read by the email intake)
    file_sha256: str
    preview_version: int
    canonical_version: int  # canonical rules this preview was made with
    row_count: int
    counts: ImportCounts
    conflict_groups: list[ConflictGroup]
    rows: list[ImportRowOut]
    created_by_user_id: UUID
    created_at: datetime
    expires_at: datetime
    confirmed_by_user_id: UUID | None
    confirmed_at: datetime | None
    result: ImportResult | None

    @field_serializer("created_at", "expires_at", "confirmed_at")
    def _dt(self, v):
        return iso_utc(v)
