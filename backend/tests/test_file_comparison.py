import base64
import io
import sys
import zipfile

import pytest
from openpyxl import Workbook
from pydantic import ValidationError

from app.core.errors import ApiError
from app.modules.file_comparison.matching import amount, compare
from app.modules.file_comparison.parsing import inspect, read_pdf_pages
from app.modules.file_comparison.schemas import (
    Compare,
    ManualGroup,
    ReviewedFile,
    ReviewedRow,
    Upload,
)
from tests.conftest import csrf_headers, login


def row(identifier="P-001", row_id="r1", amount_scope="payment", **changes):
    return ReviewedRow(
        id=row_id,
        location=f"Row {row_id}",
        amount_scope=amount_scope,
        values={
            "payment_id": identifier,
            "amount": "400.00",
            "currency": "AUD",
            "amount_basis": "above_ea",
            "ps_code": "00125",
            "chartfield": "FUND-A",
            **changes,
        },
    )


def request(expected=None, actual=None, **changes):
    return Compare(
        expected=ReviewedFile(
            file_name="expected.csv", sha256="a" * 64, reviewed=True, rows=expected or [row()]
        ),
        actual=ReviewedFile(
            file_name="actual.pdf", sha256="b" * 64, reviewed=True, rows=actual or [row()]
        ),
        match_fields=["payment_id"],
        **changes,
    )


def upload(content: bytes, kind="csv"):
    return Upload(
        file_name=f"source.{kind}",
        file_format=kind,
        content_base64=base64.b64encode(content).decode(),
    )


def multi_source(name, digest, *rows):
    return ReviewedFile(file_name=name, sha256=digest * 64, reviewed=True, rows=list(rows))


def test_multiple_files_keep_row_namespaces_and_find_cross_source_conflicts():
    data = Compare(
        expected=[
            multi_source("cview.csv", "a", row("P-1")),
            multi_source("tracker.xlsx", "b", row("P-2")),
        ],
        actual=[
            multi_source("payroll.csv", "c", row("P-2", ps_code="99999")),
            multi_source("payment.pdf", "d", row("P-1")),
        ],
        match_fields=["payment_id"],
    )
    result = compare(data)
    assert result.expected_count == result.actual_count == 2
    assert result.summary["matched"] == result.summary["difference"] == 1
    conflict = next(item for item in result.rows if item.status == "difference")
    assert conflict.expected_ids == ["f1:r1"] and conflict.actual_ids == ["f0:r1"]
    assert "99999" in " ".join(conflict.reasons)


def test_duplicates_across_files_never_become_unique_after_manual_pairing():
    data = Compare(
        expected=[multi_source("cview.csv", "a", row()), multi_source("tracker.xlsx", "b", row())],
        actual=[multi_source("payroll.csv", "c", row())],
        match_fields=["payment_id"],
    )
    assert compare(data).summary["ambiguous"] == 3
    data.manual_groups = [
        ManualGroup(
            expected_ids=["f0:r1"],
            actual_ids=["f0:r1"],
            reason="Checked the original request reference.",
        )
    ]
    result = compare(data)
    assert result.summary["ambiguous"] == 1
    assert result.rows[0].expected_ids == ["f1:r1"]


def test_multi_source_limits_and_duplicate_uploads_are_validated():
    source = request().model_dump()
    source["expected"] = [source["expected"], source["expected"]]
    with pytest.raises(ValidationError, match="same source file"):
        Compare.model_validate(source)
    source["expected"] = [
        multi_source(
            f"{n}.csv", str(n), *[row(f"P-{n}-{i}", f"r{i}") for i in range(251)]
        ).model_dump()
        for n in (1, 2)
    ]
    with pytest.raises(ValidationError, match="500 included rows"):
        Compare.model_validate(source)
    source["expected"] = [multi_source(f"{n}.csv", str(n), row()).model_dump() for n in range(6)]
    with pytest.raises(ValidationError):
        Compare.model_validate(source)


def test_exact_match_and_conflicts_are_not_hidden_by_equal_amounts():
    assert compare(request()).summary["matched"] == 1
    result = compare(request(actual=[row(ps_code="125", chartfield="FUND-B")])).rows[0]
    assert result.status == "difference"
    assert result.difference == "0.00"
    assert any("00125" in reason and "125" in reason for reason in result.reasons)
    assert any("FUND-B" in reason for reason in result.reasons)


