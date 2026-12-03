"""Read an uploaded XLSX workbook into a header and raw records (EA-40).

Workbook contract (see docs/case-import-api.md, section 4):

- Data is on a visible worksheet named "Cases": headers in row 1, data from
  row 2. An optional "Instructions" sheet is never imported. Any other sheet
  rejects the file; the active sheet is never guessed and sheets are never
  combined.
- Cell types are kept as stored, never as displayed: 12.345 shown as 12.35 is
  still 12.345. Formulas are never calculated and cached results are not
  trusted; external links are not loaded.
- Hidden populated rows or columns, active filters and merged cells reject
  the file, so what the user sees is exactly what is imported.
- The ZIP container is checked before it is parsed, to bound memory use.
"""

import io
import warnings
import zipfile
import zlib
from collections.abc import Callable
from datetime import date, datetime, time
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree.ElementTree import ParseError

from defusedxml import DefusedXmlException
from defusedxml import ElementTree as DefusedET
from openpyxl import load_workbook
from openpyxl.reader import excel as openpyxl_excel
from openpyxl.utils import coordinate_to_tuple, get_column_letter, range_boundaries
from openpyxl.utils.datetime import WINDOWS_EPOCH
from openpyxl.worksheet.worksheet import Worksheet
from openpyxl.xml.constants import SHEET_MAIN_NS

from app.modules.imports.template import (
    BOOLEAN,
    DATE,
    ERROR,
    FORMULA,
    MAX_FILE_BYTES,
    MAX_RECORDS,
    NUMBER,
    TEXT_CELL,
    FileProblem,
    RawCell,
    RawRecord,
    TooManyRecords,
    check_no_nul,
    map_header,
)

DATA_SHEET, HELP_SHEET = "Cases", "Instructions"
# Resource bounds for the ZIP container (an upload is at most 1 MiB compressed).
MAX_ZIP_ENTRIES = 200
MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024
MAX_PART_BYTES = 4 * 1024 * 1024  # any single part, e.g. one worksheet
MAX_COLUMNS = 50
# openpyxl creates one object per merged cell while loading, so a tiny file with
# a huge merged range could exhaust memory. Merged areas are measured first, by
# parsing each worksheet's XML with a real XML parser (so quoting, spacing,
# character references and encodings cannot hide a range) with DTDs and entity
# expansion forbidden; anything this large is rejected before openpyxl sees it.
MAX_MERGED_CELLS = 1000

ZIP_MAGIC = b"PK\x03\x04"
OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"  # legacy .xls, or an encrypted workbook

SAVE_AS = "Save it as an Excel Workbook (.xlsx) without a password and upload again."


def _problem(message: str, hint: str, where: str = "file") -> FileProblem:
    return FileProblem(message, {where: hint})


def _check_container(data: bytes) -> None:
    if data.startswith(OLE_MAGIC):
        raise _problem("The workbook is password-protected or in the old .xls format.", SAVE_AS)
    if not data.startswith(ZIP_MAGIC):
        raise _problem("The file is not an Excel workbook.", SAVE_AS)
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
        entries = archive.infolist()
    except (zipfile.BadZipFile, ValueError):
        raise _problem("The workbook is damaged and cannot be read.", SAVE_AS) from None
    if len(entries) > MAX_ZIP_ENTRIES:
        raise _problem("The workbook has too many parts.", SAVE_AS)
    total = 0
    for entry in entries:
        total += entry.file_size
        name = entry.filename.lower()
        if entry.file_size > MAX_PART_BYTES:
            raise _problem(
                "A part of the workbook is too large to import.", "Upload at most 100 rows."
            )
        if name.endswith("vbaproject.bin"):
            raise _problem(
                "The workbook contains macros.", "Save it as an Excel Workbook (.xlsx) and upload."
            )
    if total > MAX_UNCOMPRESSED_BYTES:
        raise _problem("The workbook is too large to import.", "Upload at most 100 rows.")
    if "[Content_Types].xml" not in archive.namelist():
        raise _problem("The file is not an Excel workbook.", SAVE_AS)
    try:
        # Every part is read once here: a bad CRC or corrupt data fails now, not later.
        # zipfile never returns more than the declared (and already bounded) size.
        for entry in entries:
            if not entry.is_dir():
                archive.read(entry)
    except (zipfile.BadZipFile, zipfile.LargeZipFile, zlib.error, ValueError, OSError, EOFError):
        raise _problem("The workbook is damaged and cannot be read.", SAVE_AS) from None


