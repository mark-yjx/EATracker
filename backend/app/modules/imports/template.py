"""The Case import template and the shared row validation (EA-40).

CSV and XLSX readers (csv_reader.py, xlsx_reader.py) turn a file into a header
and raw records. Everything after that is shared: the same column names, the
same value rules and the same canonical snapshot, so the same data uploaded as
CSV or as XLSX gives the same Payment Reference and the same content hash.

Flow: file reader -> RawRecord (typed raw cells) -> validate() (shared rules)
-> ParsedRow, whose `canonical` is the versioned business payload. Only that
payload is hashed. Where each cell came from, what it held, what changed and
why stay in the other ParsedRow fields and are never part of the hash.

The template is the team's own design (19 Oct 2026, see !47): business-friendly
English headers in any order, one Payment Reference per payment obligation,
unique within the Operations team.
"""

import hashlib
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import rfc8785
from pydantic import ValidationError

from app.core.errors import _safe_message
from app.modules.cases.schemas import CaseCreate

# ---------------- limits (team defaults) ----------------

MAX_FILE_BYTES = 1024 * 1024  # 1 MiB upload
MAX_RECORDS = 100  # non-empty data records, excluding the header
MAX_REFERENCE_LENGTH = 100

# ---------------- columns ----------------

PAYMENT_REFERENCE = "payment_reference"
CASE_FIELDS = (
    "subject",
    "description",
    "business_reference",
    "approved_hours",
    "agreed_rate",
    "work_start_date",
    "work_end_date",
    "expected_pay_cycle",
    "ps_code",
    "chartfield",
)
FIELDS = (PAYMENT_REFERENCE, *CASE_FIELDS)

# Header shown in the template -> Case field. Headers match after trimming, ignoring case.
HEADERS = {
    "Payment Reference": PAYMENT_REFERENCE,
    "Title": "subject",
    "Description": "description",
    "SOW Reference": "business_reference",
    "Approved Hours": "approved_hours",
    "Agreed Rate": "agreed_rate",
    "Work Start Date": "work_start_date",
    "Work End Date": "work_end_date",
    "Expected Pay Cycle": "expected_pay_cycle",
    "PS Code": "ps_code",
    "Chartfield": "chartfield",
}
HEADER_OF = {value: key for key, value in HEADERS.items()}
REQUIRED = (PAYMENT_REFERENCE, "subject", "description")
IDENTIFIERS = (PAYMENT_REFERENCE, "business_reference", "ps_code", "chartfield")
DECIMALS = ("approved_hours", "agreed_rate")
DATES = ("work_start_date", "work_end_date")
TEXT = tuple(f for f in FIELDS if f not in DECIMALS + DATES)

CENT = Decimal("0.01")
_DECIMAL_TEXT = re.compile(r"[0-9]+(\.[0-9]+)?")
_AU_DATE_TEXT = re.compile(r"[0-9]{2}/[0-9]{2}/[0-9]{4}")
_ISO_DATE_TEXT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
# Dates before 1900 are not plausible for a payment. (Excel serial 60, the
# 29 February 1900 that never existed, is rejected by the XLSX reader, which
# still sees the raw serial.)
_EARLIEST_DATE = date(1900, 1, 1)
# Larger than any Case decimal field can hold (rate: 10 integer digits). Checked
# before any decimal arithmetic, so a 27-digit value is a row error, not a crash.
_MAX_DECIMAL = Decimal(10) ** 10

# ---------------- canonical payload ----------------

# Bump when a field or a normalisation rule changes, and teach upgrade_snapshot()
# to bring older snapshots to the new version (see docs/case-import-api.md, section 10).
# Version 2 (Phase 3 R05): the Payment Reference keeps its letter case and
# punctuation; only surrounding spaces are removed. Version 1 upper-cased it.
CANONICAL_VERSION = 2
LEGACY_UPPERCASE_VERSION = 1


def canonical_payload(values: dict[str, Any]) -> dict[str, Any]:
    """The versioned business payload of one valid row.

    Every Case field is present (None when blank or missing), values are already
    canonical strings, and nothing about the file (name, format, sheet, row,
    uploader, selection) is included.
    """
    return {
        "canonical_version": CANONICAL_VERSION,
        PAYMENT_REFERENCE: values.get(PAYMENT_REFERENCE),
        "case": {name: values.get(name) for name in CASE_FIELDS},
    }