@pytest.mark.parametrize("value", ["NaN", "Infinity", "1e2", "1.001", "12,34", "10000000000", ""])
def test_amounts_are_not_guessed_or_rounded(value):
    assert amount(value) is None
    result = compare(request(actual=[row(amount=value)])).rows[0]
    assert result.status == "needs_review"
    assert result.difference is None


def test_one_cent_difference_is_exact_and_missing_currency_or_basis_is_not_assumed():
    result = compare(request(actual=[row(amount="400.01")])).rows[0]
    assert result.difference == "0.01"
    assert result.status == "difference"
    for changes in (
        {"currency": ""},
        {"currency": "USD"},
        {"amount_basis": ""},
        {"amount_basis": "total_pay"},
    ):
        result = compare(request(actual=[row(**changes)])).rows[0]
        assert result.status != "matched"
        assert result.difference is None


def test_summary_and_unconfirmed_amounts_do_not_establish_payment_even_with_the_same_reference():
    data = request(
        expected=[row("", reference="TICKET-1")],
        actual=[row("", reference="TICKET-1", amount_scope="summary", ps_code="OTHER")],
    )
    data.match_fields = ["reference"]
    result = compare(data).rows[0]
    assert result.status == "difference"
    assert result.actual_amount is None and result.difference is None
    assert "summary total" in " ".join(result.reasons) and "OTHER" in " ".join(result.reasons)
    data.manual_groups = [ManualGroup(expected_ids=["r1"], actual_ids=["r1"], reason="Same ticket")]
    assert compare(data).rows[0].actual_amount is None
    legacy = request().model_dump()
    del legacy["actual"]["rows"][0]["amount_scope"]
    result = compare(Compare.model_validate(legacy)).rows[0]
    assert result.status == "needs_review" and result.difference is None
    assert "individual payment" in " ".join(result.reasons)
    unpaired = compare(request(actual=[row("OTHER", amount_scope="summary")])).rows[-1]
    assert unpaired.status == "unexpected_actual" and unpaired.actual_amount is None
    assert "summary total" in " ".join(unpaired.reasons)


def test_unknown_basis_cannot_match_and_equivalent_above_ea_labels_compare_each_cent():
    results = compare(request([row(amount_basis="unknown")], [row(amount_basis="unknown")]))
    assert results.rows[0].status == "needs_review" and results.rows[0].difference is None
    item = compare(
        request(
            [row(amount_basis="Above EA")],
            [row(amount_basis="above_ea_supplement", amount="399.99")],
        )
    ).rows[0]
    assert item.status == "difference" and item.difference == "-0.01"
    assert len(item.reasons) == 1


def test_same_person_ps_and_amount_are_not_payment_identity():
    result = compare(
        request(
            expected=[row("", employee_id="z1234567")], actual=[row("", employee_id="z1234567")]
        )
    )
    assert result.summary["matched"] == 0
    assert result.summary["missing_actual"] == result.summary["unexpected_actual"] == 1
    # Case and leading zeros in identifiers remain significant.
    assert compare(request(actual=[row("p-001")])).summary["matched"] == 0


def test_each_row_uses_a_shared_typed_identifier_in_a_mixed_batch():
    expected = [row("ID-A", "e1"), row("", "e2", reference="REF-B")]
    actual = [row("", "a1", reference="REF-B", amount="399.99"), row("ID-A", "a2")]
    data = request(expected, actual, match_mode="any_unique")
    data.match_fields = ["payment_id", "reference"]
    result = compare(data)
    assert result.summary["matched"] == result.summary["difference"] == 1
    assert [(r.expected_ids, r.actual_ids, r.difference) for r in result.rows] == [
        (["e2"], ["a1"], "-0.01"),
        (["e1"], ["a2"], "0.00"),
    ]
    data.match_mode = "all"
    assert compare(data).summary["missing_actual"] == 2


@pytest.mark.parametrize(
    "expected,actual,ambiguous",
    [
        ([row("P", reference="R")], [row("P", reference="OTHER")], 2),
        ([row("P", reference="R")], [row("P", "a1"), row("", "a2", reference="R")], 3),
        ([row("P", "e1"), row("", "e2", reference="R")], [row("P", reference="R")], 3),
        ([row("P", reference="R")], [row("", reference="P")], 0),
        ([row("P", "e1", reference="R"), row("OTHER", "e2", reference="R")], [row("P")], 3),
    ],
)
def test_alternative_identifiers_require_reciprocal_unique_evidence(expected, actual, ambiguous):
    data = request(expected, actual, match_mode="any_unique")
    data.match_fields = ["payment_id", "reference"]
    result = compare(data)
    assert result.summary["ambiguous"] == ambiguous
    assert result.summary["matched"] == result.summary["difference"] == 0
    assert len(result.rows) == len(expected) + len(actual)