DAMAGED = "The workbook is damaged and cannot be read."


def _preflight(
    data: bytes, number_literals: dict[str, dict[tuple[int, int], str]] | None = None
) -> dict[str, set[tuple[int, int]]]:
    """Check every worksheet part exactly as openpyxl will find it, before it loads them.

    openpyxl's own ExcelReader reads only the package manifest and the workbook
    part here (small, entity-safe) to resolve which parts it would load as
    worksheets, whatever their path or encoding. Each of those parts is then
    parsed with defusedxml (expat detects UTF-8 and UTF-16 with or without a BOM,
    exactly as openpyxl does), which bounds merged areas and finds Excel serial
    60. Returns, per sheet name, the cells that hold serial 60.
    """
    try:
        reader = openpyxl_excel.ExcelReader(io.BytesIO(data), keep_links=False)
        reader.read_manifest()
        # The same lookup openpyxl's own reader uses for the workbook part.
        workbook_part = openpyxl_excel._find_workbook_part(reader.package)  # pyright: ignore[reportAttributeAccessIssue]  # noqa: SLF001
        reader.read_workbook()
        targets = [
            (sheet.name, rel.target)
            for sheet, rel in reader.parser.find_sheets()
            if rel.target in reader.valid_files
        ]
        parts = {target: reader.archive.read(target) for _name, target in targets}
    except FileProblem:
        raise
    except Exception:  # noqa: BLE001 - any parser failure on untrusted input is a file error
        raise _problem(DAMAGED, SAVE_AS) from None
    content_type = (workbook_part.ContentType or "").lower()
    if "macroenabled" in content_type or "template" in content_type:
        raise _problem("The file is a macro workbook or a template.", SAVE_AS)
    serial_60: dict[str, set[tuple[int, int]]] = {}
    for name, target in targets:
        numbers = {} if number_literals is not None else None
        serial_60[name] = _scan_sheet(parts[target], reader.wb.epoch == WINDOWS_EPOCH, numbers)
        if number_literals is not None and numbers is not None:
            number_literals[name] = numbers
    return serial_60


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _scan_sheet(
    xml: bytes, windows_1900: bool, numbers: dict[tuple[int, int], str] | None = None
) -> set[tuple[int, int]]:
    """Bound merged areas and find number cells holding serial 60, in one parse.

    The part is at most MAX_PART_BYTES (checked before reading), parsing is
    incremental with DTDs and entities forbidden, and each element is cleared
    once seen, so memory stays bounded.
    """
    merged = 0
    serial_60: set[tuple[int, int]] = set()
    row = column = 0
    position, cell_type, value = (0, 0), "n", None
    namespace = f"{{{SHEET_MAIN_NS}}}"
    stack: list[str] = []
    value_seen = False
    try:
        for event, element in DefusedET.iterparse(
            io.BytesIO(xml), events=("start", "end"), forbid_dtd=True
        ):
            tag = _local(element.tag)
            if event == "start":
                parent = stack[-1] if stack else None
                stack.append(element.tag)
                if element.tag == namespace + "row":
                    if parent != namespace + "sheetData":
                        raise _problem(DAMAGED, SAVE_AS)
                    row = int(element.get("r") or row + 1)
                    column = 0
                elif parent == namespace + "row":
                    if element.tag != namespace + "c":
                        raise _problem(DAMAGED, SAVE_AS)
                    ref = element.get("r")
                    if ref:
                        position = coordinate_to_tuple(ref)
                        column = position[1]
                    else:
                        column += 1
                        position = (row, column)
                    cell_type, value, value_seen = element.get("t") or "n", None, False
                continue
            # Match openpyxl's findtext(VALUE_TAG): the first direct SpreadsheetML
            # value only. Extension namespaces/subtrees must not replace it.
            if (
                element.tag == namespace + "v"
                and stack[-3:] == [namespace + "row", namespace + "c", namespace + "v"]
                and not value_seen
            ):
                value = element.text
                value_seen = True
            elif (
                element.tag == namespace + "c"
                and len(stack) >= 2
                and stack[-2] == namespace + "row"
            ):
                if numbers is not None and cell_type == "n" and value is not None:
                    numbers[position] = value
                # Excel's 1900 date system counts a 29 February 1900 that never existed.
                if windows_1900 and cell_type == "n" and value and 60 <= float(value) < 61:
                    serial_60.add(position)
            elif tag == "mergeCell":
                merged += _merged_area(element.get("ref") or "")
                if merged > MAX_MERGED_CELLS:
                    raise _problem(
                        "The workbook has very large merged cells.",
                        "Unmerge all cells, keep one value per cell, and upload again.",
                    )
            element.clear()
            stack.pop()
    except FileProblem:
        raise
    except (ParseError, DefusedXmlException, ValueError, TypeError):
        raise _problem(DAMAGED, SAVE_AS) from None
    return serial_60


