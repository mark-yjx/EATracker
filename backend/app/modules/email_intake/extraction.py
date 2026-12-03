"""Bounded, deterministic suggestions from retained evidence; no business writes or OCR.

Labels establish field meaning. A number, name or the word "payment" never establishes
that money was paid. Every interpretation is reviewable, including repeated labels.
"""

import csv
import io
import re
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation

from pydantic import TypeAdapter, ValidationError

from app.modules.cases.schemas import Hours, Rate
from app.modules.email_intake.models import EmailIntakePart
from app.modules.email_intake.schemas import (
    ExtractedField,
    ExtractionCandidate,
    MaterialKind,
    SourceLocation,
)
from app.modules.imports import csv_reader, xlsx_reader
from app.modules.imports.template import (
    BOOLEAN,
    ERROR,
    FIELDS,
    FORMULA,
    HEADERS,
    MAX_FILE_BYTES,
    MAX_RECORDS,
    FileProblem,
    RawCell,
)

VERSION = "labelled-evidence-v1"
MAX_VALUES = 20
MAX_COLUMNS = 50
ALIASES = {label.casefold(): field for label, field in HEADERS.items()}
ALIASES.update({field.replace("_", " "): field for field in FIELDS})
ALIASES.update(
    {
        "record type": "record_type",
        "material type": "record_type",
        "classification": "record_type",
        "payment request reference": "payment_reference",
        "external payment reference": "payment_reference",
        "payment id": "internal_payment_id",
        "internal payment id": "internal_payment_id",
        "payroll ticket": "payroll_ticket",
        "payroll ticket number": "payroll_ticket",
        "ticket number": "payroll_ticket",
        "transaction id": "source_transaction_id",
        "source transaction id": "source_transaction_id",
        "source row id": "source_row_id",
        "recipient": "recipient_name",
        "recipient name": "recipient_name",
        "employee name": "recipient_name",
        "name": "recipient_name",
        "employee zid": "recipient_zid",
        "zid": "recipient_zid",
        "program": "program",
        "programme": "program",
        "project": "program",
        "sow": "business_reference",
        "ps code": "ps_code",
        "subject": "subject",
        "hours": "approved_hours",
        "rate": "agreed_rate",
        "actual amount": "actual_amount",
        "amount paid": "actual_amount",
        "paid amount": "actual_amount",
        "expected amount": "expected_amount",
        "requested amount": "expected_amount",
        "amount": "unclassified_amount",
        "currency": "currency",
        "amount basis": "amount_basis",
        "payment date": "payment_date",
        "paid date": "payment_date",
        "expected payment date": "expected_payment_date",
        "period start": "period_start",
        "period end": "period_end",
        "reference": "unclassified_reference",
        "owner": "processing_owner",
        "case owner": "processing_owner",
        "coverage": "coverage",
    }
)
MONEY = {"actual_amount", "expected_amount", "unclassified_amount"}
CASE_NUMBERS = {"approved_hours": TypeAdapter(Hours), "agreed_rate": TypeAdapter(Rate)}
DATES = {
    "work_start_date",
    "work_end_date",
    "period_start",
    "period_end",
    "payment_date",
    "expected_payment_date",
}
IDENTITY_KEYS = {"payment_reference", "internal_payment_id", "source_transaction_id"}
MONTHS = {
    name.casefold(): i
    for i, names in enumerate(
        [
            ("Jan", "January"),
            ("Feb", "February"),
            ("Mar", "March"),
            ("Apr", "April"),
            ("May", "May"),
            ("Jun", "June"),
            ("Jul", "July"),
            ("Aug", "August"),
            ("Sep", "September"),
            ("Oct", "October"),
            ("Nov", "November"),
            ("Dec", "December"),
        ],
        start=1,
    )
    for name in names
}


def field_name(label: str) -> str | None:
    return ALIASES.get(re.sub(r"[_\s]+", " ", label.strip()).casefold())


