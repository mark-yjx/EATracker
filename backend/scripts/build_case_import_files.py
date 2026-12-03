"""Build the Case import templates and synthetic examples (EA-40).

Writes to docs/case-import/:

- case-import-template.csv / .xlsx: the empty templates users download.
- example-cases.csv / .xlsx: the same synthetic rows in both formats, covering
  ready, normalised, duplicate, conflict-group and invalid rows.

The preview responses for the examples are recorded by
tests/test_case_import_examples.py (UPDATE_IMPORT_EXAMPLES=1), so they always
match the real API. Run from backend/:

    uv run python -m scripts.build_case_import_files
"""

from datetime import date
from pathlib import Path
from shutil import copyfile

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font
from openpyxl.utils import get_column_letter

from app.modules.imports import template

OUT = Path(__file__).resolve().parents[2] / "docs" / "case-import"
PUBLIC = Path(__file__).resolve().parents[2] / "frontend" / "public" / "import-templates"
HEADERS = list(template.HEADERS)

# Column guidance shown on the Instructions sheet and in the user guide.
GUIDE = {
    "Payment Reference": "Required. Your stable reference for this one payment, "
    "e.g. PAY-2026-0101. Unique within your team: use a new reference for each payment, "
    "even under the same SOW. "
    "Spaces at the ends are removed; letter case and leading zeros are kept.",
    "Title": "Required. Short name of the payment, up to 200 characters.",
    "Description": "Required. What the payment is for, up to 2000 characters.",
    "SOW Reference": "Optional. Engagement or SOW reference, up to 100 characters. "
    "Several payments can share one SOW Reference.",
    "Approved Hours": "Optional. Number, 0 or more, at most 2 decimal places. Blank means "
    "not known yet; 0 means zero hours.",
    "Agreed Rate": "Optional. Number, 0 or more, at most 2 decimal places, without a currency "
    "symbol.",
    "Work Start Date": "Optional. Australian date as DD/MM/YYYY, e.g. 03/04/2026 for "
    "3 April 2026 (or an Excel date cell).",
    "Work End Date": "Optional. Australian date as DD/MM/YYYY (or an Excel date cell), "
    "not before the start date.",
    "Expected Pay Cycle": "Optional. Free text, up to 50 characters.",
    "PS Code": "Optional. Up to 50 characters, entered as text.",
    "Chartfield": "Optional. Up to 100 characters, entered as text.",
}

RULES = [
    "Keep the data on this workbook's Cases sheet, headers in row 1, one payment per row.",
    "At most 100 rows and 1 MiB per file. Split larger files.",
    "Do not hide, filter or merge rows, columns or cells on the Cases sheet.",
    "Enter values, not formulas. Paste values only if you copy from another sheet.",
    "Keep identifier columns (Payment Reference, SOW Reference, PS Code, Chartfield) "
    "formatted as Text, so leading zeros are kept.",
    "Do not add other sheets. This Instructions sheet is never imported.",
    "All rows in this template are your own data: the examples are in a separate file.",
]

# Synthetic examples. Each tuple follows HEADERS; None is an empty cell.
EXAMPLES = [
    # 1. ready
    (
        "PAY-2026-0101",
        "Marking - term 3",
        "Assessment marking for the short course",
        "SOW-2026-014",
        "20",
        "300",
        "01/10/2026",
        "31/10/2026",
        "Fortnightly",
        "PS-1001",
        "CF-SYN-01",
    ),
    # 2. ready, with automatic changes: trimmed, two decimal places
    (
        " pay-2026-0102 ",
        "Workshop delivery - day 1",
        "Delivery of workshop day 1",
        "SOW-2026-014",
        "7.5",
        "450",
        "05/10/2026",
        "05/10/2026",
        None,
        None,
        None,
    ),
    # 3. duplicate of row 2 (same reference and content): skipped
    (
        "PAY-2026-0101",
        "Marking - term 3",
        "Assessment marking for the short course",
        "SOW-2026-014",
        "20",
        "300",
        "01/10/2026",
        "31/10/2026",
        "Fortnightly",
        "PS-1001",
        "CF-SYN-01",
    ),
    # 4 and 5. same reference, different hours: a conflict group, choose one or exclude both
    (
        "PAY-2026-0103",
        "Course design",
        "Design of module 2",
        "SOW-2026-021",
        "10",
        "250",
        None,
        None,
        None,
        None,
        None,
    ),
    (
        "PAY-2026-0103",
        "Course design",
        "Design of module 2",
        "SOW-2026-021",
        "12",
        "250",
        None,
        None,
        None,
        None,
        None,
    ),
    # 6. invalid: missing Title, negative hours, a rate that is not a number, an impossible date
    (
        "PAY-2026-0104",
        None,
        "Guest lecture",
        "SOW-2026-021",
        "-4",
        "abc",
        "01/13/2026",
        None,
        None,
        None,
        None,
    ),
]

