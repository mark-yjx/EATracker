"""Cross-file comparison cannot silently omit hidden, oversized or unreadable evidence."""

import base64
import io
import subprocess
from datetime import date
from types import SimpleNamespace

import pytest
from openpyxl import Workbook
from test_file_comparison import upload

from app.core.errors import ApiError
from app.modules.file_comparison import parsing as p
from app.modules.file_comparison.schemas import SourceRow, Upload
from app.modules.imports.template import FileProblem


def source_row(cells):
    return SourceRow(id="r1", location="Synthetic row 2", cells=cells)


@pytest.mark.parametrize(
    "headers,rows,problem",
    [
        ([], [source_row(["x"])], "50 columns"),
        (["x" * 501], [source_row(["x"])], "headings"),
        (["Amount"], [], "1–500 data rows"),
        (["Amount"], [source_row(["x" * 501])], "cell exceeds"),
    ],
)
def test_table_limits_reject_incomplete_inspection(headers, rows, problem):
    with pytest.raises(ApiError) as error:
        p.table("Source", headers, rows)
    assert problem in error.value.message


def test_csv_blank_lines_are_ignored_without_losing_original_row_locations():
    table = p.read_csv(b"\nPayment ID,Amount\n,\nP-1,10.00\n")[0]
    assert len(table.rows) == 1
    assert table.rows[0].id == "csv-4"
    assert table.rows[0].cells == ["P-1", "10.00"]


def workbook(change):
    book = Workbook()
    sheet = book.active
    sheet.append(["Payment ID", "Amount"])
    sheet.append(["P-1", 12])
    change(book, sheet)
    data = io.BytesIO()
    book.save(data)
    book.close()
    return data.getvalue()


@pytest.mark.parametrize(
    "change,problem",
    [
        (lambda book, sheet: sheet.cell(2, 51, "x"), "50 columns"),
        (lambda book, sheet: [sheet.append([f"P-{n}", 12]) for n in range(500)], "500 data rows"),
        (lambda book, sheet: sheet.cell(1, 1, "=1+1"), "headings must be plain text"),
        (lambda book, sheet: sheet.delete_rows(1, 2), "no payment tables"),
    ],
)
def test_workbook_limits_never_return_partial_tables(change, problem):
    with pytest.raises(ApiError) as error:
        p.read_xlsx(workbook(change))
    assert problem in error.value.message


def test_dates_and_formatted_numeric_cells_retain_values_and_review_warnings():
    def change(book, sheet):
        book.create_sheet("Empty")
        sheet.cell(1, 3, "Period start")
        sheet.cell(2, 3, date(2026, 11, 13))
        sheet.cell(2, 2).number_format = "00000"

    row = p.read_xlsx(workbook(change))[0].rows[0]
    assert row.cells == ["P-1", "12", "2026-11-13T00:00:00"]
    assert any("leading zeros" in issue for issue in row.issues)


@pytest.mark.parametrize(
    "literal,problem",
    [
        (None, "could not be read exactly"),
        ("1" * 101, "could not be read exactly"),
        ("NaN", "too large"),
        ("1e101", "too large"),
    ],
)
def test_bad_numeric_xml_fails_closed(monkeypatch, literal, problem):
    def preflight(content, numbers):
        numbers["Sheet"] = {} if literal is None else {(2, 2): literal}

    monkeypatch.setattr(p.xlsx_reader, "_preflight", preflight)
    with pytest.raises(ApiError) as error:
        p.read_xlsx(workbook(lambda book, sheet: None))
    assert problem in error.value.message


def test_repeated_pdf_headers_and_receipt_labels_keep_separate_records():
    tables, _ = p.read_pdf_pages(
        [
            "Payment ID | Amount\nP-1 | 2\nPayment ID | Amount\nP-2 | 3",
            "Payment ID: P-3\nAmount: 4\nPayment ID: P-4\nAmount: 5",
        ]
    )
    assert [table.rows[0].cells for table in tables] == [
        ["P-1", "2"],
        ["P-2", "3"],
        ["P-3", "4"],
        ["P-4", "5"],
    ]
    assert len({row.id for table in tables for row in table.rows}) == 4


def test_pdf_limits_refuse_an_incomplete_comparison():
    with pytest.raises(ApiError) as error:
        p.read_pdf_pages(["Payment ID: P-1\nAmount: 2"] * 51)
    assert "50 tables" in error.value.message


@pytest.mark.parametrize("content", ["%%%", base64.b64encode(b"x" * (1024 * 1024 + 1)).decode()])
def test_upload_rejects_invalid_encoding_and_large_content(content):
    with pytest.raises(ApiError):
        p.inspect(Upload(file_name="source.csv", file_format="csv", content_base64=content))


@pytest.mark.parametrize(
    "failure",
    [
        FileProblem("Invalid zip envelope", {}),
        ValueError("Bad table"),
        OSError("Read failed"),
    ],
)
def test_reader_errors_are_actionable_without_partial_results(monkeypatch, failure):
    def fail(_):
        raise failure

    monkeypatch.setattr(p, "read_xlsx", fail)
    with pytest.raises(ApiError) as error:
        p.inspect(upload(b"synthetic", "xlsx"))
    assert error.value.code == "FILE_COMPARISON_INVALID"


@pytest.mark.parametrize(
    "result",
    [
        SimpleNamespace(returncode=1, stdout=b"[]"),
        SimpleNamespace(returncode=0, stdout=b"invalid json"),
        subprocess.TimeoutExpired("pdf-worker", 10),
    ],
)
def test_pdf_child_failure_never_becomes_an_empty_success(monkeypatch, result):
    def run(*args, **kwargs):
        assert kwargs["timeout"] == 10 and kwargs["input"] == b"%PDF-synthetic"
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(p.subprocess, "run", run)
    with pytest.raises(ApiError):
        p.inspect(upload(b"%PDF-synthetic", "pdf"))
