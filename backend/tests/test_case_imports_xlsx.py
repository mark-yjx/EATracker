"""EA-40 (S2-05): XLSX workbooks go through the same preview as CSV.

Workbooks are built in the test with openpyxl, so each case states exactly
which cell types, sheets and settings it uses.
"""

import io
import zipfile
from datetime import date, datetime

import pytest
from case_helpers import error_of
from openpyxl import Workbook
from openpyxl.utils.datetime import MAC_EPOCH
from openpyxl.worksheet._reader import WorkSheetParser
from sqlalchemy import select

from app.modules.imports import xlsx_reader
from app.modules.imports.models import CaseImportBatch, CaseImportRow

URL = "/api/case-imports/preview"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
HEADER = ["Payment Reference", "Title", "Description", "SOW Reference", "Approved Hours"]


class Formula(str):
    """A cell value that openpyxl should store as a formula."""


def workbook(*rows, header=HEADER, setup=None, epoch_1904=False) -> bytes:
    wb = Workbook()
    if epoch_1904:
        wb.epoch = MAC_EPOCH
    sheet = wb.active
    assert sheet is not None
    sheet.title = "Cases"
    for column, name in enumerate(header, start=1):
        sheet.cell(1, column, name)
    for number, values in enumerate(rows, start=2):
        for column, value in enumerate(values, start=1):
            if value is None:
                continue
            cell = sheet.cell(number, column, value)
            if isinstance(value, str) and value.startswith("=") and not isinstance(value, Formula):
                cell.data_type = "s"  # literal text that happens to start with "="
    if setup:
        setup(wb, sheet)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def upload(api, data: bytes, name="cases.xlsx", content_type=XLSX):
    return api.post(URL, content=data, headers={"Content-Type": content_type, "X-File-Name": name})


def preview(api, data: bytes) -> dict:
    r = upload(api, data)
    assert r.status_code == 201, r.text
    return r.json()


def file_error(api, data: bytes, **kwargs) -> dict:
    r = upload(api, data, **kwargs)
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID"), r.text
    return error_of(r)["fields"]


def rows_by_number(batch) -> dict[int, dict]:
    return {row["row_number"]: row for row in batch["rows"]}


# Same pipeline, same result
def test_xlsx_preview_matches_the_csv_preview_and_hash(ops_a, runtime):
    xlsx = preview(ops_a, workbook(["pay-0101 ", "Marking", "Term 3", "SOW-1", 20]))
    csv = ops_a.post(
        URL,
        content=b"Payment Reference,Title,Description,SOW Reference,Approved Hours\n"
        b"pay-0101 ,Marking,Term 3,SOW-1,20\n",
        headers={"Content-Type": "text/csv", "X-File-Name": "cases.csv"},
    ).json()
    (x_row,), (c_row,) = xlsx["rows"], csv["rows"]
    assert (xlsx["file_format"], csv["file_format"]) == ("xlsx", "csv")
    assert x_row["values"] == c_row["values"]
    assert x_row["values"]["approved_hours"] == "20.00"
    assert (x_row["location"], c_row["location"]) == ("Cases row 2", "Row 2")
    assert x_row["cell_refs"]["approved_hours"] == "Cases!E2"
    assert c_row["cell_refs"] == {}
    with runtime["factory"]() as db:
        hashes = set(db.scalars(select(CaseImportRow.content_sha256)))
    assert len(hashes) == 1  # file name, format and position are not part of the content


def test_xlsx_100_records_are_accepted_and_101_rejected(ops_a, count_rows):
    rows = [[f"PAY-{i}", "S", "D"] for i in range(101)]

    def formatting_only(_wb, sheet):
        for number in range(103, 3000):  # styled but empty rows are not data
            sheet.cell(number, 2).number_format = "0.00"

    batch = preview(ops_a, workbook(*rows[:100], setup=formatting_only))
    assert batch["row_count"] == 100
    r = upload(ops_a, workbook(*rows))
    assert (r.status_code, error_of(r)["code"]) == (413, "IMPORT_TOO_LARGE")
    assert count_rows(CaseImportBatch) == 1


