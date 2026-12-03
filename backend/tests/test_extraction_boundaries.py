"""Untrusted source boundaries must preserve ambiguity instead of inventing payment facts."""

import hashlib
import io
from datetime import date, datetime
from decimal import InvalidOperation
from uuid import uuid4

import pytest
from openpyxl import Workbook

from app.modules.email_intake import extraction as ex
from app.modules.email_intake.models import EmailIntakePart
from app.modules.email_intake.schemas import SourceLocation
from app.modules.imports.template import RawCell


def part(content=b"", *, kind="csv", text=""):
    return EmailIntakePart(
        id=uuid4(),
        message_id=uuid4(),
        position=0,
        filename="synthetic." + kind,
        media_type="application/octet-stream",
        sha256=hashlib.sha256(content).hexdigest(),
        size_bytes=len(content),
        content=content,
        review_kind=kind,
        text=text,
        issues=[],
    )


def workbook_bytes(change):
    book = Workbook()
    sheet = book.active
    sheet.append(["Payment Reference", "Actual Amount", "Payment Date"])
    sheet.append(["Req.A", 120, date(2026, 11, 13)])
    change(book, sheet)
    output = io.BytesIO()
    book.save(output)
    book.close()
    return output.getvalue()


@pytest.mark.parametrize(
    "raw,suggested,alternatives",
    [
        ("12/31/2026", None, ["2026-12-31"]),
        ("13 November 2026", "2026-11-13", []),
        ("13-Nov-2026", "2026-11-13", []),
        ("2026-02-30", None, []),
        ("31 February 2026", None, []),
        ("32/32/2026", None, []),
        ("13 Smarch 2026", None, []),
    ],
)
def test_dates_never_silently_swap_month_and_day(raw, suggested, alternatives):
    value, options, issues = ex._date_value(raw)
    assert value == suggested and options == alternatives
    assert bool(issues) is (suggested is None)


@pytest.mark.parametrize(
    "field,value,kind,suggested,issue",
    [
        ("actual_amount", 0, "number", "0", None),
        ("actual_amount", "(12.50)", "text", "-12.50", "Negative value"),
        ("actual_amount", "12,34.00", "text", None, "Unclear decimal"),
        ("actual_amount", "10000000000", "text", None, "Unsupported precision"),
        ("actual_amount", "1.001", "text", None, "Unsupported precision"),
        ("approved_hours", "0.00001", "text", "0.00001", "Exact value retained"),
        ("subject", "x" * 5001, "text", None, "preview limit"),
        ("payment_date", datetime(2026, 11, 13, 12), "date", None, "timestamp"),
        ("payment_date", datetime(2026, 11, 13), "date", "2026-11-13", None),
        ("payment_date", date(2026, 11, 13), "date", "2026-11-13", None),
        ("currency", "$", "text", None, "three-letter"),
        ("unclassified_reference", "Req.A", "text", "Req.A", "meaning is unknown"),
        ("actual_amount", True, "boolean", None, "verified literal"),
    ],
)
def test_literal_validation_retains_raw_evidence(field, value, kind, suggested, issue):
    source = SourceLocation(
        part_id=uuid4(), filename="source.xlsx", cell="B2", snippet="Synthetic cell"
    )
    result = ex.extracted_value(field, RawCell(value, kind), source)
    assert result.suggested == suggested
    assert result.source == source
    assert len(result.raw) <= 5000
    if issue:
        assert any(issue in text for text in result.issues)
    else:
        assert result.issues == []


def test_decimal_parser_failure_keeps_raw_value_without_guess(monkeypatch):
    def invalid(_):
        raise InvalidOperation()

    monkeypatch.setattr(ex, "Decimal", invalid)
    result = ex.extracted_value(
        "actual_amount",
        RawCell("12.00"),
        SourceLocation(part_id=uuid4(), filename="source.csv", snippet="12.00"),
    )
    assert result.suggested is None
    assert result.raw == "12.00" and result.issues == ["Invalid decimal value."]


@pytest.mark.parametrize(
    "body,classification,reason",
    [
        ("Record type: uncertain", "unknown", "unrecognized"),
        ("Expected Amount: 10\nActual Amount: 10", "unknown", "Both expected and actual"),
        ("Actual Amount: 10", "actual_payment", "unverified"),
        ("Expected Amount: 10", "expected_request", "confirm meaning"),
    ],
)
def test_labels_preserve_classification_uncertainty(body, classification, reason):
    candidate = ex.extract_part(part(kind="text", text=body))[0]
    assert candidate.classification == classification
    assert reason in candidate.classification_reason