def _date_value(value: str) -> tuple[str | None, list[str], list[str]]:
    try:
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            return date.fromisoformat(value).isoformat(), [], []
        numeric = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", value)
        if numeric:
            day, month, year = map(int, numeric.groups())
            options = []
            for d, m in ((day, month), (month, day)):
                try:
                    option = date(year, m, d).isoformat()
                    if option not in options:
                        options.append(option)
                except ValueError:
                    pass
            if len(options) > 1:
                return None, options, ["Ambiguous date: confirm DD/MM/YYYY or MM/DD/YYYY."]
            if options and month <= 12:
                return options[0], [], ["Interpreted as DD/MM/YYYY; check the source."]
            if options:
                return None, options, ["Possible MM/DD/YYYY date; confirm the calendar date."]
        named = re.fullmatch(r"(\d{1,2})[ -]([A-Za-z]+)[ ,/-]+(\d{4})", value)
        if named and named[2].casefold() in MONTHS:
            return (
                date(int(named[3]), MONTHS[named[2].casefold()], int(named[1])).isoformat(),
                [],
                [],
            )
    except ValueError:
        pass
    return None, [], ["Date is not an unambiguous calendar date; enter a checked YYYY-MM-DD."]


def extracted_value(field: str, cell: RawCell, source: SourceLocation) -> ExtractedField:
    value = cell.value
    raw = value.isoformat() if isinstance(value, date | time) else str(value or "")
    if value == 0 and not isinstance(value, bool):
        raw = "0"
    issues: list[str] = []
    suggested: str | None = raw.strip() or None
    alternatives: list[str] = []
    if len(raw) > 5000:
        raw, suggested = raw[:5000], None
        issues.append("Value exceeds the preview limit; review the retained original.")
    if cell.kind in {FORMULA, ERROR, BOOLEAN}:
        suggested = None
        issues.append("Formula, error or boolean cell: enter a verified literal value.")
    elif suggested and (field in MONEY or field in CASE_NUMBERS):
        number = suggested
        # Only explicitly written currency is removed; '$' does not imply AUD.
        number = re.sub(r"^(?:AUD|USD|NZD|GBP|EUR)\s*", "", number, flags=re.I)
        number = number.removeprefix("$").strip()
        if number.startswith("(") and number.endswith(")"):
            number = "-" + number[1:-1]
        if not re.fullmatch(r"[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?", number):
            suggested = None
            issues.append("Unclear decimal amount; no value has been rounded or guessed.")
        else:
            try:
                amount = Decimal(number.replace(",", ""))
                exponent = amount.as_tuple().exponent
                if field in MONEY and (
                    not isinstance(exponent, int)
                    or exponent < -2
                    or abs(amount) >= Decimal("10000000000")
                ):
                    suggested = None
                    issues.append(
                        "Unsupported precision or size; confirm an exact value (AUD cents)."
                    )
                else:
                    suggested = format(amount, "f")
                    if field in CASE_NUMBERS:
                        try:
                            CASE_NUMBERS[field].validate_python(amount)
                        except ValidationError:
                            issues.append(
                                "Exact value retained; current Case field precision or range "
                                "requires review in the import preview."
                            )
                    if amount < 0:
                        issues.append(
                            "Negative value: refund/reversal needs separate manual review."
                        )
            except InvalidOperation:
                suggested = None
                issues.append("Invalid decimal value.")
    elif suggested and field in DATES:
        if isinstance(value, datetime):
            if value.time() != time.min:
                suggested = None
                issues.append("A timestamp was supplied for a date; confirm the calendar date.")
            else:
                suggested = value.date().isoformat()
        elif isinstance(value, date):
            suggested = value.isoformat()
        else:
            suggested, alternatives, date_issues = _date_value(suggested)
            issues.extend(date_issues)
    elif field == "unclassified_reference":
        issues.append("Reference meaning is unknown; it is not a Payment ID or obligation key.")
    if field == "unclassified_amount":
        issues.append("Amount meaning is unknown; this is not evidence of actual payment.")
    if field == "currency" and suggested and not re.fullmatch(r"[A-Za-z]{3}", suggested):
        suggested = None
        issues.append("Confirm the three-letter currency; a dollar symbol is ambiguous.")
    return ExtractedField(
        raw=raw, suggested=suggested, alternatives=alternatives, source=source, issues=issues
    )