# Cell types
def test_xlsx_identifiers_must_be_text_so_leading_zeros_are_not_lost(ops_a):
    batch = preview(ops_a, workbook(["007", "S", "D", "0042"], [7, "S", "D", 42]))
    rows = rows_by_number(batch)
    assert (rows[2]["payment_reference"], rows[2]["values"]["business_reference"]) == (
        "007",
        "0042",
    )
    assert set(rows[3]["errors"]) == {"payment_reference", "business_reference"}
    assert "as text" in rows[3]["errors"]["payment_reference"]


def test_xlsx_numbers_use_the_stored_value_not_the_display(ops_a):
    def two_places(_wb, sheet):
        for number in (2, 3):
            sheet.cell(number, 5).number_format = "0.00"

    batch = preview(
        ops_a,
        workbook(["P-1", "S", "D", None, 12.345], ["P-2", "S", "D", None, 7.5], setup=two_places),
    )
    rows = rows_by_number(batch)
    assert rows[2]["errors"] == {"approved_hours": "Enter at most 2 decimal places."}
    assert rows[3]["values"]["approved_hours"] == "7.50"


def test_xlsx_decimal_text_booleans_and_zero(ops_a):
    batch = preview(
        ops_a,
        workbook(
            ["P-1", "S", "D", None, "12.5"],
            ["P-2", "S", "D", None, True],
            ["P-3", "S", "D", None, 0],
        ),
    )
    rows = rows_by_number(batch)
    assert rows[2]["values"]["approved_hours"] == "12.50"
    assert rows[3]["errors"] == {"approved_hours": "Enter a number."}
    assert rows[4]["values"]["approved_hours"] == "0.00"


DATE_HEADER = ["Payment Reference", "Title", "Description", "Work Start Date", "Work End Date"]


@pytest.mark.parametrize("epoch_1904", [False, True])
def test_xlsx_date_cells_follow_the_workbook_epoch(ops_a, epoch_1904):
    batch = preview(
        ops_a,
        workbook(
            ["P-1", "S", "D", date(2026, 10, 1), "2026-10-31"],
            header=DATE_HEADER,
            epoch_1904=epoch_1904,
        ),
    )
    row = batch["rows"][0]
    assert (row["values"]["work_start_date"], row["values"]["work_end_date"]) == (
        "2026-10-01",
        "2026-10-31",
    )
    assert {
        "field": "work_start_date",
        "reason": "Read from an Excel date cell.",
    } in row["normalizations"]


def test_xlsx_dates_are_not_guessed(ops_a):
    batch = preview(
        ops_a,
        workbook(
            ["P-1", "S", "D", datetime(2026, 10, 1, 9, 30)],
            ["P-2", "S", "D", 46000],
            ["P-3", "S", "D", "01/10/2026"],
            ["P-4", "S", "D", date(2026, 10, 9), date(2026, 10, 1)],
            ["P-5", "S", "D", "10/31/2026"],
            header=DATE_HEADER,
        ),
    )
    rows = rows_by_number(batch)
    assert rows[2]["errors"] == {"work_start_date": "Enter a date without a time."}
    assert "not a number" in rows[3]["errors"]["work_start_date"]
    assert rows[4]["status"] == "ready"
    assert rows[4]["values"]["work_start_date"] == "2026-10-01"
    assert rows[5]["errors"] == {"work_end_date": "The end date cannot be before the start date."}
    assert rows[6]["errors"] == {
        "work_start_date": "Enter a real calendar date as DD/MM/YYYY (day/month/year)."
    }


def test_xlsx_formulas_and_excel_errors_are_row_errors(ops_a):
    def error_cell(_wb, sheet):
        sheet["E4"] = "#N/A"
        sheet["E4"].data_type = "e"

    batch = preview(
        ops_a,
        workbook(
            ["P-1", "S", "D", None, Formula("=2+3")],
            ["P-2", "=not a formula", "D"],
            ["P-3", "S", "D"],
            setup=error_cell,
        ),
    )
    rows = rows_by_number(batch)
    assert rows[2]["errors"] == {
        "approved_hours": "This cell contains a formula. Paste the values only and upload again."
    }
    assert (rows[3]["status"], rows[3]["values"]["subject"]) == ("ready", "=not a formula")
    assert rows[4]["errors"] == {
        "approved_hours": "This cell contains an Excel error. Fix it and upload again."
    }