def canonical_json(payload: dict[str, Any]) -> bytes:
    """Serialise a payload with RFC 8785 (JSON Canonicalization Scheme), as UTF-8.

    Uses the `rfc8785` package (Apache-2.0) rather than our own serialiser:
    keys are sorted, there is no whitespace, and NaN or Infinity raise an error.
    """
    return rfc8785.dumps(payload)


def payload_hash(payload: dict[str, Any]) -> str:
    """SHA-256 (hex) of the canonical JSON of a payload."""
    return hashlib.sha256(canonical_json(payload)).hexdigest()


def content_hash(values: dict[str, Any]) -> str:
    """Hash of the canonical business content of flat canonical values."""
    return payload_hash(canonical_payload(values))


class UnknownCanonicalVersion(Exception):
    """A stored snapshot is newer than this code, or not a canonical payload."""


def upgrade_snapshot(snapshot: dict[str, Any]) -> dict[str, Any]:
    """Bring a stored snapshot to CANONICAL_VERSION, so a genuine repeat still matches.

    Version 1 is the only version so far. When version 2 is added, convert a
    version 1 payload here (for example, add a new field as None) instead of
    reporting every earlier import as a conflict.
    """
    version = snapshot.get("canonical_version")
    if version == CANONICAL_VERSION:
        return snapshot
    if version == LEGACY_UPPERCASE_VERSION:
        # Same fields; the stored reference was already upper-cased and cannot be
        # restored, so it is kept exactly as stored.
        return {**snapshot, "canonical_version": CANONICAL_VERSION}
    raise UnknownCanonicalVersion(f"Unsupported canonical_version {version!r}.")


# ---------------- raw input ----------------

TEXT_CELL, NUMBER, DATE, BOOLEAN, FORMULA, ERROR = (
    "text",
    "number",
    "date",
    "boolean",
    "formula",
    "error",
)


@dataclass
class RawCell:
    """One value as read from the file, before any interpretation.

    CSV cells are always text. XLSX cells keep their real type, so a number is
    never mistaken for text and a formula is never evaluated.
    """

    value: Any
    kind: str = TEXT_CELL
    ref: str | None = None  # XLSX cell such as "Cases!C7"


@dataclass
class RawRecord:
    number: int  # CSV logical record number or XLSX row number; the header is 1
    location: str  # shown to users, e.g. "Row 7 (line 9)" or "Cases row 7"
    cells: dict[str, RawCell]  # by Case field; a missing column has no entry
    errors: dict[str, str] = field(default_factory=dict)  # problems found by the reader


class FileProblem(Exception):
    """The whole file is unusable. `fields` maps a location to an actionable message."""

    def __init__(self, message: str, fields: dict[str, str]):
        super().__init__(message)
        self.message = message
        self.fields = fields


class TooManyRecords(Exception):
    """More than MAX_RECORDS non-empty data records."""


NUL_MESSAGE = "Remove the NUL (zero) characters from the file and upload it again."


def check_no_nul(text: str) -> None:
    if "\x00" in text:
        raise FileProblem("The file contains NUL characters.", {"file": NUL_MESSAGE})


# ---------------- header ----------------


def map_header(
    names: list[str],
    headers: dict[str, str] | None = None,
    required: Iterable[str] | None = None,
) -> list[str | None]:
    """Map header cells to template fields, or raise FileProblem naming each bad column.

    A blank header cell maps to None; the reader must reject data under it. The
    defaults are the Case template; other templates pass their own headers.
    """
    headers = HEADERS if headers is None else headers
    required = REQUIRED if required is None else required
    header_of = {name: header for header, name in headers.items()}
    lookup = {header.casefold(): name for header, name in headers.items()}
    problems: dict[str, str] = {}
    mapped: list[str | None] = []
    seen: set[str] = set()
    for raw in names:
        check_no_nul(raw)
        label = raw.strip()
        if not label:
            mapped.append(None)
            continue
        name = lookup.get(label.casefold())
        key = f"columns.{name or label[:60]}"
        if name is None:
            problems[key] = "This column is not part of the template. Remove it or fix its name."
        elif name in seen:
            problems[key] = "This column appears more than once."
        else:
            seen.add(name)
        mapped.append(name)
    for name in required:
        if name not in seen:
            problems[f"columns.{name}"] = f'Add the required column "{header_of[name]}".'
    if problems:
        raise FileProblem("The columns do not match the import template.", problems)
    return mapped