def unique_value(candidate: ExtractionCandidate, name: str) -> str | None:
    fields = candidate.fields.get(name, [])
    values = {field.suggested for field in fields}
    return next(iter(values)) if len(values) == 1 and None not in values else None


def _finish(candidate: ExtractionCandidate) -> ExtractionCandidate:
    for name, values in candidate.fields.items():
        if len({value.suggested for value in values}) > 1:
            candidate.issues.append(
                f"Conflicting {name} values; choose against the original evidence."
            )
    declared = unique_value(candidate, "record_type")
    classifications: dict[str, MaterialKind] = {
        "expected_request": "expected_request",
        "payment request": "expected_request",
        "expected payment": "expected_request",
        "request": "expected_request",
        "actual_payment": "actual_payment",
        "actual payment": "actual_payment",
        "payment confirmation": "actual_payment",
        "remittance": "actual_payment",
        "supporting_evidence": "supporting_evidence",
        "correspondence": "supporting_evidence",
        "supporting evidence": "supporting_evidence",
    }
    if declared and declared.casefold() in classifications:
        candidate.classification = classifications[declared.casefold()]
        candidate.classification_reason = "Source explicitly labels its material type; verify it."
    elif "record_type" in candidate.fields:
        candidate.classification = "unknown"
        candidate.classification_reason = "Material classification is conflicting or unrecognized."
    elif "actual_amount" in candidate.fields and "expected_amount" in candidate.fields:
        candidate.classification = "unknown"
        candidate.classification_reason = "Both expected and actual amounts occur; review meaning."
    elif "actual_amount" in candidate.fields:
        candidate.classification = "actual_payment"
        candidate.classification_reason = (
            "Explicit actual-amount label; payment evidence is unverified."
        )
    elif (
        "expected_amount" in candidate.fields
        or {"approved_hours", "agreed_rate"} <= candidate.fields.keys()
        or {"payment_reference", "subject", "description"} <= candidate.fields.keys()
    ):
        candidate.classification = "expected_request"
        candidate.classification_reason = (
            "Labelled request fields suggest an obligation; confirm meaning."
        )
    else:
        candidate.classification = "supporting_evidence"
        candidate.classification_reason = (
            "No reliable request/payment classification; review manually."
        )
    candidate.proposed_case_values = {
        name: unique_value(candidate, name) for name in FIELDS if name in candidate.fields
    }
    if candidate.classification == "actual_payment":
        candidate.issues.append(
            "Use actual-payment review; receiving this source does not set Paid."
        )
    if any(name in candidate.fields for name in MONEY) and not unique_value(candidate, "currency"):
        candidate.issues.append("Currency is not explicit; do not infer it from a dollar symbol.")
    if not candidate.fields:
        candidate.issues.append(
            "No labelled fields extracted. Review the original and enter values."
        )
    return candidate


def _candidate(part: EmailIntakePart, position: int) -> ExtractionCandidate:
    return ExtractionCandidate(
        id=f"{part.id}:{position}",
        part_id=part.id,
        classification="unknown",
        classification_reason="Human classification required.",
        fields={},
        issues=list(part.issues),
    )


def _add(candidate: ExtractionCandidate, name: str, cell: RawCell, source: SourceLocation) -> None:
    values = candidate.fields.setdefault(name, [])
    if len(values) < MAX_VALUES:
        values.append(extracted_value(name, cell, source))
    elif "Repeated field limit reached; review the original." not in candidate.issues:
        candidate.issues.append("Repeated field limit reached; review the original.")


def _table_candidate(
    part: EmailIntakePart,
    index: int,
    headers: list[str],
    cells: list[RawCell],
    *,
    row: int,
    page: int | None = None,
    line: int | None = None,
) -> ExtractionCandidate:
    candidate = _candidate(part, index)
    if len(cells) != len(headers):
        candidate.issues.append("Row width differs from its header; verify every mapped value.")
    for label, cell in zip(headers, cells, strict=False):
        name = field_name(label)
        if name is None:
            if cell.value is not None and str(cell.value).strip():
                candidate.issues.append(f"Unmapped column: {label[:100]}; inspect the original.")
            continue
        _add(
            candidate,
            name,
            cell,
            SourceLocation(
                part_id=part.id,
                filename=part.filename,
                page=page,
                row=row,
                line=line,
                cell=cell.ref,
                snippet=f"{label}: {cell.value}"[:500],
            ),
        )
    return _finish(candidate)