def _merged_area(ref: str) -> int:
    min_col, min_row, max_col, max_row = range_boundaries(ref.replace("$", ""))
    if min_col is None or min_row is None or max_col is None or max_row is None:
        # A whole-row or whole-column range: far too large either way.
        return MAX_MERGED_CELLS + 1
    return (max_col - min_col + 1) * (max_row - min_row + 1)


def _sheet(workbook: Any, data_sheet: str = DATA_SHEET) -> Worksheet:
    found = None
    for sheet in workbook.worksheets + list(workbook.chartsheets):
        # Exact names (ignoring case only): " Cases " is an unexpected sheet, so a
        # workbook can never hold two sheets that both look like the data sheet.
        title = sheet.title.casefold()
        if title == data_sheet.casefold() and isinstance(sheet, Worksheet):
            found = sheet
        elif title != HELP_SHEET.casefold():
            raise _problem(
                "The workbook has an unexpected sheet.",
                f'Keep only the "{data_sheet}" sheet (and optionally "{HELP_SHEET}").',
                f"sheets.{sheet.title[:31]}",
            )
    if found is None:
        raise _problem(
            f"The workbook has no {data_sheet} sheet.",
            f'Put the data on a sheet named "{data_sheet}", with the headers in row 1.',
            "sheets",
        )
    if found.sheet_state != "visible":
        raise _problem(
            f"The {data_sheet} sheet is hidden.", f"Unhide the {data_sheet} sheet and upload again."
        )
    return found


def _kind(cell: Any) -> tuple[Any, str]:
    value = cell.value
    if cell.data_type == "f" or not isinstance(
        value, str | int | float | bool | datetime | date | time | type(None)
    ):
        return str(value), FORMULA
    if cell.data_type == "e":
        return str(value), ERROR
    if isinstance(value, bool):
        return value, BOOLEAN
    if isinstance(value, datetime | date | time):
        return value, DATE
    if isinstance(value, int | float):
        return value, NUMBER
    if isinstance(value, str):
        check_no_nul(value)
    return value, TEXT_CELL


def _blank(cell: Any) -> bool:
    value = cell.value
    return value is None or (isinstance(value, str) and not value.strip())


def _hidden_columns(sheet: Worksheet) -> set[int]:
    hidden: set[int] = set()
    for dimension in sheet.column_dimensions.values():
        if dimension.hidden and dimension.min and dimension.max:
            hidden.update(range(dimension.min, min(dimension.max, 16384) + 1))
    return hidden


def _filtered(sheet: Worksheet) -> bool:
    filters = [sheet.auto_filter] + [table.autoFilter for table in sheet.tables.values()]
    return any(f is not None and f.filterColumn for f in filters)