# ---------------- one record ----------------


@dataclass
class ParsedRow:
    number: int
    location: str
    original: dict[str, str | None]  # what the file held, by field, as text
    original_kinds: dict[str, str]  # field -> cell type as read (text, number, date, ...)
    cell_refs: dict[str, str]  # XLSX only: field -> "Cases!C7"
    values: dict[str, Any]  # for display: canonical values when valid; trimmed text otherwise
    normalizations: list[dict[str, str]]  # {"field", "reason"} for every automatic change
    errors: dict[str, str]
    payment_reference: str | None  # canonical, when it could be read
    canonical: dict[str, Any] | None  # versioned business payload; only for valid rows
    content_sha256: str | None  # payload_hash(canonical); only for valid rows


def canonical_reference(text: str) -> str:
    """Trim the outside only; keep letter case, leading zeros, inner spaces and punctuation.

    External Payment References are the source system's identifiers (Phase 3 R05).
    References that differ only by letter case are not merged silently: the import
    reports them for review (see imports.service and the case-insensitive index).
    """
    return text.strip()


def reference_key(text: str) -> str:
    """Comparison key used only to detect letter-case variants for review."""
    return text.lower()


def _original_text(cell: RawCell) -> str | None:
    value = cell.value
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.isoformat(sep=" ")
    if isinstance(value, bool):
        return "TRUE" if value else "FALSE"
    return str(value)


def _trimmed(text: str | None) -> str | None:
    return (text.strip() or None) if text is not None else None


class _Reject(Exception):
    def __init__(self, message: str):
        self.message = message


def _text(name: str, cell: RawCell, note: Callable[[str], None]) -> str | None:
    if cell.kind != TEXT_CELL:
        if name in IDENTIFIERS:
            raise _Reject(
                "Enter this identifier as text (format the column as Text), "
                "so leading zeros are not lost."
            )
        raise _Reject("Enter this value as text.")
    raw = cell.value or ""
    value = raw.strip()
    if value != raw and value:
        note("Removed spaces at the start or end.")
    return value or None


def _decimal(cell: RawCell, note: Callable[[str], None]) -> Decimal | None:
    if cell.kind == NUMBER:
        if isinstance(cell.value, bool):
            raise _Reject("Enter a number.")
        number = Decimal(repr(cell.value)) if isinstance(cell.value, float) else Decimal(cell.value)
        if not number.is_finite():
            raise _Reject("Enter a number.")
    elif cell.kind == TEXT_CELL:
        text = (cell.value or "").strip()
        if not text:
            return None
        if not _DECIMAL_TEXT.fullmatch(text):
            if text.startswith("-"):
                raise _Reject("Enter a value of 0 or more.")
            raise _Reject("Enter a number such as 12 or 12.50.")
        try:
            number = Decimal(text)
        except InvalidOperation:  # pragma: no cover - the pattern already guarantees a number
            raise _Reject("Enter a number such as 12 or 12.50.") from None
    else:
        raise _Reject("Enter a number.")
    if number < 0:
        raise _Reject("Enter a value of 0 or more.")
    if number >= _MAX_DECIMAL:
        raise _Reject("Enter a smaller number.")
    # Reject over-precision before any rounding: 12.345 must not become 12.35.
    try:
        exact = number == number.quantize(CENT)
    except InvalidOperation:
        exact = False
    if not exact:
        raise _Reject("Enter at most 2 decimal places.")
    canonical = number.quantize(CENT)
    if _original_text(cell) != str(canonical):
        note("Written with two decimal places.")
    return canonical


def _date(cell: RawCell, note: Callable[[str], None]) -> date | None:
    if cell.kind == DATE:
        value = cell.value
        if not isinstance(value, datetime | date):
            raise _Reject("Enter a valid date.")
        if isinstance(value, datetime):
            if value.time() != datetime.min.time():
                raise _Reject("Enter a date without a time.")
            value = value.date()
        note("Read from an Excel date cell.")
    elif cell.kind == TEXT_CELL:
        text = (cell.value or "").strip()
        if not text:
            return None
        australian = _AU_DATE_TEXT.fullmatch(text)
        # Older templates and email intake use ISO. Both spellings keep the same
        # canonical date and hash, so a repeat upload cannot create a duplicate.
        if not australian and not _ISO_DATE_TEXT.fullmatch(text):
            raise _Reject("Enter a date as DD/MM/YYYY (day/month/year).")
        try:
            if australian:
                day, month, year = (int(part) for part in text.split("/"))
                value = date(year, month, day)
            else:
                value = date.fromisoformat(text)
        except ValueError:
            raise _Reject("Enter a real calendar date as DD/MM/YYYY (day/month/year).") from None
        if text != cell.value:
            note("Removed spaces at the start or end.")
    elif cell.kind == NUMBER:
        raise _Reject("Enter a date as DD/MM/YYYY or use an Excel date cell, not a number.")
    else:
        raise _Reject("Enter a date as DD/MM/YYYY (day/month/year).")
    if value < _EARLIEST_DATE:
        raise _Reject("Enter a date from 1900 onwards.")
    return value