def _csv(part: EmailIntakePart) -> list[ExtractionCandidate]:
    reader = csv.reader(io.StringIO(csv_reader.decode(part.content), newline=""), strict=True)
    headers = next(reader, [])
    if not headers or len(headers) > MAX_COLUMNS:
        raise ValueError("Missing header or more than 50 columns.")
    candidates = []
    for row, cells in enumerate(reader, start=2):
        if not any(value.strip() for value in cells):
            continue
        if len(candidates) == MAX_RECORDS:
            raise ValueError("More than 100 rows; split the source before extraction.")
        candidates.append(
            _table_candidate(
                part,
                row,
                headers,
                [RawCell(value) for value in cells],
                row=row,
                line=reader.line_num,
            )
        )
    return candidates


def _numeric_literals(data: bytes) -> dict[str, dict[str, str]]:
    """Keep XLSX decimal literals before openpyxl converts them to binary floats.

    Called only after the shared ZIP/XML preflight; every XML part is bounded.
    A missing literal fails closed instead of using a possibly rounded float.
    """
    from defusedxml import ElementTree
    from openpyxl.reader.excel import ExcelReader
    from openpyxl.xml.constants import SHEET_MAIN_NS

    reader = ExcelReader(io.BytesIO(data), keep_links=False)
    try:
        reader.read_manifest()
        reader.read_workbook()
        result: dict[str, dict[str, str]] = {}
        namespace = f"{{{SHEET_MAIN_NS}}}"
        for sheet, rel in reader.parser.find_sheets():
            if rel.target not in reader.valid_files:
                continue
            root = ElementTree.fromstring(reader.archive.read(rel.target), forbid_dtd=True)
            numbers = {}
            for cell in root.iter(namespace + "c"):
                if cell.get("t", "n") != "n" or cell.find(namespace + "f") is not None:
                    continue
                value = cell.find(namespace + "v")
                coordinate = cell.get("r")
                if coordinate and value is not None and value.text is not None:
                    numbers[coordinate] = value.text
            result[sheet.name] = numbers
        return result
    finally:
        reader.archive.close()


def _xlsx(part: EmailIntakePart) -> list[ExtractionCandidate]:
    # Reuse the import reader's ZIP/XML protections before openpyxl creates cell objects.
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    xlsx_reader._check_container(part.content)
    serial_60 = xlsx_reader._preflight(part.content)
    literals = _numeric_literals(part.content)
    workbook = load_workbook(io.BytesIO(part.content), data_only=False, keep_links=False)
    candidates = []
    try:
        for sheet in workbook.worksheets:
            populated = {
                key: cell for key, cell in sheet._cells.items() if not xlsx_reader._blank(cell)
            }
            if not populated:
                continue
            if sheet.sheet_state != "visible" or xlsx_reader._filtered(sheet) or sheet.merged_cells:
                raise ValueError(
                    "Hidden, filtered or merged worksheet needs a manual reviewed template."
                )
            width = max(column for _, column in populated)
            if width > MAX_COLUMNS or xlsx_reader._hidden_columns(sheet) & {
                c for _, c in populated
            }:
                raise ValueError("Hidden populated columns or more than 50 columns.")
            if any(sheet.row_dimensions[row].hidden for row, _ in populated):
                raise ValueError("Hidden populated rows need manual review.")
            headers = [
                str(populated[(1, c)].value) if (1, c) in populated else ""
                for c in range(1, width + 1)
            ]
            for row in sorted({r for r, _ in populated} - {1}):
                if len(candidates) == MAX_RECORDS:
                    raise ValueError("More than 100 rows; split the source before extraction.")
                cells = []
                for column in range(1, width + 1):
                    cell = populated.get((row, column))
                    value, kind = xlsx_reader._kind(cell) if cell is not None else (None, "text")
                    if kind == "number":
                        value = literals.get(sheet.title, {}).get(
                            f"{get_column_letter(column)}{row}"
                        )
                        if value is None:
                            value, kind = "Unverified Excel numeric literal", ERROR
                    if kind == "date" and (row, column) in serial_60.get(sheet.title, set()):
                        value, kind = "Invalid Excel date serial 60", ERROR
                    cells.append(
                        RawCell(value, kind, f"{sheet.title}!{get_column_letter(column)}{row}")
                    )
                candidates.append(
                    _table_candidate(part, len(candidates) + 1, headers, cells, row=row)
                )
    finally:
        workbook.close()
    return candidates


