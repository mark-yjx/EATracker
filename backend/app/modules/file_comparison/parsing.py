"""Bounded file inspection with explicit mappings and source row/page locations."""

import base64
import binascii
import csv
import hashlib
import io
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import date, time
from decimal import Decimal
from typing import cast

from openpyxl import load_workbook

from app.modules.file_comparison.matching import invalid
from app.modules.file_comparison.schemas import FieldName, Inspection, SourceRow, Table, Upload
from app.modules.imports import csv_reader, xlsx_reader
from app.modules.imports.template import FileProblem

ALIASES: dict[str, FieldName] = {
    "payment id": "payment_id",
    "internal payment id": "payment_id",
    "payment reference": "reference",
    "reference": "reference",
    "payment request reference": "reference",
    "employee id": "employee_id",
    "employee zid": "employee_id",
    "zid": "employee_id",
    "name": "name",
    "employee name": "name",
    "recipient name": "name",
    "program": "program",
    "programme": "program",
    "ps code": "ps_code",
    "chartfield": "chartfield",
    "amount": "amount",
    "expected amount": "amount",
    "actual amount": "amount",
    "amount paid": "amount",
    "paid amount": "amount",
    "requested amount": "amount",
    "currency": "currency",
    "amount basis": "amount_basis",
    "period start": "period_start",
    "period end": "period_end",
}


def field(label: str) -> FieldName | None:
    return ALIASES.get(re.sub(r"[_\s]+", " ", label.strip()).casefold())


def table(name: str, headers: list[str], rows: list[SourceRow]) -> Table:
    if not 1 <= len(headers) <= 50 or any(len(value) > 500 for value in headers):
        raise invalid("Use at most 50 columns with headings shorter than 500 characters.")
    if not rows or len(rows) > 500:
        raise invalid(
            "Each file must contain 1–500 data rows; split larger files before comparing."
        )
    for row in rows:
        if len(row.cells) != len(headers):
            row.issues.append("Column count differs from the header; check every mapped value.")
        if any(len(value) > 500 for value in row.cells):
            raise invalid(
                "A cell exceeds 500 characters. Prepare a payment table without long notes."
            )
    matches = [field(header) for header in headers]
    counts = Counter(matches)
    suggested: dict[FieldName, int] = {
        cast(FieldName, value): i for i, value in enumerate(matches) if value and counts[value] == 1
    }
    return Table(name=name, headers=headers, suggested_mapping=suggested, rows=rows)


def read_csv(content: bytes) -> list[Table]:
    rows = []
    headers: list[str] | None = None
    reader = csv.reader(io.StringIO(csv_reader.decode(content), newline=""), strict=True)
    for number, cells in enumerate(reader, start=1):
        if not any(cell.strip() for cell in cells):
            continue
        if headers is None:
            headers = cells
        else:
            rows.append(
                SourceRow(
                    id=f"csv-{number}",
                    location=f"CSV row {number} (through line {reader.line_num})",
                    cells=cells,
                )
            )
        if len(rows) > 500 or len(cells) > 50:
            raise invalid("Use at most 500 data rows and 50 columns per file.")
    return [table("CSV", headers or [], rows)]


def read_xlsx(content: bytes) -> list[Table]:
    xlsx_reader._check_container(content)
    numbers: dict[str, dict[tuple[int, int], str]] = {}
    xlsx_reader._preflight(content, numbers)
    workbook = load_workbook(io.BytesIO(content), data_only=False, keep_links=False)
    tables = []
    total = 0
    try:
        for sheet in workbook.worksheets:
            occupied = {pos: cell for pos, cell in sheet._cells.items() if cell.value is not None}
            if not occupied:
                continue
            if (
                sheet.sheet_state != "visible"
                or xlsx_reader._filtered(sheet)
                or sheet.merged_cells.ranges
            ):
                raise invalid(
                    "Unhide sheets, clear filters and unmerge cells before comparing the workbook."
                )
            if any(
                sheet.row_dimensions[r].hidden or c in xlsx_reader._hidden_columns(sheet)
                for r, c in occupied
            ):
                raise invalid("Unhide populated rows and columns before comparing the workbook.")
            row_numbers = sorted({r for r, _ in occupied})
            width = max(c for _, c in occupied)
            total += len(row_numbers) - 1
            if width > 50 or total > 500 or len(tables) >= 10:
                raise invalid(
                    "Use at most 500 data rows, 50 columns and 10 populated sheets per workbook."
                )
            rows = []
            for r in row_numbers:
                values, issues = [], []
                for c in range(1, width + 1):
                    cell = occupied.get((r, c))
                    value = cell.value if cell is not None else ""
                    if cell is not None and cell.data_type in {"f", "e", "b"}:
                        issues.append(
                            f"{cell.coordinate}: formula, error or boolean; "
                            "replace with a verified literal."
                        )
                        value = ""
                    elif cell is not None and cell.data_type == "n" and value != "":
                        literal = numbers.get(sheet.title, {}).get((r, c))
                        if literal is None or len(literal) > 100:
                            raise invalid(
                                "A numeric cell could not be read exactly; "
                                "save its checked value as text."
                            )
                        exact = Decimal(literal)
                        if not exact.is_finite() or abs(exact.adjusted()) > 100:
                            raise invalid("A numeric cell is too large; enter a checked literal.")
                        value = format(exact, "f")
                        if cell.number_format != "General":
                            issues.append(
                                f"{cell.coordinate}: stored value used; "
                                "check formatting, units and leading zeros."
                            )
                    elif isinstance(value, date | time):
                        value = value.isoformat()
                    values.append(str(value) if value is not None else "")
                rows.append(
                    SourceRow(
                        id=f"sheet-{len(tables)}-{r}",
                        location=f"{sheet.title}!row {r}",
                        cells=values,
                        issues=issues,
                    )
                )
            if rows[0].issues:
                raise invalid("Column headings must be plain text.")
            tables.append(table(sheet.title, rows[0].cells, rows[1:]))
    finally:
        workbook.close()
    if not tables:
        raise invalid("The workbook has no payment tables.")
    return tables