def read(
    data: bytes,
    header_map: Callable[[list[str]], list[str | None]] = map_header,
    data_sheet: str = DATA_SHEET,
    *,
    preserve_number_literals: bool = False,
    max_records: int = MAX_RECORDS,
) -> list[RawRecord]:
    """Read the data sheet. Other templates pass their own header map and sheet name."""
    if len(data) > MAX_FILE_BYTES:
        raise TooManyRecords
    _check_container(data)
    number_literals: dict[str, dict[tuple[int, int], str]] | None = (
        {} if preserve_number_literals else None
    )
    serial_60 = _preflight(data, number_literals)
    try:
        with warnings.catch_warnings():
            # e.g. an out-of-range date serial: openpyxl turns it into an error cell,
            # which becomes a row error below.
            warnings.simplefilter("ignore", UserWarning)
            workbook = load_workbook(io.BytesIO(data), data_only=False, keep_links=False)
    except FileProblem:
        raise
    except Exception:  # noqa: BLE001 - any parser failure on untrusted input is a file error
        raise _problem(
            "The workbook cannot be read. It may be damaged or contain an invalid date.",
            SAVE_AS,
        ) from None
    sheet = _sheet(workbook, data_sheet)
    cases_serial_60 = serial_60.get(sheet.title, set())

    # Only cells that really exist: formatting can make max_row huge without data.
    rows: dict[int, dict[int, Any]] = {}
    for (row, column), cell in sheet._cells.items():  # noqa: SLF001
        if not _blank(cell):
            rows.setdefault(row, {})[column] = cell

    header_cells = rows.pop(1, {})
    if not header_cells:
        raise _problem(f"Row 1 of the {data_sheet} sheet is empty.", "Put the headers in row 1.")
    if sheet.row_dimensions[1].hidden:
        raise _problem(
            f"The header row of the {data_sheet} sheet is hidden.", "Unhide row 1 and upload again."
        )
    width = max(header_cells)
    if width > MAX_COLUMNS:
        raise _problem(
            f"The {data_sheet} sheet has too many columns.", "Use only the template columns."
        )
    names: list[str] = []
    for column in range(1, width + 1):
        cell = header_cells.get(column)
        if cell is not None and not isinstance(cell.value, str):
            raise _problem(
                "A header is not text.",
                "Type the header names as text.",
                f"columns.{get_column_letter(column)}",
            )
        names.append(cell.value if cell is not None else "")
    header = header_map(names)

    hidden_columns = _hidden_columns(sheet)
    used_columns = set(header_cells) | {c for cells in rows.values() for c in cells}
    if hidden_columns & used_columns:
        letter = get_column_letter(min(hidden_columns & used_columns))
        raise _problem(
            f"The {data_sheet} sheet has a hidden column with data.",
            f"Unhide column {letter} (or delete it) and upload again.",
        )
    if _filtered(sheet):
        raise _problem(
            f"The {data_sheet} sheet is filtered.", "Clear all filters and upload again."
        )
    for merged in sheet.merged_cells.ranges:
        if merged.min_col <= max(used_columns) and merged.min_row <= max([1, *rows]):
            raise _problem(
                f"The {data_sheet} sheet has merged cells.",
                f"Unmerge {merged.coord} so every value is in its own cell, then upload again.",
            )

    records: list[RawRecord] = []
    for number in sorted(rows):
        cells = rows[number]
        if sheet.row_dimensions[number].hidden:
            raise _problem(
                f"The {data_sheet} sheet has a hidden row with data.",
                f"Unhide row {number} (or delete it) and upload again.",
            )
        unnamed = [c for c in cells if c > width or header[c - 1] is None]
        if unnamed:
            raise _problem(
                f"The {data_sheet} sheet has data in a column without a header.",
                f"Add a header to column {get_column_letter(min(unnamed))} or clear it.",
            )
        record = RawRecord(number=number, location=f"{data_sheet} row {number}", cells={})
        for column, name in enumerate(header, start=1):
            if name is None:
                continue
            cell = cells.get(column)
            ref = f"{data_sheet}!{get_column_letter(column)}{number}"
            if cell is None:
                record.cells[name] = RawCell(None, TEXT_CELL, ref)
            else:
                value, kind = _kind(cell)
                if kind == NUMBER and number_literals is not None:
                    literal = number_literals.get(sheet.title, {}).get((number, column))
                    try:
                        if literal is None or len(literal) > 100:
                            raise ValueError
                        exact = Decimal(literal)
                        if not exact.is_finite() or abs(exact.adjusted()) > 100:
                            raise ValueError
                        value = exact
                    except (InvalidOperation, ValueError):
                        kind, value = ERROR, literal
                        record.errors[name] = (
                            "The original numeric value cannot be read exactly. "
                            "Enter a plain decimal as text."
                        )
                record.cells[name] = RawCell(value, kind, ref)
                if kind == DATE and (number, column) in cases_serial_60:
                    record.errors[name] = (
                        "Excel shows 29 February 1900 here, which never existed. "
                        "Enter the real date and upload again."
                    )
        records.append(record)
        if len(records) > max_records:
            raise TooManyRecords
    if not records:
        raise _problem(f"The {data_sheet} sheet has no data rows.", "Add at least one data row.")
    return records
