"""Read an uploaded CSV into a header and raw records (EA-40).

Numbering: records are counted the way a CSV parser sees them, with the
header as row 1. A quoted value that spans several lines is still one
record, so the record number can be smaller than the physical line number;
both are shown, e.g. "Row 4 (line 5)". Blank records are skipped but keep
their number, so later records still match the file.
"""

import csv
import io
from collections.abc import Callable

from app.modules.imports.template import (
    MAX_FILE_BYTES,
    MAX_RECORDS,
    FileProblem,
    RawCell,
    RawRecord,
    TooManyRecords,
    check_no_nul,
    map_header,
)


def decode(data: bytes) -> str:
    if b"\x00" in data:
        check_no_nul("\x00")  # raises before anything is looked up or stored
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise FileProblem(
            "The file is not UTF-8 text.", {"file": "Save the file as CSV UTF-8 and try again."}
        ) from None


def read(
    data: bytes,
    header_map: Callable[[list[str]], list[str | None]] = map_header,
    *,
    max_records: int = MAX_RECORDS,
) -> list[RawRecord]:
    """Read a CSV. Other templates pass their own header map."""
    if len(data) > MAX_FILE_BYTES:
        raise TooManyRecords
    text = decode(data)
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    records: list[RawRecord] = []
    header: list[str | None] | None = None
    number = 0
    last_line = 0
    try:
        for cells in reader:
            number += 1
            first_line, last_line = last_line + 1, reader.line_num
            if header is None:
                if not any(cell.strip() for cell in cells):
                    raise FileProblem(
                        "The first line is not the header.",
                        {"file": "Put the header row on the first line of the file."},
                    )
                header = header_map(cells)
                continue
            if not any(cell.strip() for cell in cells):
                continue
            records.append(_record(number, first_line, header, cells))
            if len(records) > max_records:
                raise TooManyRecords
    except csv.Error:
        raise FileProblem(
            "The file is not a valid CSV.",
            {
                "file": "A quote is not closed or is in the wrong place. Check the quotes "
                f"near line {reader.line_num} and upload again."
            },
        ) from None
    if header is None:
        raise FileProblem("The file is empty.", {"file": "Add the header row and data rows."})
    if not records:
        raise FileProblem("The file has no data rows.", {"file": "Add at least one data row."})
    return records


def _record(number: int, line: int, header: list[str | None], cells: list[str]) -> RawRecord:
    location = f"Row {number}" if number == line else f"Row {number} (line {line})"
    record = RawRecord(number=number, location=location, cells={})
    for index, name in enumerate(header):
        if name is not None and index < len(cells):
            record.cells[name] = RawCell(cells[index])
    extra = cells[len(header) :]
    unnamed = [cells[i] for i, name in enumerate(header) if name is None and i < len(cells)]
    if len(cells) < len(header) or any(c.strip() for c in extra + unnamed):
        record.errors["row"] = (
            f"This record has {len(cells)} values but the header has {len(header)} columns."
        )
    return record