# What the user sees is what is imported
def _hide_row(_wb, sheet):
    sheet.row_dimensions[3].hidden = True


def _hide_column(_wb, sheet):
    sheet.column_dimensions["C"].hidden = True


def _filter(_wb, sheet):
    sheet.auto_filter.ref = "A1:E3"
    sheet.auto_filter.add_filter_column(0, ["P-1"])


def _merge(_wb, sheet):
    sheet.merge_cells("B2:B3")


def _hide_sheet(wb, sheet):
    wb.create_sheet("Instructions")
    wb.active = 1
    sheet.sheet_state = "hidden"


@pytest.mark.parametrize(
    "setup, hint",
    [
        (_hide_row, "Unhide row 3"),
        (_hide_column, "Unhide column C"),
        (_filter, "Clear all filters"),
        (_merge, "Unmerge B2:B3"),
        (_hide_sheet, "Unhide the Cases sheet"),
    ],
)
def test_xlsx_hidden_filtered_or_merged_data_rejects_the_file(ops_a, count_rows, setup, hint):
    data = workbook(["P-1", "S", "D"], ["P-2", "S", "D"], setup=setup)
    assert hint in file_error(ops_a, data)["file"]
    assert count_rows(CaseImportBatch) == 0


def test_xlsx_an_empty_hidden_row_or_autofilter_without_criteria_is_fine(ops_a):
    def harmless(_wb, sheet):
        sheet.row_dimensions[10].hidden = True
        sheet.auto_filter.ref = "A1:C3"

    assert preview(ops_a, workbook(["P-1", "S", "D"], setup=harmless))["row_count"] == 1


# Sheets
def test_xlsx_instructions_sheet_is_ignored(ops_a):
    def instructions(wb, _sheet):
        wb.create_sheet("Instructions")["A1"] = "Fill in the Cases sheet."

    assert preview(ops_a, workbook(["P-1", "S", "D"], setup=instructions))["row_count"] == 1


def test_xlsx_other_sheets_or_no_cases_sheet_reject_the_file(ops_a):
    def extra(wb, _sheet):
        wb.create_sheet("Sheet2")

    def renamed(_wb, sheet):
        sheet.title = "Data"

    def only_instructions(_wb, sheet):
        sheet.title = "Instructions"

    assert "sheets.Sheet2" in file_error(ops_a, workbook(["P-1", "S", "D"], setup=extra))
    assert "sheets.Data" in file_error(ops_a, workbook(["P-1", "S", "D"], setup=renamed))
    fields = file_error(ops_a, workbook(["P-1", "S", "D"], setup=only_instructions))
    assert fields == {"sheets": 'Put the data on a sheet named "Cases", with the headers in row 1.'}


def test_xlsx_header_rules_match_csv(ops_a):
    fields = file_error(ops_a, workbook(["P-1", "S", "D"], header=["Payment Reference", "Title"]))
    assert fields == {"columns.description": 'Add the required column "Description".'}

    def stray(_wb, sheet):
        sheet["G2"] = "note"

    assert "column G" in file_error(ops_a, workbook(["P-1", "S", "D"], setup=stray))["file"]


# Containers
def _zip(entries: dict[str, bytes]) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return out.getvalue()


@pytest.mark.parametrize(
    "data",
    [
        b"Payment Reference,Title,Description\nP-1,S,D\n",  # CSV text named .xlsx
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 600,  # .xls or encrypted workbook
        b"PK\x03\x04 truncated",
        _zip({"[Content_Types].xml": b"<Types/>", "xl/vbaProject.bin": b"macro"}),
        _zip({"[Content_Types].xml": b"<Types/>", "xl/worksheets/sheet1.xml": b"0" * 5_000_000}),
        _zip({f"part{i}.xml": b"" for i in range(xlsx_reader.MAX_ZIP_ENTRIES + 1)}),
    ],
    ids=["csv-text", "ole", "broken-zip", "macro", "inflated-sheet", "too-many-parts"],
)
def test_xlsx_invalid_or_unsafe_containers_reject_the_file(ops_a, count_rows, data):
    file_error(ops_a, data)
    assert count_rows(CaseImportBatch) == 0