IDENTIFIER_HEADERS = [
    header for header, field in template.HEADERS.items() if field in template.IDENTIFIERS
]


def _csv(rows) -> str:
    def cell(value):
        if value is None:
            return ""
        return f'"{value}"' if any(ch in value for ch in ',"\n') else value

    lines = [",".join(HEADERS)] + [",".join(cell(v) for v in row) for row in rows]
    return "\n".join(lines) + "\n"


def _workbook(rows, *, typed: bool) -> Workbook:
    wb = Workbook()
    sheet = wb.active
    if sheet is None:  # pragma: no cover - a new Workbook always has a sheet
        raise RuntimeError("openpyxl created no worksheet")
    sheet.title = "Cases"
    for column, header in enumerate(HEADERS, start=1):
        cell = sheet.cell(1, column, header)
        cell.font = Font(bold=True)
        letter = get_column_letter(column)
        sheet.column_dimensions[letter].width = max(14, len(header) + 4)
        field = template.HEADERS[header]
        # Text format keeps identifiers as typed (no lost leading zeros).
        number_format = "@" if field in template.TEXT else None
        if field in template.DATES:
            number_format = "dd/mm/yyyy"
        if field in template.DECIMALS:
            number_format = "0.00"
        for row in range(2, 102):
            if number_format:
                sheet.cell(row, column).number_format = number_format
    sheet.freeze_panes = "A2"
    for number, values in enumerate(rows, start=2):
        for column, (header, value) in enumerate(zip(HEADERS, values, strict=True), start=1):
            if value is None:
                continue
            field = template.HEADERS[header]
            if (
                typed
                and field in template.DECIMALS
                and value.lstrip("-").replace(".", "").isdigit()
            ):
                value = float(value) if "." in value else int(value)
            elif typed and field in template.DATES:
                try:
                    day, month, year = (int(part) for part in value.split("/"))
                    value = date(year, month, day)
                except ValueError:
                    pass  # an impossible date stays text, as a user would type it
            sheet.cell(number, column, value)

    guide = wb.create_sheet("Instructions")
    guide.column_dimensions["A"].width = 22
    guide.column_dimensions["B"].width = 100
    guide["A1"] = "Case import template"
    guide["A1"].font = Font(bold=True, size=14)
    for offset, rule in enumerate(RULES, start=3):
        guide.cell(offset, 1, "•")
        guide.cell(offset, 2, rule)
    start = len(RULES) + 4
    guide.cell(start, 1, "Column").font = Font(bold=True)
    guide.cell(start, 2, "How to fill it in").font = Font(bold=True)
    for offset, header in enumerate(HEADERS, start=start + 1):
        guide.cell(offset, 1, header)
        guide.cell(offset, 2, GUIDE[header]).alignment = Alignment(wrap_text=True)
    wb.active = 0
    return wb


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "case-import-template.csv").write_text(_csv([]), encoding="utf-8")
    _workbook([], typed=True).save(OUT / "case-import-template.xlsx")
    (OUT / "example-cases.csv").write_text(_csv(EXAMPLES), encoding="utf-8")
    _workbook(EXAMPLES, typed=True).save(OUT / "example-cases.xlsx")
    PUBLIC.mkdir(parents=True, exist_ok=True)
    for name in ("case-import-template", "example-cases"):
        for extension in ("csv", "xlsx"):
            file_name = f"{name}.{extension}"
            copyfile(OUT / file_name, PUBLIC / file_name)
    print(f"Wrote templates and examples to {OUT}")


if __name__ == "__main__":
    main()