def _text(part: EmailIntakePart) -> list[ExtractionCandidate]:
    candidates: list[ExtractionCandidate] = []
    pages = part.text.split("\f") if part.review_kind == "pdf_text" else [part.text]
    if pages and pages[-1] == "":
        pages.pop()
    for page_index, text in enumerate(pages, start=1):
        page = page_index if part.review_kind == "pdf_text" and "\f" in part.text else None
        current = _candidate(part, len(candidates) + 1)
        headers: list[str] | None = None
        delimiter: str | None = None
        for line, raw in enumerate(text.splitlines(), start=1):
            # Explicitly delimited tables only: no guessing columns from prose spaces.
            found_delimiter = "|" if "|" in raw else "\t" if "\t" in raw else None
            if found_delimiter:
                cells = [v.strip() for v in raw.strip().strip("|").split(found_delimiter)]
                if sum(field_name(value) is not None for value in cells) >= 2:
                    if current.fields:
                        candidates.append(_finish(current))
                        current = _candidate(part, len(candidates) + 1)
                    headers, delimiter = cells, found_delimiter
                    continue
                if headers and found_delimiter == delimiter:
                    if all(re.fullmatch(r"[: -]+", cell or " ") for cell in cells):
                        continue
                    candidates.append(
                        _table_candidate(
                            part,
                            len(candidates) + 1,
                            headers,
                            [RawCell(v) for v in cells],
                            row=line,
                            page=page,
                            line=line,
                        )
                    )
                    current = _candidate(part, len(candidates) + 1)
                    if len(candidates) >= MAX_RECORDS:
                        return candidates
                    continue
            match = re.match(r"^\s*(?:[-*]\s+)?([^:=]{1,80})\s*[:=]\s*(.*)$", raw)
            name = field_name(match[1]) if match else None
            if match is None or name is None:
                continue
            headers = None
            if name in IDENTITY_KEYS and name in current.fields and len(current.fields) > 1:
                candidates.append(_finish(current))
                current = _candidate(part, len(candidates) + 1)
            _add(
                current,
                name,
                RawCell(match[2]),
                SourceLocation(
                    part_id=part.id,
                    filename=part.filename,
                    page=page,
                    line=line,
                    snippet=raw[:500],
                ),
            )
            if len(candidates) >= MAX_RECORDS:
                return candidates
        if current.fields:
            candidates.append(_finish(current))
    return candidates


def extract_part(part: EmailIntakePart) -> list[ExtractionCandidate]:
    try:
        if part.review_kind in {"csv", "xlsx"} and len(part.content) > MAX_FILE_BYTES:
            raise ValueError("File exceeds the 1 MiB structured extraction limit.")
        if part.review_kind == "csv":
            candidates = _csv(part)
        elif part.review_kind == "xlsx":
            candidates = _xlsx(part)
        elif part.review_kind in {"text", "pdf_text"}:
            candidates = _text(part)
        else:
            candidates = []
        if candidates:
            if len(candidates) >= MAX_RECORDS:
                candidates[-1].issues.append(
                    "Candidate limit reached; check the full retained source."
                )
            return candidates[:MAX_RECORDS]
    except (FileProblem, ValueError, csv.Error, OSError, KeyError, TypeError):
        candidate = _candidate(part, 1)
        candidate.issues.append(
            "Structured extraction failed; the original is retained for manual review."
        )
        return [_finish(candidate)]
    return [_finish(_candidate(part, 1))]
