"""Synthetic evidence → suggestions → corrected preview → explicit real Case confirmation."""

import hashlib
import io
import sys
import zipfile
from datetime import date
from uuid import UUID, uuid4

import pytest
from openpyxl import Workbook
from sqlalchemy import select
from test_email_intake import URL, email_bytes, enable, receive

from app.core.errors import ApiError
from app.modules.cases.models import Case
from app.modules.email_intake import service
from app.modules.email_intake.extraction import extract_part
from app.modules.email_intake.models import EmailIntakePart, EmailIntakePreview
from app.modules.imports.models import CaseImportBatch, CaseImportRow
from app.modules.payments.models import ActualPayment

REQUEST = """Record type: payment request
Payment Reference: Req-Body.a
Title: Synthetic teaching obligation
Description: Request only; payment has not occurred
SOW Reference: SOW-Shared
Approved Hours: 20
Agreed Rate: 100.10
Work Start Date: 03/04/2026
Work End Date: 30/04/2026
Chartfield: CF-A
"""


@pytest.fixture
def receiver(runtime, client):
    enable(runtime["app"].state.settings, runtime)
    return client


def received_extraction(receiver, ops_a, *, body=REQUEST, attachments=None, key="extraction-1"):
    raw = email_bytes(attachments, body=body)
    receipt = receive(receiver, raw, key)
    assert receipt.status_code == 202, receipt.text
    message_id = receipt.json()["message_id"]
    response = ops_a.get(f"{URL}/{message_id}/extraction")
    assert response.status_code == 200, response.text
    return response.json(), raw


def preview_input(extracted, candidate=None, values=None):
    candidate = candidate or extracted["candidates"][0]
    return {
        "source_sha256": extracted["source_sha256"],
        "extraction_version": extracted["extraction_version"],
        "rows": [
            {
                "candidate_id": candidate["id"],
                "classification": "expected_request",
                "values": values
                or {**candidate["proposed_case_values"], "work_start_date": "2026-04-03"},
            }
        ],
        "review_note": "Checked the request classification and resolved the date with the sender.",
    }