def test_repeated_values_are_bounded_and_reported_once():
    source = part(kind="text", text="\n".join("Actual Amount: 1" for _ in range(25)))
    candidate = ex.extract_part(source)[0]
    assert len(candidate.fields["actual_amount"]) == 20
    assert candidate.issues.count("Repeated field limit reached; review the original.") == 1


def test_csv_blank_rows_unknown_columns_and_unequal_width_remain_reviewable():
    source = part(b"Payment Reference,Mystery\n,\nReq.A,opaque,extra\n")
    candidates = ex.extract_part(source)
    assert len(candidates) == 1
    assert candidates[0].fields["payment_reference"][0].suggested == "Req.A"
    assert any("Row width" in issue for issue in candidates[0].issues)
    assert any("Unmapped column: Mystery" in issue for issue in candidates[0].issues)


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b",".join([b"header"] * 51),
        b"Payment Reference\n" + b"Req.A\n" * 101,
        b"x" * (ex.MAX_FILE_BYTES + 1),
    ],
)
def test_structured_limits_fail_closed_with_retained_original(content):
    source = part(content)
    result = ex.extract_part(source)
    assert len(result) == 1 and result[0].fields == {}
    assert any("Structured extraction failed" in issue for issue in result[0].issues)
    assert source.content == content


@pytest.mark.parametrize(
    "change",
    [
        lambda book, sheet: sheet.merge_cells("A1:B1"),
        lambda book, sheet: setattr(sheet.column_dimensions["B"], "hidden", True),
        lambda book, sheet: setattr(sheet.row_dimensions[2], "hidden", True),
        lambda book, sheet: sheet.cell(2, 51, "extra"),
        lambda book, sheet: [sheet.append([f"Req.{n}", n]) for n in range(100)],
    ],
)
def test_workbook_hidden_or_excessive_data_requires_manual_review(change):
    result = ex.extract_part(part(workbook_bytes(change), kind="xlsx"))
    assert len(result) == 1 and result[0].fields == {}
    assert any("Structured extraction failed" in issue for issue in result[0].issues)


def test_empty_sheet_does_not_hide_other_sheet_data():
    content = workbook_bytes(lambda book, sheet: book.create_sheet("Empty"))
    result = ex.extract_part(part(content, kind="xlsx"))
    assert len(result) == 1
    assert result[0].fields["actual_amount"][0].suggested == "120"


def test_missing_numeric_xml_literal_does_not_use_rounded_float(monkeypatch):
    content = workbook_bytes(lambda book, sheet: None)
    monkeypatch.setattr(ex, "_numeric_literals", lambda _: {})
    result = ex.extract_part(part(content, kind="xlsx"))[0].fields["actual_amount"][0]
    assert result.suggested is None and result.raw == "Unverified Excel numeric literal"
    assert "verified literal" in result.issues[0]


def test_excel_fake_leap_day_is_not_promoted_to_real_date(monkeypatch):
    content = workbook_bytes(lambda book, sheet: None)
    monkeypatch.setattr(ex.xlsx_reader, "_preflight", lambda _: {"Sheet": {(2, 3)}})
    result = ex.extract_part(part(content, kind="xlsx"))[0].fields["payment_date"][0]
    assert result.suggested is None and result.raw == "Invalid Excel date serial 60"


def test_text_moves_between_labelled_records_and_delimited_tables():
    text = (
        "Actual Amount: 2\nPayment Reference | Actual Amount\n--- | ---\nReq.A | 3\n"
        "Payment Reference: Req.B\nActual Amount: 4\nPayment Reference: Req.C\nActual Amount: 5\f"
    )
    result = ex.extract_part(part(kind="pdf_text", text=text))
    assert len(result) == 4
    assert [ex.unique_value(row, "actual_amount") for row in result] == ["2", "3", "4", "5"]
    assert result[1].fields["actual_amount"][0].source.page == 1
    assert result[1].fields["actual_amount"][0].source.line == 4


@pytest.mark.parametrize(
    "body",
    [
        "Payment Reference\tActual Amount\n" + "Req.A\t2\n" * 101,
        "".join(f"Payment Reference: Req.{n}\nActual Amount: 2\n" for n in range(102)),
    ],
)
def test_text_candidate_limit_is_visible_in_the_last_candidate(body):
    result = ex.extract_part(part(kind="text", text=body))
    assert len(result) == 100
    assert "Candidate limit reached; check the full retained source." in result[-1].issues


def test_manual_only_file_produces_reviewable_empty_candidate():
    result = ex.extract_part(part(kind="manual_review"))
    assert len(result) == 1 and result[0].classification == "supporting_evidence"
    assert result[0].fields == {}