def test_a_workbook_named_csv_and_unsupported_extensions(ops_a):
    data = workbook(["P-1", "S", "D"])
    fields = file_error(ops_a, data, name="cases.csv", content_type="text/csv")
    assert "as .xlsx" in fields["file"]
    for name in ("cases.xls", "cases.xlsm", "cases.ods"):
        r = upload(ops_a, data, name=name)
        assert (r.status_code, error_of(r)["code"]) == (415, "IMPORT_UNSUPPORTED_TYPE")
    # Without a name, the content type decides.
    r = ops_a.post(URL, content=data, headers={"Content-Type": XLSX})
    assert (r.status_code, r.json()["file_name"]) == (201, "upload.xlsx")


@pytest.mark.parametrize("serial", [3_000_000, -5])
def test_xlsx_invalid_serial_dates_are_rejected_not_guessed(ops_a, serial):
    def date_format(_wb, sheet):
        sheet["D2"].number_format = "yyyy-mm-dd"

    data = workbook(["P-1", "S", "D", serial], header=DATE_HEADER, setup=date_format)
    row = preview(ops_a, data)["rows"][0]
    assert row["status"] == "invalid"
    assert set(row["errors"]) == {"work_start_date"}


# Review of 62185ccb
def _with_merge(data: bytes, ref: str) -> bytes:
    """Add a merged range straight into the sheet XML, as a crafted file would."""
    source = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            content = source.read(item)
            if item.filename == "xl/worksheets/sheet1.xml":
                merge = f'<mergeCells count="1"><mergeCell ref="{ref}"/></mergeCells>'
                content = content.replace(b"</sheetData>", b"</sheetData>" + merge.encode())
            target.writestr(item, content)
    return out.getvalue()


def test_review_huge_merged_ranges_are_rejected_before_parsing(ops_a, monkeypatch):
    def must_not_load(*_args, **_kwargs):
        raise AssertionError("openpyxl must not load this workbook")

    monkeypatch.setattr(xlsx_reader, "load_workbook", must_not_load)
    data = _with_merge(workbook(["P-1", "S", "D"]), "A5:XFD1048576")
    assert "Unmerge" in file_error(ops_a, data)["file"]


def test_review_small_merged_ranges_still_reach_the_merged_cell_check(ops_a):
    data = _with_merge(workbook(["P-1", "S", "D"], ["P-2", "S", "D"]), "B2:B3")
    assert "Unmerge B2:B3" in file_error(ops_a, data)["file"]


def test_review_a_sheet_name_with_spaces_is_unexpected(ops_a):
    def lookalike(wb, _sheet):
        wb.create_sheet(" Cases ")["A1"] = "Payment Reference"

    fields = file_error(ops_a, workbook(["P-1", "S", "D"], setup=lookalike))
    assert fields == {
        "sheets. Cases ": 'Keep only the "Cases" sheet (and optionally "Instructions").'
    }


@pytest.mark.parametrize("method", [zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED], ids=["crc", "data"])
def test_review_a_damaged_part_is_a_file_error_not_a_server_error(ops_a, method):
    source = zipfile.ZipFile(io.BytesIO(workbook(["P-1", "S", "D"])))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            compress = method if item.filename == "[Content_Types].xml" else zipfile.ZIP_DEFLATED
            target.writestr(item.filename, source.read(item), compress_type=compress)
    data = bytearray(out.getvalue())
    info = zipfile.ZipFile(io.BytesIO(bytes(data))).getinfo("[Content_Types].xml")
    # Change one byte of the stored part: a stored part then fails its CRC check,
    # a compressed one fails to decompress.
    start = info.header_offset + 30 + len(info.filename.encode()) + len(info.extra)
    data[start + 5] ^= 0xFF
    r = upload(ops_a, bytes(data))
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    assert "damaged" in error_of(r)["message"]