def confirm(ops_a, batch):
    response = ops_a.post(
        f"/api/case-imports/{batch['id']}/confirm",
        json={
            "preview_version": batch["preview_version"],
            "excluded_row_ids": [],
            "group_choices": [],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["result"]


def test_body_suggestions_corrected_preview_confirm_and_retained_evidence(
    receiver,
    ops_a,
    runtime,
    count_rows,
):
    extracted, raw = received_extraction(receiver, ops_a)
    candidate = extracted["candidates"][0]
    assert candidate["classification"] == "expected_request"
    assert candidate["fields"]["payment_reference"][0]["raw"] == "Req-Body.a"
    assert candidate["fields"]["payment_reference"][0]["suggested"] == "Req-Body.a"
    start = candidate["fields"]["work_start_date"][0]
    assert start["suggested"] is None
    assert start["alternatives"] == ["2026-04-03", "2026-03-04"]
    assert start["source"]["line"] == 8 and start["source"]["snippet"].endswith("03/04/2026")
    assert candidate["fields"]["work_end_date"][0]["suggested"] == "2026-04-30"
    assert count_rows(Case) == count_rows(CaseImportBatch) == count_rows(ActualPayment) == 0
    endpoint = f"{URL}/{extracted['message_id']}/candidate-previews"
    response = ops_a.post(endpoint, json=preview_input(extracted))
    assert response.status_code == 201, response.text
    result = response.json()
    batch = result["batch"]
    assert batch["file_format"] == "email" and batch["counts"]["ready"] == 1
    row = batch["rows"][0]
    assert row["values"]["payment_reference"] == "Req-Body.a"  # letter case kept (03, R05)
    assert row["values"]["work_start_date"] == "2026-04-03"
    assert not any("upper case" in issue for issue in result["issues"])
    assert candidate["id"] in row["cell_refs"]["payment_reference"]
    assert count_rows(Case) == count_rows(ActualPayment) == 0
    confirmed = confirm(ops_a, batch)
    case = ops_a.get(f"/api/cases/{confirmed['cases'][0]['case_id']}").json()
    assert case["stage"] == "Requested" and case["source"] == "email_import"
    assert count_rows(ActualPayment) == 0
    assert ops_a.get(f"{URL}/{extracted['message_id']}/original").content == raw
    with runtime["factory"]() as db:
        provenance = db.get(EmailIntakePreview, UUID(batch["id"]))
        assert b"2026-04-03" in provenance.reviewed_content
        assert "reviewed classification: expected_request" in provenance.review_note
        assert db.scalar(select(CaseImportRow)).cell_refs == row["cell_refs"]


def test_actual_rows_are_distinct_from_requests_and_money_never_creates_paid(
    receiver,
    ops_a,
    count_rows,
):
    csv = (
        b"Record type,Transaction ID,Actual Amount,Currency,Payment Date,Payment Reference\n"
        b"actual payment,Txn.a,0.10,AUD,30/10/2026,Req.a\n"
        b"actual payment,Txn.b,0.10,AUD,30/10/2026,Req.b\n"
    )
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        body="Supporting correspondence only.",
        attachments=[("actuals.csv", csv, "text/csv")],
    )
    actuals = [c for c in extracted["candidates"] if c["classification"] == "actual_payment"]
    assert len(actuals) == 2 and len({c["id"] for c in actuals}) == 2
    assert actuals[0]["fields"]["actual_amount"][0]["suggested"] == "0.10"
    assert actuals[0]["fields"]["source_transaction_id"][0]["suggested"] == "Txn.a"
    assert actuals[1]["fields"]["actual_amount"][0]["source"]["row"] == 3
    payload = preview_input(extracted, actuals[0], values={"payment_reference": "Req.a"})
    payload["rows"][0]["classification"] = "actual_payment"
    assert (
        ops_a.post(f"{URL}/{extracted['message_id']}/candidate-previews", json=payload).status_code
        == 422
    )
    assert count_rows(Case) == count_rows(ActualPayment) == 0


def create_case(ops_a, **values):
    response = ops_a.post(
        "/api/cases",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "subject": "Synthetic recipient name",
            "description": "Synthetic payment obligation",
            "business_reference": "SOW-Shared",
            "chartfield": "CF-A",
            "work_start_date": "2026-04-03",
            "work_end_date": "2026-04-30",
            **values,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_matching_keeps_identifier_types_distinct_and_exposes_project_conflict(receiver, ops_a):
    extracted, _ = received_extraction(receiver, ops_a)
    response = ops_a.post(
        f"{URL}/{extracted['message_id']}/candidate-previews",
        json=preview_input(extracted),
    )
    created = confirm(ops_a, response.json()["batch"])["cases"][0]
    bodies = [
        ("Payment Reference: REQ-BODY.A\nChartfield: CF-B", "identity_conflict"),
        (f"Payment Reference: {created['payment_id']}", "no_match"),
        (f"Internal Payment ID: {created['payment_id']}", "unique_candidate"),
        ("Payment Reference: Req-Body.a", "unique_candidate"),
        ("Payment Reference: REQ-BODY.A", "identity_conflict"),  # case-only variant
    ]
    for index, (body, expected) in enumerate(bodies):
        found, _ = received_extraction(receiver, ops_a, body=body, key=f"match-{index}")
        candidate = found["candidates"][0]
        assert candidate["match_status"] == expected
        if expected == "identity_conflict":
            assert candidate["matches"][0]["case_id"] == created["case_id"]
            conflicts = candidate["matches"][0]["conflicts"]
            expected_text = "chartfield" if "Chartfield" in body else "only by letter case"
            assert any(expected_text in reason for reason in conflicts)


def test_name_amount_sow_or_period_alone_never_match_and_composites_keep_all_candidates(
    receiver,
    ops_a,
):
    first, second = create_case(ops_a), create_case(ops_a, chartfield="CF-B")
    bodies = [
        "Name: Synthetic recipient name\nAmount: 100.00",
        "SOW Reference: SOW-Shared",
        "Work Start Date: 2026-04-03\nWork End Date: 2026-04-30",
    ]
    for index, body in enumerate(bodies):
        extracted, _ = received_extraction(receiver, ops_a, body=body, key=f"weak-{index}")
        assert extracted["candidates"][0]["matches"] == []
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        key="composite",
        body="SOW Reference: SOW-Shared\nWork Start Date: 2026-04-03\nWork End Date: 2026-04-30",
    )
    candidate = extracted["candidates"][0]
    assert candidate["match_status"] == "candidates"
    assert {m["case_id"] for m in candidate["matches"]} == {first["id"], second["id"]}


def test_repeated_fields_precision_negative_and_date_ambiguity_are_preserved(receiver, ops_a):
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        body="""Record type: actual payment
Actual Amount: 100.001
Actual Amount: -20.00
Payment Date: 10/11/2026
Currency: $
Reference: Abc.123
""",
    )
    fields = extracted["candidates"][0]["fields"]
    assert len(fields["actual_amount"]) == 2
    assert fields["actual_amount"][0]["raw"] == "100.001"
    assert fields["actual_amount"][0]["suggested"] is None
    assert fields["actual_amount"][1]["suggested"] == "-20.00"
    assert any("refund" in issue for issue in fields["actual_amount"][1]["issues"])
    assert fields["payment_date"][0]["alternatives"] == ["2026-11-10", "2026-10-11"]
    assert fields["currency"][0]["suggested"] is None
    assert "payment_reference" not in fields and fields["unclassified_reference"][0]["issues"]