def validate(record: RawRecord) -> ParsedRow:
    """Turn one raw record into canonical values and row errors."""
    errors = dict(record.errors)
    normalizations: list[dict[str, str]] = []
    original: dict[str, str | None] = {}
    original_kinds: dict[str, str] = {}
    cell_refs: dict[str, str] = {}
    typed: dict[str, Any] = {}

    for name in FIELDS:
        cell = record.cells.get(name)
        if cell is None:
            original[name] = None
            typed[name] = None
            continue
        if cell.ref:
            cell_refs[name] = cell.ref
        original[name] = _original_text(cell)
        if cell.value is not None:
            original_kinds[name] = cell.kind

        def note(reason: str, name: str = name) -> None:
            normalizations.append({"field": name, "reason": reason})

        try:
            if cell.kind == FORMULA:
                raise _Reject(
                    "This cell contains a formula. Paste the values only and upload again."
                )
            if cell.kind == ERROR:
                raise _Reject("This cell contains an Excel error. Fix it and upload again.")
            if cell.value is None:
                typed[name] = None
            elif name in DECIMALS:
                typed[name] = _decimal(cell, note)
            elif name in DATES:
                typed[name] = _date(cell, note)
            else:
                typed[name] = _text(name, cell, note)
        except _Reject as rejected:
            errors.setdefault(name, rejected.message)
            typed[name] = None

    reference = typed.get(PAYMENT_REFERENCE)
    canonical_ref = None
    if isinstance(reference, str):
        canonical_ref = canonical_reference(reference)
        if len(canonical_ref) > MAX_REFERENCE_LENGTH:
            errors.setdefault(
                PAYMENT_REFERENCE, f"Enter at most {MAX_REFERENCE_LENGTH} character(s)."
            )
            canonical_ref = None
    elif PAYMENT_REFERENCE not in errors:
        errors[PAYMENT_REFERENCE] = "Enter the Payment Reference."

    case_input = {
        name: typed[name] for name in CASE_FIELDS if name not in errors and typed[name] is not None
    }
    for name in ("subject", "description"):
        if name not in errors and typed[name] is None:
            errors[name] = f"Enter the {HEADER_OF[name]}."
            case_input.pop(name, None)
    # Reuse the manual-creation rules (lengths, decimal capacity). A missing Title or
    # Description is already reported above, so a stand-in keeps the other checks running.
    case_input.setdefault("subject", "-")
    case_input.setdefault("description", "-")
    try:
        case = CaseCreate.model_validate(case_input)
    except ValidationError as error:
        for item in error.errors():
            name = str(item["loc"][0]) if item["loc"] else "row"
            errors.setdefault(name, _safe_message(dict(item)))
        case = None
    if case and case.work_start_date and case.work_end_date:
        if case.work_end_date < case.work_start_date:
            errors.setdefault("work_end_date", "The end date cannot be before the start date.")

    if errors:
        # Show what the user typed (trimmed) so they can find and fix it.
        values = {name: _trimmed(original[name]) for name in FIELDS}
        return ParsedRow(
            record.number,
            record.location,
            original,
            original_kinds,
            cell_refs,
            values,
            normalizations,
            errors,
            canonical_ref,
            None,
            None,
        )

    values = {PAYMENT_REFERENCE: canonical_ref}
    for name in CASE_FIELDS:
        value = typed[name]
        if isinstance(value, Decimal):
            value = str(value)
        elif isinstance(value, date):
            value = value.isoformat()
        values[name] = value
    payload = canonical_payload(values)
    return ParsedRow(
        record.number,
        record.location,
        original,
        original_kinds,
        cell_refs,
        values,
        normalizations,
        {},
        canonical_ref,
        payload,
        payload_hash(payload),
    )