def test_review_a_hidden_header_row_rejects_the_file(ops_a):
    def hide_header(_wb, sheet):
        sheet.row_dimensions[1].hidden = True

    assert (
        "Unhide row 1" in file_error(ops_a, workbook(["P-1", "S", "D"], setup=hide_header))["file"]
    )


@pytest.mark.parametrize("value", [1e30, 10**27])
def test_review_oversized_number_cells_are_row_errors(ops_a, value):
    row = preview(ops_a, workbook(["P-1", "S", "D", None, value]))["rows"][0]
    assert (row["status"], row["errors"]) == (
        "invalid",
        {"approved_hours": "Enter a smaller number."},
    )


@pytest.mark.parametrize(
    "serial, expected",
    [(1, "1900-01-01"), (59, "1900-02-28"), (60, None), (60.5, None), (61, "1900-03-01")],
)
def test_review_only_excel_serial_60_is_rejected(ops_a, serial, expected):
    def date_format(_wb, sheet):
        sheet["D2"].number_format = "yyyy-mm-dd"

    data = workbook(["P-1", "S", "D", serial], header=DATE_HEADER, setup=date_format)
    row = preview(ops_a, data)["rows"][0]
    if expected:
        assert (row["status"], row["values"]["work_start_date"]) == ("ready", expected)
    else:
        assert set(row["errors"]) == {"work_start_date"}
        assert "29 February 1900" in row["errors"]["work_start_date"]


def test_review_serial_60_in_the_1904_date_system_is_a_real_date(ops_a):
    def date_format(_wb, sheet):
        sheet["D2"].number_format = "yyyy-mm-dd"

    data = workbook(["P-1", "S", "D", 60], header=DATE_HEADER, setup=date_format, epoch_1904=True)
    row = preview(ops_a, data)["rows"][0]
    assert (row["status"], row["values"]["work_start_date"]) == ("ready", "1904-03-01")


def test_review_a_plain_number_60_outside_a_date_column_is_fine(ops_a):
    row = preview(ops_a, workbook(["P-1", "S", "D", None, 60]))["rows"][0]
    assert (row["status"], row["values"]["approved_hours"]) == ("ready", "60.00")


# Review of 807d652d: the merged-range check reads the XML, not a byte pattern
def _rewrite_sheet(data: bytes, transform, rename: str | None = None) -> bytes:
    source = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            content = source.read(item)
            name = item.filename
            if name == "xl/worksheets/sheet1.xml":
                content = transform(content)
                name = rename or name
            elif rename and name in ("xl/_rels/workbook.xml.rels", "[Content_Types].xml"):
                old = b"worksheets/sheet1.xml"
                content = content.replace(old, rename.removeprefix("xl/").encode())
            target.writestr(name, content)
    return out.getvalue()


def _merge(xml_text: str) -> str:
    return xml_text.replace("</sheetData>", f"</sheetData>{HUGE_MERGE}")


HUGE_MERGE = '<mergeCells count="1"><mergeCell ref="A5:XFD1048576"/></mergeCells>'


def _single_quotes(xml: bytes) -> bytes:
    return _merge(xml.decode()).replace('ref="A5:XFD1048576"', "ref='A5:XFD1048576'").encode()


def _spaces(xml: bytes) -> bytes:
    return (
        _merge(xml.decode())
        .replace('ref="A5', 'ref = "A5')
        .replace("<mergeCell ", "<mergeCell  ")
        .encode()
    )


def _character_reference(xml: bytes) -> bytes:
    return _merge(xml.decode()).replace('ref="A5:', 'ref="&#65;5:').encode()


def _utf16(xml: bytes) -> bytes:
    text = _merge(xml.decode()).replace('encoding="UTF-8"', 'encoding="UTF-16"')
    if "encoding=" not in text.split("?>", 1)[0]:
        text = text.replace('<?xml version="1.0"', '<?xml version="1.0" encoding="UTF-16"', 1)
    return text.encode("utf-16")