def test_hours_and_rates_keep_exact_values_for_real_import_validation(receiver, ops_a, count_rows):
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        body=REQUEST.replace("Hours: 20", "Hours: 0.125").replace("Rate: 100.10", "Rate: 100.1234"),
    )
    candidate = extracted["candidates"][0]
    assert candidate["fields"]["approved_hours"][0]["suggested"] == "0.125"
    assert candidate["fields"]["agreed_rate"][0]["suggested"] == "100.1234"
    assert candidate["fields"]["approved_hours"][0]["issues"]
    response = ops_a.post(
        f"{URL}/{extracted['message_id']}/candidate-previews",
        json=preview_input(extracted),
    )
    assert response.status_code == 201, response.text
    row = response.json()["batch"]["rows"][0]
    assert row["status"] == "invalid"
    assert row["original"]["approved_hours"] == "0.125"
    assert {"approved_hours", "agreed_rate"} <= row["errors"].keys()
    assert count_rows(Case) == 0


def workbook_bytes(*, formula=False, hidden=False):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Payment evidence"
    sheet.append(["Record type", "Transaction ID", "Actual Amount", "Payment Date", "Currency"])
    sheet.append(
        ["actual payment", "XLSX-txn", "=1+1" if formula else 0.1, date(2026, 10, 30), "AUD"]
    )
    if hidden:
        sheet.row_dimensions[2].hidden = True
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def test_xlsx_money_checks_the_stored_decimal_before_binary_float_conversion(receiver, ops_a):
    original = workbook_bytes()
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(output, "w") as target:
        for entry in source.infolist():
            content = source.read(entry)
            if entry.filename == "xl/worksheets/sheet1.xml":
                assert b"<v>0.1</v>" in content
                content = content.replace(b"<v>0.1</v>", b"<v>0.10000000000000001</v>")
            target.writestr(entry, content)
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        body="Attachment for review.",
        attachments=[
            (
                "source.xlsx",
                output.getvalue(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        ],
    )
    field = extracted["candidates"][-1]["fields"]["actual_amount"][0]
    assert field["raw"] == "0.10000000000000001"
    assert field["suggested"] is None and field["issues"]


@pytest.mark.parametrize("formula,hidden", [(False, False), (True, False), (False, True)])
def test_xlsx_retains_cell_provenance_and_never_evaluates_formula_or_hidden_data(
    receiver,
    ops_a,
    formula,
    hidden,
):
    extracted, _ = received_extraction(
        receiver,
        ops_a,
        body="See supporting attachment.",
        attachments=[
            (
                "source.xlsx",
                workbook_bytes(formula=formula, hidden=hidden),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ),
        ],
    )
    candidate = extracted["candidates"][-1]
    if hidden:
        assert candidate["fields"] == {} and any("failed" in issue for issue in candidate["issues"])
        return
    amount = candidate["fields"]["actual_amount"][0]
    assert amount["source"]["cell"] == "Payment evidence!C2"
    assert amount["suggested"] == (None if formula else "0.1")
    if formula:
        assert amount["raw"] == "=1+1" and amount["issues"]
    assert candidate["fields"]["payment_date"][0]["suggested"] == "2026-10-30"


def synthetic_part(text, kind="pdf_text"):
    content = text.encode()
    return EmailIntakePart(
        id=uuid4(),
        message_id=uuid4(),
        position=1,
        filename="synthetic.pdf",
        media_type="application/pdf",
        sha256=hashlib.sha256(content).hexdigest(),
        size_bytes=len(content),
        content=content,
        review_kind=kind,
        text=text,
        issues=[],
    )


def test_pdf_pages_and_explicit_tables_preserve_independent_candidates():
    part = synthetic_part(
        "Payment Reference: PDF-A\nTitle: Request A\nDescription: Synthetic request\f"
        "Payment Reference | Title | Description\nPDF-B | Request B | Synthetic request\n"
        "Payment Reference: PDF-C\nTitle: Request C\nDescription: Synthetic request\f"
    )
    candidates = extract_part(part)
    assert len(candidates) == 3 and len({candidate.id for candidate in candidates}) == 3
    assert candidates[0].fields["payment_reference"][0].source.page == 1
    assert candidates[1].fields["payment_reference"][0].source.page == 2
    assert candidates[1].fields["payment_reference"][0].source.row == 2
    assert candidates[2].fields["payment_reference"][0].suggested == "PDF-C"


def pdf_bytes(*, blank=False):
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    if not blank:
        font = DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject(
                    {NameObject("/F1"): writer._add_object(font)}
                ),
            }
        )
        stream = DecodedStreamObject()
        stream.set_data(
            b"BT /F1 12 Tf 20 700 Td (Payment Reference: PDF-A) Tj "
            b"0 -20 Td (Title: Synthetic PDF) Tj 0 -20 Td (Description: Request only) Tj ET"
        )
        page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def test_pdf_receipt_keeps_scan_manual_and_reports_platform_extraction_truthfully(receiver, ops_a):
    extracted, raw = received_extraction(
        receiver,
        ops_a,
        body="",
        attachments=[
            ("digital.pdf", pdf_bytes(), "application/pdf"),
            ("scan.pdf", pdf_bytes(blank=True), "application/pdf"),
        ],
    )
    source = ops_a.get(f"{URL}/{extracted['message_id']}").json()
    digital = next(part for part in source["parts"] if part["filename"] == "digital.pdf")
    scan = next(part for part in source["parts"] if part["filename"] == "scan.pdf")
    assert scan["review_kind"] == "manual_review" and scan["issues"]
    assert next(c for c in extracted["candidates"] if c["part_id"] == scan["id"])["fields"] == {}
    if sys.platform == "linux":
        candidate = next(c for c in extracted["candidates"] if c["part_id"] == digital["id"])
        assert candidate["fields"]["payment_reference"][0]["source"]["page"] == 1
    else:
        assert digital["review_kind"] == "manual_review" and digital["issues"]
    assert ops_a.get(f"{URL}/{extracted['message_id']}/original").content == raw


