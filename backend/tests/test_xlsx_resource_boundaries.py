"""Workbook admission and exact-number failure paths must fail closed."""

import io
import zipfile
from decimal import Decimal

import pytest
from openpyxl import Workbook
from openpyxl.xml.constants import SHEET_MAIN_NS

from app.modules.imports import csv_reader
from app.modules.imports import xlsx_reader as x
from app.modules.imports.template import ERROR, MAX_FILE_BYTES, FileProblem, TooManyRecords


def workbook(change=None):
    book = Workbook()
    sheet = book.active
    sheet.title = "Cases"
    sheet.append(["Title", "Description", "Approved Hours", "Payment Reference"])
    sheet.append(["Synthetic", "Reviewed source", 12.5, "SOURCE-1"])
    if change:
        change(book, sheet)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def archive(parts):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for name, value in parts.items():
            target.writestr(name, value)
    return out.getvalue()


def test_container_requires_excel_manifest_and_bounds_total_expanded_size():
    with pytest.raises(FileProblem, match="not an Excel workbook"):
        x._check_container(archive({"unrelated.txt": b"text"}))
    parts = {f"part-{i}": b"a" * (3 * 1024 * 1024) for i in range(4)}
    parts["[Content_Types].xml"] = b"<Types/>"
    with pytest.raises(FileProblem, match="too large to import"):
        x._check_container(archive(parts))


def test_oversized_compressed_input_is_rejected_before_parsing():
    with pytest.raises(TooManyRecords):
        x.read(b"x" * (MAX_FILE_BYTES + 1))
    with pytest.raises(TooManyRecords):
        csv_reader.read(b"x" * (MAX_FILE_BYTES + 1))


def test_csv_without_a_nonblank_header_is_explicitly_empty():
    with pytest.raises(FileProblem, match="empty"):
        csv_reader.read(b"\xef\xbb\xbf")


def test_workbook_template_is_not_treated_as_a_data_workbook():
    with pytest.raises(FileProblem, match="macro workbook or a template"):
        x.read(workbook(lambda book, _: setattr(book, "template", True)))


@pytest.mark.parametrize(
    "change,message",
    [
        (lambda book, sheet: sheet.delete_rows(1, 2), "Row 1.*empty"),
        (lambda book, sheet: sheet.cell(1, 51, "Extra"), "too many columns"),
        (lambda book, sheet: sheet.cell(1, 1, 42), "header is not text"),
    ],
)
def test_invalid_header_layout_is_never_partially_imported(change, message):
    with pytest.raises(FileProblem, match=message):
        x.read(workbook(change))


def test_blank_unused_header_gap_does_not_shift_later_named_columns():
    data = workbook(lambda book, sheet: sheet.insert_cols(3))
    rows = x.read(data, preserve_number_literals=True)
    assert rows[0].cells["approved_hours"].value == Decimal("12.5")
    assert rows[0].cells["approved_hours"].ref == "Cases!D2"


@pytest.mark.parametrize(
    "xml",
    [
        "<worksheet><row><c><v>1</v></c></row></worksheet>",
        "<worksheet><sheetData><row><unexpected/></row></sheetData></worksheet>",
    ],
)
def test_malformed_sheet_structure_is_rejected_before_openpyxl(xml):
    xml = xml.replace("<worksheet>", f'<worksheet xmlns="{SHEET_MAIN_NS}">')
    with pytest.raises(FileProblem, match="damaged"):
        x._scan_sheet(xml.encode(), True)


def test_cells_without_explicit_coordinates_use_their_stored_row_and_column_order():
    numbers = {}
    xml = (
        f'<worksheet xmlns="{SHEET_MAIN_NS}"><sheetData><row r="2">'
        "<c><v>12.345</v></c><c><v>60</v></c></row></sheetData></worksheet>"
    )
    assert x._scan_sheet(xml.encode(), True, numbers) == {(2, 2)}
    assert numbers == {(2, 1): "12.345", (2, 2): "60"}


@pytest.mark.parametrize("ref", ["A:A", "1:1"])
def test_whole_column_or_row_merge_exceeds_resource_bound(ref):
    assert x._merged_area(ref) > x.MAX_MERGED_CELLS


@pytest.mark.parametrize(
    "failure",
    [
        FileProblem("Retained source problem", {"file": "Keep original"}),
        RuntimeError("Damaged package"),
    ],
)
def test_preflight_parser_failures_remain_actionable(monkeypatch, failure):
    def broken(*args, **kwargs):
        raise failure

    monkeypatch.setattr(x.openpyxl_excel, "ExcelReader", broken)
    with pytest.raises(FileProblem) as caught:
        x._preflight(workbook())
    assert caught.value.message == (
        failure.message if isinstance(failure, FileProblem) else x.DAMAGED
    )


@pytest.mark.parametrize(
    "failure", [FileProblem("Retained load problem", {}), RuntimeError("Reader failure")]
)
def test_workbook_loader_failure_never_returns_empty_rows(monkeypatch, failure):
    def broken(*args, **kwargs):
        raise failure

    monkeypatch.setattr(x, "load_workbook", broken)
    with pytest.raises(FileProblem) as caught:
        x.read(workbook())
    assert caught.value.message == (
        failure.message
        if isinstance(failure, FileProblem)
        else "The workbook cannot be read. It may be damaged or contain an invalid date."
    )


@pytest.mark.parametrize("literal", [None, "x" * 101, "NaN", "1e101", "unreadable"])
def test_unreadable_original_number_never_falls_back_to_rounded_excel_float(monkeypatch, literal):
    def preflight(data, numbers):
        numbers["Cases"] = {(2, 3): literal} if literal is not None else {}
        return {}

    monkeypatch.setattr(x, "_preflight", preflight)
    rows = x.read(workbook(), preserve_number_literals=True)
    assert rows[0].cells["approved_hours"].kind == ERROR
    assert "cannot be read exactly" in rows[0].errors["approved_hours"]