def test_duplicates_are_all_retained_and_manual_pairing_does_not_hide_remaining_duplicates():
    data = request(
        expected=[row(row_id="e1"), row(row_id="e2")], actual=[row(row_id="a1"), row(row_id="a2")]
    )
    result = compare(data)
    assert result.summary["ambiguous"] == 4
    data.manual_groups = [
        ManualGroup(expected_ids=["e1"], actual_ids=["a1"], reason="Checked separate requests")
    ]
    result = compare(data)
    assert result.summary["matched"] == 1
    assert result.summary["ambiguous"] == 2
    assert sorted(i for r in result.rows for i in r.expected_ids) == ["e1", "e2"]
    assert sorted(i for r in result.rows for i in r.actual_ids) == ["a1", "a2"]


def test_grouped_instalments_compare_totals_but_require_attribution_review():
    data = request(
        actual=[row(row_id="a1", amount="100.10"), row(row_id="a2", amount="299.90")],
        manual_groups=[
            ManualGroup(expected_ids=["r1"], actual_ids=["a1", "a2"], reason="Two instalments")
        ],
    )
    result = compare(data).rows[0]
    assert result.actual_amount == "400.00" and result.difference == "0.00"
    assert result.status == "needs_review" and result.reason == "Two instalments"
    data.manual_groups.append(data.manual_groups[0])
    with pytest.raises(ApiError):
        compare(data)


def test_500_rows_pair_without_dropping_rows_and_501_are_rejected():
    rows = [row(f"P-{i}", str(i), amount="0.10") for i in range(500)]
    assert compare(request(rows, list(reversed(rows)))).summary["matched"] == 500
    with pytest.raises(ValidationError):
        request(rows + [row("extra")])


def test_csv_keeps_unknown_headers_for_mapping_and_row_provenance():
    parsed = inspect(upload(b'Legacy key,Expected Amount,PS Code\r\n"001-A",400.01,00125\r\n'))
    table = parsed.tables[0]
    assert table.suggested_mapping == {"amount": 1, "ps_code": 2}
    assert table.rows[0].cells == ["001-A", "400.01", "00125"]
    assert "row 2" in table.rows[0].location
    assert len(parsed.sha256) == 64
    ragged = inspect(upload(b"Payment ID,Amount,Currency\nP,100\n"))
    assert ragged.tables[0].rows[0].issues
    duplicate = inspect(upload(b"Amount,Amount\n1,2\n"))
    assert "amount" not in duplicate.tables[0].suggested_mapping


def test_csv_boundaries_and_malformed_encoding():
    content = b"Payment ID,Amount\n" + b"P,1\n" * 500
    assert len(inspect(upload(content)).tables[0].rows) == 500
    for bad in (content + b"P,1\n", b'ID,Amount\n"open,1', b"x\x00,y"):
        with pytest.raises(ApiError):
            inspect(upload(bad))


def workbook_bytes(mutate=None):
    book = Workbook()
    sheet = book.active
    sheet.title = "Payroll Export"
    sheet.append(["Payment ID", "Amount", "PS Code"])
    sheet.append(["P-1", 400.01, "00125"])
    if mutate:
        mutate(book, sheet)
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


def test_xlsx_arbitrary_sheet_names_exact_amounts_and_formula_review():
    def mutate(book, sheet):
        sheet.append(["P-2", "=1+1", "00125"])
        extra = book.create_sheet("Another cycle")
        extra.append(["Reference", "Amount"])
        extra.append(["0003", "500.00"])

    result = inspect(upload(workbook_bytes(mutate), "xlsx"))
    assert len(result.tables) == 2
    assert result.tables[0].rows[0].cells == ["P-1", "400.01", "00125"]
    assert result.tables[0].rows[1].cells[1] == ""
    assert result.tables[0].rows[1].issues
    assert result.tables[1].rows[0].location == "Another cycle!row 2"


def test_xlsx_exponent_is_bounded_before_expanding_decimal_text():
    original = zipfile.ZipFile(io.BytesIO(workbook_bytes()))
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for item in original.infolist():
            content = original.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                content = content.replace(b"400.01", b"1e999999")
            archive.writestr(item, content)
    with pytest.raises(ApiError):
        inspect(upload(output.getvalue(), "xlsx"))