def read_pdf_pages(pages: list[str]) -> tuple[list[Table], list[str]]:
    tables: list[Table] = []
    warnings = [
        "PDF text and table boundaries are suggestions. Check every row against the original PDF, "
        "including totals, footers and repeated headers."
    ]
    for page_number, text in enumerate(pages, start=1):
        lines = [(n, line) for n, line in enumerate(text.splitlines(), 1) if line.strip()]
        if not lines:
            warnings.append(
                f"Page {page_number} has no embedded text. "
                "Add its rows manually or use a checked CSV/XLSX export."
            )
            continue
        current: list[SourceRow] = []
        headers: list[str] | None = None
        # Tables with explicit pipes/tabs or separated layout columns. Unknown
        # column labels are retained for manual mapping; at least two known labels
        # distinguish a likely header from ordinary prose.
        for line_number, line in lines:
            cells = [c.strip() for c in re.split(r"\s*\|\s*|\t| {2,}", line.strip().strip("|"))]
            if sum(field(c) is not None for c in cells) >= 2:
                if headers and current:
                    tables.append(
                        table(f"Page {page_number} · table {len(tables) + 1}", headers, current)
                    )
                headers, current = cells, []
            elif headers:
                if all(re.fullmatch(r"[-: ]*", c) for c in cells):
                    continue
                current.append(
                    SourceRow(
                        id=f"pdf-{page_number}-{line_number}",
                        location=f"Page {page_number}, line {line_number}",
                        cells=cells,
                        issues=["Verify PDF column alignment and whether this is a payment row."],
                    )
                )
        if headers and current:
            tables.append(table(f"Page {page_number} · table {len(tables) + 1}", headers, current))
        elif not headers:
            # Labelled receipts: retain repeats as separate candidates when an ID
            # restarts; never combine repeated labels into an invented value.
            entries: dict[str, str] = {}
            start = 0
            for line_number, line in lines:
                match = re.match(r"\s*([^:=]{1,80})\s*[:=]\s*(.*)$", line)
                if not match or field(match[1]) is None:
                    continue
                label = cast(str, field(match[1]))
                if label in entries:
                    tables.append(
                        table(
                            f"Page {page_number} · record {len(tables) + 1}",
                            list(entries),
                            [
                                SourceRow(
                                    id=f"pdf-{page_number}-{start}",
                                    location=f"Page {page_number}, line {start}",
                                    cells=list(entries.values()),
                                    issues=["Verify labelled PDF record."],
                                )
                            ],
                        )
                    )
                    entries = {}
                if not entries:
                    start = line_number
                entries[label] = match[2].strip()
            if entries:
                tables.append(
                    table(
                        f"Page {page_number} · record {len(tables) + 1}",
                        list(entries),
                        [
                            SourceRow(
                                id=f"pdf-{page_number}-{start}",
                                location=f"Page {page_number}, line {start}",
                                cells=list(entries.values()),
                                issues=["Verify labelled PDF record."],
                            )
                        ],
                    )
                )
            else:
                warnings.append(
                    f"Page {page_number} has no recognised table. "
                    "Map its text manually before reviewing the file."
                )
    if sum(len(t.rows) for t in tables) > 500 or len(tables) > 50:
        raise invalid("The PDF exceeds 500 rows or 50 tables; split it before comparing.")
    return tables, warnings


def inspect(data: Upload) -> Inspection:
    try:
        content = base64.b64decode(data.content_base64, validate=True)
    except (binascii.Error, ValueError):
        raise invalid("The uploaded file encoding is invalid.") from None
    if not content or len(content) > 1024 * 1024:
        raise invalid("Upload a non-empty file up to 1 MiB.")
    pages: list[str] = []
    warnings: list[str] = []
    try:
        if data.file_format == "csv":
            tables = read_csv(content)
        elif data.file_format == "xlsx":
            tables = read_xlsx(content)
        else:
            result = subprocess.run(  # noqa: S603
                [sys.executable, "-m", "app.modules.file_comparison.pdf_worker"],
                input=content,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=10,
                check=False,
            )
            if result.returncode != 0:
                raise invalid(
                    "PDF could not be safely extracted. Use an unencrypted digital PDF "
                    "on the supported server, or upload a checked CSV/XLSX export."
                )
            pages = json.loads(result.stdout)
            tables, warnings = read_pdf_pages(pages)
    except FileProblem as exc:
        raise invalid(str(exc)) from None
    except (ValueError, OSError, csv.Error, subprocess.TimeoutExpired):
        raise invalid(
            "The file could not be read completely. Check its format and try again."
        ) from None
    return Inspection(
        file_name=data.file_name.replace("\\", "/").rsplit("/", 1)[-1],
        sha256=hashlib.sha256(content).hexdigest(),
        tables=tables,
        warnings=warnings,
        page_text=pages,
    )