def test_extraction_and_preview_use_existing_auth_scope_csrf_and_source_version(
    receiver,
    ops_a,
    foreign_ops,
    admin,
    count_rows,
):
    extracted, _ = received_extraction(receiver, ops_a)
    base = f"{URL}/{extracted['message_id']}"
    payload = preview_input(extracted)
    assert foreign_ops.get(base + "/extraction").status_code == 404
    assert admin.get(base + "/extraction").status_code == 403
    assert foreign_ops.post(base + "/candidate-previews", json=payload).status_code == 404
    assert ops_a.client.post(base + "/candidate-previews", json=payload).status_code == 403
    assert (
        ops_a.post(
            base + "/candidate-previews", json={**payload, "source_sha256": "0" * 64}
        ).status_code
        == 409
    )
    assert (
        ops_a.post(
            base + "/candidate-previews", json={**payload, "extraction_version": "stale"}
        ).status_code
        == 409
    )
    payload["rows"][0]["values"]["stage"] = "Paid"
    assert ops_a.post(base + "/candidate-previews", json=payload).status_code == 422
    assert count_rows(CaseImportBatch) == count_rows(Case) == 0


def test_candidate_preview_and_provenance_roll_back_together(
    receiver, ops_a, count_rows, monkeypatch
):
    extracted, _ = received_extraction(receiver, ops_a)

    def unavailable(*args, **kwargs):
        raise ApiError(503, "UNAVAILABLE", "Retry later.")

    monkeypatch.setattr(service.audit, "append_event", unavailable)
    response = ops_a.post(
        f"{URL}/{extracted['message_id']}/candidate-previews",
        json=preview_input(extracted),
    )
    assert response.status_code == 503
    assert count_rows(CaseImportBatch) == count_rows(EmailIntakePreview) == count_rows(Case) == 0
