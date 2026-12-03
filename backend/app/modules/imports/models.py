"""SQLAlchemy mappings for Case import from CSV or XLSX (EA-40, EA-41).

A preview stores the uploaded file as a batch and one row per data record, with
the canonical values that confirmation will use. Preview never creates or
changes a Case.

`case_import_references` records which Case was created for each Payment
Reference. Preview reads it to find duplicates and conflicts; confirmation
(EA-41) writes it in the same transaction as the Case, and its unique
constraint stops two confirmations from creating the same payment obligation
twice. Payment References are stored in canonical form (template.canonical_reference):
trimmed, with letter case kept since Phase 3; earlier rows were upper-cased.

The canonical business payload (template.canonical_payload, serialised with
RFC 8785 for hashing) is stored apart from everything that only explains the
preview: original text and cell types, positions, normalizations and errors.
Each payload records its `canonical_version`.
"""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

PREVIEWED, CONFIRMED = "previewed", "confirmed"
# ready: valid and new, selected by default.
# choice_required: one of several valid rows with the same reference but different
#   content in this file; the user must choose one or exclude the whole group.
# duplicate: same content as an earlier row or as the original import; skipped.
# conflict: same reference as an earlier import but different content; rejected.
# invalid: field errors; cannot be selected.
READY, CHOICE_REQUIRED, DUPLICATE, CONFLICT, INVALID = (
    "ready",
    "choice_required",
    "duplicate",
    "conflict",
    "invalid",
)
ROW_STATUSES = (READY, CHOICE_REQUIRED, DUPLICATE, CONFLICT, INVALID)
SELECTABLE = (READY, CHOICE_REQUIRED)


class CaseImportBatch(Base):
    """One uploaded CSV file and its preview, owned by an Operations team."""

    __tablename__ = "case_import_batches"
    __table_args__ = (
        CheckConstraint("status IN ('previewed', 'confirmed')", name="ck_case_import_status"),
        CheckConstraint("preview_version >= 1", name="ck_case_import_preview_version"),
        CheckConstraint(
            "file_format IN ('csv', 'xlsx', 'email')", name="ck_case_import_file_format"
        ),
        CheckConstraint("canonical_version >= 1", name="ck_case_import_canonical_version"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"), index=True)
    file_name: Mapped[str] = mapped_column(String(255))
    file_format: Mapped[str] = mapped_column(String(8))  # csv, xlsx or email
    file_sha256: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))
    preview_version: Mapped[int] = mapped_column(Integer)
    # Canonical rules used for this preview; confirmation refuses a preview made
    # with another version and asks for a new upload.
    canonical_version: Mapped[int] = mapped_column(Integer)
    row_count: Mapped[int] = mapped_column(Integer)
    created_by_user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    confirmed_by_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id"))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class CaseImportRow(Base):
    """One data record of a batch, with its validation outcome.

    The row ID is stable for the life of the batch; confirmation refers to rows
    and conflict groups only by ID and never accepts row data from the client.
    """

    __tablename__ = "case_import_rows"
    __table_args__ = (
        UniqueConstraint("batch_id", "row_number", name="uq_case_import_rows_batch_row"),
        CheckConstraint(
            "status IN ('ready', 'choice_required', 'duplicate', 'conflict', 'invalid')",
            name="ck_case_import_row_status",
        ),
        # A valid row has a payload, its version and its hash; an invalid row has none.
        CheckConstraint(
            "(canonical IS NULL AND canonical_version IS NULL AND content_sha256 IS NULL)"
            " OR (canonical IS NOT NULL AND canonical_version IS NOT NULL"
            " AND content_sha256 IS NOT NULL)",
            name="ck_case_import_row_canonical",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    batch_id: Mapped[UUID] = mapped_column(ForeignKey("case_import_batches.id"), index=True)
    row_number: Mapped[int] = mapped_column(Integer)  # CSV record or Excel row; header is 1
    location: Mapped[str] = mapped_column(String(64))  # "Row 4 (line 5)" or "Cases row 4"
    cell_refs: Mapped[dict] = mapped_column(JSON)  # XLSX only: field -> "Cases!C4"
    payment_reference: Mapped[str | None] = mapped_column(String(100))  # canonical
    status: Mapped[str] = mapped_column(String(16))
    # Business payload of a valid row (template.canonical_payload); None for invalid rows.
    canonical: Mapped[dict | None] = mapped_column(JSON(none_as_null=True))
    canonical_version: Mapped[int | None] = mapped_column(Integer)
    content_sha256: Mapped[str | None] = mapped_column(String(64))  # SHA-256 of RFC 8785 JSON
    # Diagnostics, never hashed:
    original: Mapped[dict] = mapped_column(JSON)  # the file's values, as text
    original_kinds: Mapped[dict] = mapped_column(JSON)  # field -> text, number, date, ...
    # For display: flat canonical values for valid rows; the trimmed text for invalid rows.
    values: Mapped[dict] = mapped_column(JSON)
    normalizations: Mapped[list] = mapped_column(JSON)  # [{"field", "reason"}]
    errors: Mapped[dict] = mapped_column(JSON)
    conflict_group_id: Mapped[UUID | None] = mapped_column()
    match_row_id: Mapped[UUID | None] = mapped_column()  # earlier row in this batch
    match_case_id: Mapped[int | None] = mapped_column(ForeignKey("cases.id"))
    # Set by confirmation (EA-41) for each row that created a Case.
    case_id: Mapped[int | None] = mapped_column(ForeignKey("cases.id"))


class CaseImportReference(Base):
    """The Case created for one Payment Reference, unique within a team."""

    __tablename__ = "case_import_references"
    __table_args__ = (
        UniqueConstraint(
            "operations_team_id",
            "payment_reference",
            name="uq_case_import_references_team_reference",
        ),
        # Phase 3 R05: references keep their letter case, but two obligations whose
        # references differ only by case are never created (migration 0027).
        Index(
            "uq_case_import_references_team_reference_ci",
            "operations_team_id",
            func.lower(text("payment_reference")),
            unique=True,
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    operations_team_id: Mapped[UUID] = mapped_column(ForeignKey("operations_teams.id"))
    payment_reference: Mapped[str] = mapped_column(String(100))  # canonical
    # The original successful import, never changed afterwards. Later uploads are
    # compared with this snapshot, not with the Case, so manual edits to the Case
    # are neither overwritten nor reported as new data.
    # Canonical payload of the successful import and its hash.
    canonical_version: Mapped[int] = mapped_column(Integer)
    content_sha256: Mapped[str] = mapped_column(String(64))
    snapshot: Mapped[dict] = mapped_column(JSON)
    case_id: Mapped[int] = mapped_column(ForeignKey("cases.id"), unique=True)
    import_row_id: Mapped[UUID | None] = mapped_column(ForeignKey("case_import_rows.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