@pytest.mark.parametrize("change", ["hidden", "filtered", "merged"])
def test_workbook_hidden_or_filtered_data_cannot_be_silently_omitted(change):
    def mutate(book, sheet):
        if change == "hidden":
            sheet.row_dimensions[2].hidden = True
        elif change == "filtered":
            sheet.auto_filter.ref = "A1:C2"
            sheet.auto_filter.add_filter_column(0, ["P-1"])
        else:
            sheet.merge_cells("A2:B2")

    with pytest.raises(ApiError):
        inspect(upload(workbook_bytes(mutate), "xlsx"))


def test_pdf_tables_receipts_and_unparsed_pages_remain_reviewable():
    tables, warnings = read_pdf_pages(
        [
            "Payment ID    Amount    PS Code\nP-1           400.00    00125\nFooter",
            "Payment ID: P-2\nAmount: 200.00\nPS Code: 00125",
            "",
            "Unreadable table without recognised labels",
        ]
    )
    assert tables[0].rows[0].cells == ["P-1", "400.00", "00125"]
    assert tables[0].rows[1].issues  # footer is retained, not silently discarded
    assert tables[1].suggested_mapping["amount"] == 1
    assert "Page 2" in tables[1].rows[0].location
    assert any("Page 3" in warning for warning in warnings)
    assert any("Page 4" in warning for warning in warnings)


@pytest.mark.skipif(sys.platform != "linux", reason="PDF extraction requires Linux memory limits")
def test_real_pdf_worker_extracts_layout_and_fails_closed_for_scans():
    from tests.test_email_extraction import pdf_bytes

    result = inspect(upload(pdf_bytes(), "pdf"))
    assert result.page_text and result.tables
    scan = inspect(upload(pdf_bytes(blank=True), "pdf"))
    assert scan.tables == [] and any("no embedded text" in warning for warning in scan.warnings)


def test_comparison_api_requires_operations_csrf_and_review(client):
    body = request().model_dump()
    assert client.post("/api/file-comparison/compare", json=body).status_code in {401, 403}
    login(client)
    assert client.post("/api/file-comparison/compare", json=body).status_code == 403
    response = client.post("/api/file-comparison/compare", json=body, headers=csrf_headers(client))
    assert response.status_code == 200
    assert response.json()["summary"]["matched"] == 1
    body["expected"]["reviewed"] = False
    assert (
        client.post(
            "/api/file-comparison/compare", json=body, headers=csrf_headers(client)
        ).status_code
        == 422
    )
    login(client, "admin")
    assert (
        client.post(
            "/api/file-comparison/compare",
            json=request().model_dump(),
            headers=csrf_headers(client),
        ).status_code
        == 403
    )


def test_descriptive_column_present_on_one_side_only_does_not_block_a_match():
    # CView exports names and programs; a Payroll export often has neither.
    result = compare(
        request(expected=[row(name="Alex Tan", program="MBA", employee_id="E-1")], actual=[row()])
    )
    assert result.rows[0].status == "matched"
    assert result.rows[0].fields["name"] == {"expected": ["Alex Tan"], "actual": [""]}


def test_descriptive_value_that_disagrees_still_counts_as_a_difference():
    result = compare(request(expected=[row(name="Alex Tan")], actual=[row(name="Alex Tang")]))
    assert result.rows[0].status == "difference"
    assert "Name differs: expected Alex Tan; actual Alex Tang." in result.rows[0].reasons


def test_attribution_and_basis_fields_stay_mandatory_on_both_sides():
    result = compare(request(actual=[row(ps_code="", chartfield="")]))
    assert result.rows[0].status == "needs_review"
    assert "PS Code is missing on one or both sides." in result.rows[0].reasons
    assert "Chartfield is missing on one or both sides." in result.rows[0].reasons


def test_descriptive_value_missing_on_part_of_a_manual_group_still_needs_review():
    data = request(
        expected=[row("P-1", "e1", name="Alex"), row("P-2", "e2", amount="0.00")],
        actual=[row("Q-1", "a1", name="Alex")],
        manual_groups=[
            ManualGroup(expected_ids=["e1", "e2"], actual_ids=["a1"], reason="Split instalment")
        ],
    )
    group = next(item for item in compare(data).rows if item.method == "manual")
    assert "Name is missing on one or both sides." in group.reasons