@pytest.mark.parametrize(
    "transform",
    [_single_quotes, _spaces, _character_reference, _utf16],
    ids=["single-quotes", "spaces", "character-reference", "utf-16"],
)
def test_review_equivalent_xml_spellings_cannot_hide_a_huge_merge(ops_a, monkeypatch, transform):
    data = _rewrite_sheet(workbook(["P-1", "S", "D"]), transform)

    def must_not_load(*_args, **_kwargs):
        raise AssertionError("openpyxl must not load this workbook")

    monkeypatch.setattr(xlsx_reader, "load_workbook", must_not_load)
    assert "Unmerge" in file_error(ops_a, data)["file"]


def test_review_the_spellings_are_real_merges_that_openpyxl_would_expand():
    """Guard the test above: openpyxl reads each spelling as the same huge range."""
    for transform in (_single_quotes, _spaces, _character_reference, _utf16):
        xml = transform(_rewrite_sheet_xml())
        parser = WorkSheetParser(io.BytesIO(xml), {}, {})
        list(parser.parse())
        assert [cell.ref for cell in parser.merged_cells.mergeCell] == ["A5:XFD1048576"]


def _rewrite_sheet_xml() -> bytes:
    archive = zipfile.ZipFile(io.BytesIO(workbook(["P-1", "S", "D"])))
    return archive.read("xl/worksheets/sheet1.xml")


def test_review_a_worksheet_outside_xl_worksheets_is_checked_too(ops_a, monkeypatch):
    # The relocated sheet is a valid workbook: without the merge it previews normally.
    moved = _rewrite_sheet(
        workbook(["P-1", "S", "D"]), lambda xml: xml, rename="xl/elsewhere/data.xml"
    )
    assert preview(ops_a, moved)["row_count"] == 1

    data = _rewrite_sheet(
        workbook(["P-1", "S", "D"]),
        lambda xml: _merge(xml.decode()).encode(),
        rename="xl/elsewhere/data.xml",
    )

    def must_not_load(*_args, **_kwargs):
        raise AssertionError("openpyxl must not load this workbook")

    monkeypatch.setattr(xlsx_reader, "load_workbook", must_not_load)
    assert "Unmerge" in file_error(ops_a, data)["file"]


def test_review_xml_with_a_dtd_or_entities_is_rejected(ops_a):
    bomb = (
        b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa">'
        b'<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><x>&b;</x>'
    )
    data = _rewrite_sheet(workbook(["P-1", "S", "D"]), lambda _xml: bomb)
    assert "damaged" in upload(ops_a, data).json()["error"]["message"]


# Review of 44ab5d3d: every worksheet openpyxl loads is checked, whatever its encoding
def _utf16_without_bom(codec: str):
    def transform(xml: bytes) -> bytes:
        text = xml.decode()
        if text.startswith("<?xml"):
            text = text.split("?>", 1)[1]
        declaration = '<?xml version="1.0" encoding="UTF-16"?>'
        return (declaration + text).encode(codec)  # utf-16-be/le add no BOM

    return transform


@pytest.mark.parametrize("codec", ["utf-16-be", "utf-16-le"])
def test_review_a_utf16_sheet_without_bom_is_read_normally(ops_a, codec):
    data = _rewrite_sheet(workbook(["P-1", "S", "D"]), _utf16_without_bom(codec))
    assert (
        not zipfile.ZipFile(io.BytesIO(data))
        .read("xl/worksheets/sheet1.xml")
        .startswith((b"\xfe\xff", b"\xff\xfe"))
    )
    batch = preview(ops_a, data)
    assert (batch["row_count"], batch["rows"][0]["status"]) == (1, "ready")


@pytest.mark.parametrize("codec", ["utf-16-be", "utf-16-le"])
def test_review_a_utf16_sheet_without_bom_cannot_hide_a_huge_merge(ops_a, monkeypatch, codec):
    encode = _utf16_without_bom(codec)
    data = _rewrite_sheet(
        workbook(["P-1", "S", "D"]), lambda xml: encode(_merge(xml.decode()).encode())
    )

    def must_not_load(*_args, **_kwargs):
        raise AssertionError("openpyxl must not load this workbook")

    monkeypatch.setattr(xlsx_reader, "load_workbook", must_not_load)
    assert "Unmerge" in file_error(ops_a, data)["file"]
