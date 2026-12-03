"""Phase 3 package 03, R02, R04, R05, R14 / A01, A03, A11: actual-payment evidence intake.

Rows are interpreted exactly and classified against existing evidence before any
payment is recorded. A renamed or re-sent file, or a repeat with reordered rows,
reuses the existing payment. The same source identity with changed content is a
source conflict. Similar values without a reliable identity are only a possible
duplicate that a person must decide. Two real equal payments stay distinct.
"""

import base64
import io
import zipfile
from uuid import UUID, uuid4

import pytest
from case_helpers import MINIMAL, create
from openpyxl import Workbook
from sqlalchemy import func, select
from test_actual_payment_imports_api import payload
from test_allocation_foundations import content as allocation_content
from test_allocation_foundations import draft as allocation_draft
from test_allocation_foundations import submit as allocation_submit
from test_case_import_canonical import _record_import
from test_email_extraction import received_extraction
from test_email_extraction import receiver as receiver  # noqa: F401

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.imports import template as case_template
from app.modules.payments.models import ActualPayment, ActualPaymentImportRow
from app.security.principal import Principal

URL = "/api/payment-intake"
HEADER = "Transaction ID,Payment Reference,Employee zID,Amount,Currency,Payment Date,Chartfield"


def csv_bytes(*lines, header=HEADER) -> bytes:
    return ("\n".join([header, *lines]) + "\n").encode()


def preview(api, data: bytes, *, name="payroll-october.csv", file_format="csv", **context):
    body = {
        "source_name": "Synthetic payroll",
        "source_context": "Above EA ledger",
        "source_kind": "synthetic",
        "amount_basis": "above_ea_supplement",
        "coverage_status": "partial",
        "file_name": name,
        "file_format": file_format,
        "content_base64": base64.b64encode(data).decode(),
        **context,
    }
    return api.post(f"{URL}/previews", json=body)


def ok(response, status=201):
    assert response.status_code == status, response.text
    return response.json()


def confirm(api, batch, rows=None, keep=()):
    selected = (
        rows
        if rows is not None
        else [r["row_id"] for r in batch["rows"] if r["selected_by_default"]]
    )
    return api.post(
        f"{URL}/{batch['id']}/confirm",
        json={"selected_row_ids": selected, "keep_separate_row_ids": list(keep)},
    )


def statuses(batch):
    return [row["status"] for row in batch["rows"]]


def payments(runtime):
    with runtime["factory"]() as db:
        return db.scalar(select(func.count()).select_from(ActualPayment))


ROWS = (
    "TX-1,Ref-a/1, Z1234567 ,1200.00,AUD,05/10/2026,CF-A",
    "TX-2,,z7654321,800,aud,2026-10-05,CF-B",
)


def test_preview_interprets_rows_exactly_and_creates_nothing(ops_a, runtime):
    batch = ok(preview(ops_a, csv_bytes(*ROWS)))
    assert (batch["status"], batch["file_format"], batch["row_count"]) == ("previewed", "csv", 2)
    first, second = batch["rows"]
    assert first["values"]["payment_reference"] == "Ref-a/1"  # case and punctuation kept
    assert first["values"]["recipient_zid"] == "z1234567"
    assert first["values"]["payment_date"] == "2026-10-05"
    assert {"field": "payment_date", "reason": "Read as DD/MM/YYYY: 05 Oct 2026."} in first[
        "normalizations"
    ]
    assert (second["values"]["amount"], second["values"]["currency"]) == ("800", "AUD")
    assert first["external_row_id"] == "TX-1" and first["reliable_identity"] is True
    assert statuses(batch) == ["new", "new"]
    assert all(row["selected_by_default"] for row in batch["rows"])
    assert payments(runtime) == 0
    assert ok(ops_a.get(f"{URL}/{batch['id']}"), 200) == batch


def test_confirm_records_evidence_and_is_idempotent(ops_a, runtime):
    batch = ok(preview(ops_a, csv_bytes(*ROWS)))
    done = ok(confirm(ops_a, batch), 200)
    assert done["status"] == "confirmed" and done["import_id"]
    assert [row["decision"] for row in done["rows"]] == ["imported", "imported"]
    assert payments(runtime) == 2

    with runtime["factory"]() as db:
        payment = db.get(ActualPayment, UUID(done["rows"][0]["actual_payment_id"]))
        assert payment.source_reference == "Above EA ledger"  # not the file name
        assert payment.payment_reference == "Ref-a/1"
        assert payment.source_payload["business"]["recipient_zid"] == "z1234567"
        assert payment.source_payload["payment_date"] == "2026-10-05"
    assert ok(confirm(ops_a, batch), 200) == done  # same choices: same result
    changed = confirm(ops_a, batch, rows=[batch["rows"][0]["row_id"]])
    assert (changed.status_code, changed.json()["error"]["code"]) == (
        409,
        "PAYMENT_PREVIEW_CONFIRMED",
    )
    assert payments(runtime) == 2


@pytest.mark.parametrize("file_format", ["csv", "xlsx"])
def test_payment_file_allows_500_rows_but_rejects_501(ops_a, file_format):
    def data(count):
        rows = [[f"BULK-{i}", str(i + 1), "AUD", "2026-10-05"] for i in range(count)]
        headers = ["Transaction ID", "Amount", "Currency", "Payment Date"]
        if file_format == "csv":
            return csv_bytes(*(",".join(row) for row in rows), header=",".join(headers))
        book = Workbook()
        sheet = book.active
        sheet.title = "Payments"
        sheet.append(headers)
        for row in rows:
            sheet.append(row)
        output = io.BytesIO()
        book.save(output)
        return output.getvalue()

    batch = ok(preview(ops_a, data(500), name=f"bulk.{file_format}", file_format=file_format))
    assert batch["row_count"] == 500
    too_large = preview(ops_a, data(501), name=f"bulk.{file_format}", file_format=file_format)
    assert too_large.status_code == 413


def test_ps_code_added_to_an_older_delivery_is_a_reviewable_conflict(ops_a):
    batch = ok(preview(ops_a, csv_bytes(*ROWS)))
    ok(confirm(ops_a, batch), 200)
    with_code = ok(preview(ops_a, csv_bytes(ROWS[0] + ",PS76710", header=HEADER + ",PS Code")))
    assert with_code["rows"][0]["status"] == "source_conflict"


@pytest.mark.parametrize(
    "lines",
    [ROWS, tuple(reversed(ROWS))],
    ids=["renamed", "renamed_and_reordered"],
)
def test_repeat_with_reliable_ids_reuses_existing_payments(ops_a, runtime, lines):
    ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(*ROWS)))), 200)
    again = ok(preview(ops_a, csv_bytes(*lines), name="copy of payroll (2).csv"))
    assert statuses(again) == ["repeat", "repeat"]
    assert all(row["match_payment_id"] for row in again["rows"])
    done = ok(confirm(ops_a, again), 200)
    assert [row["decision"] for row in done["rows"]] == ["duplicate", "duplicate"]
    assert payments(runtime) == 2  # no money added
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(ActualPaymentImportRow)) == 4


def test_renamed_file_without_ids_is_recognised_by_its_exact_bytes(ops_a, runtime):
    data = csv_bytes(",REF-1,z1234567,300.00,AUD,2026-10-05,CF-A", header=HEADER)
    first = ok(preview(ops_a, data))
    assert first["rows"][0]["reliable_identity"] is False
    ok(confirm(ops_a, first), 200)
    again = ok(preview(ops_a, data, name="renamed.csv"))
    assert statuses(again) == ["repeat"]
    assert payments(runtime) == 1


def test_changed_content_under_the_same_identity_is_a_source_conflict(ops_a, runtime):
    ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(*ROWS)))), 200)
    changed = ok(preview(ops_a, csv_bytes("TX-1,Ref-a/1,z1234567,1250.00,AUD,2026-10-05,CF-A")))
    [row] = changed["rows"]
    assert (row["status"], row["selected_by_default"], row["selectable"]) == (
        "source_conflict",
        False,
        True,
    )
    done = ok(confirm(ops_a, changed, rows=[row["row_id"]]), 200)
    assert done["rows"][0]["decision"] == "conflict"
    assert payments(runtime) == 2  # retained as a new version of the same payment
    actor = Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"}))
    with runtime["factory"]() as db:
        snapshot = store.read_snapshot(db, actor, UUID(row["match_payment_id"]))
    assert "source_conflict" in snapshot.source.issues and not snapshot.source.usable


def test_two_real_equal_payments_stay_distinct(ops_a, runtime):
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                "TX-7,,z1234567,500.00,AUD,2026-10-05,CF-A",
                "TX-8,,z1234567,500.00,AUD,2026-10-05,CF-A",
            ),
        )
    )
    assert statuses(batch) == ["new", "new"]
    ok(confirm(ops_a, batch), 200)
    assert payments(runtime) == 2


def test_similar_evidence_without_ids_needs_an_explicit_decision(ops_a, runtime):
    earlier = ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(*ROWS)))), 200)
    other = ok(
        preview(
            ops_a,
            csv_bytes(
                ",,z1234567,1200,AUD,2026-10-05,CF-A",  # like TX-1, no reliable identity
                ",,z1234567,1200,AUD,2026-10-05,CF-A",  # and like the row above
            ),
            name="bank-statement.csv",
        )
    )
    first, second = other["rows"]
    assert statuses(other) == ["possible_duplicate", "possible_duplicate"]
    assert first["requires_decision"] and not first["selected_by_default"]
    assert first["similar_payment_ids"] == [earlier["rows"][0]["actual_payment_id"]]
    assert second["similar_row_numbers"] == [first["row_number"]]
    refused = confirm(ops_a, other, rows=[first["row_id"]])
    assert refused.json()["error"]["code"] == "PAYMENT_DUPLICATE_DECISION_REQUIRED"
    assert payments(runtime) == 2
    kept = ok(confirm(ops_a, other, rows=[first["row_id"]], keep=[first["row_id"]]), 200)
    assert kept["rows"][0]["decision"] == "keep_separate"
    assert payments(runtime) == 3


@pytest.mark.parametrize(
    "line, field, message",
    [
        ("TX-9,,z1234567,10.005,AUD,2026-10-05,", "amount", "decimal places"),
        ("TX-9,,z1234567,1e3,AUD,2026-10-05,", "amount", "plain decimal"),
        ("TX-9,,z1234567,10,,2026-10-05,", "currency", "never inferred"),
        ("TX-9,,z1234567,10,AUD,13/13/2026,", "payment_date", "does not exist"),
        ("TX-9,,1234567,10,AUD,2026-10-05,", "recipient_zid", "zID"),
        ("TX-9,,z1234567,,AUD,2026-10-05,", "amount", "Enter the Amount"),
    ],
)
def test_unreadable_values_are_row_errors_never_guesses(ops_a, line, field, message):
    [row] = ok(preview(ops_a, csv_bytes(line)))["rows"]
    assert (row["status"], row["selectable"]) == ("invalid", False)
    assert message in row["errors"][field]


def test_batch_currency_fills_a_blank_and_refunds_are_retained_for_review(ops_a):
    batch = ok(
        preview(
            ops_a,
            csv_bytes("TX-1,,z1234567,10,,2026-10-05,", "TX-2,,z1234567,-10.00,AUD,2026-10-06,"),
            currency="aud",
        )
    )
    first, refund = batch["rows"]
    assert first["values"]["currency"] == "AUD"
    assert refund["status"] == "new" and refund["issues"]
    assert "refund or reversal" in refund["issues"][0]
    assert refund["selected_by_default"] is False  # retained, not silently allocated


def test_repeated_transaction_id_in_one_file_is_an_error(ops_a):
    batch = ok(preview(ops_a, csv_bytes(*ROWS, "TX-1,,z1234567,5,AUD,2026-10-05,")))
    assert statuses(batch) == ["new", "new", "invalid"]
    assert "appears more than once" in batch["rows"][2]["errors"]["transaction_id"]


def test_case_suggestions_use_explicit_identifiers_and_show_conflicts(ops_a, runtime):
    imported = _record_import(
        runtime,
        ops_a,
        case_template.canonical_payload(
            {
                "payment_reference": "Ref-a/1",
                "subject": "S",
                "description": "D",
                "chartfield": "CF-Z",
            }
        ),
    )
    other = create(ops_a, MINIMAL).json()
    batch = ok(
        preview(
            ops_a,
            csv_bytes(
                "TX-1,Ref-a/1,z1234567,1,AUD,2026-10-05,CF-Z",
                "TX-2,REF-A/1,z1234567,1,AUD,2026-10-05,",
                "TX-3,,z1234567,1,AUD,2026-10-05,",
                "TX-4,Ref-a/1,z1234567,1,AUD,2026-10-05,CF-A",
            ),
            name="matches.csv",
        )
    )
    exact, variant, nothing, project = batch["rows"]
    assert exact["case_matches"] == [
        {
            "case_id": imported["id"],
            "payment_id": imported["payment_id"],
            "evidence": ["Exact external Payment Reference: Ref-a/1"],
            "conflicts": [],
        }
    ]
    assert "only by letter case" in variant["case_matches"][0]["conflicts"][0]
    assert nothing["case_matches"] == []  # a person or amount alone identifies nothing
    assert any("chartfield" in text for text in project["case_matches"][0]["conflicts"])
    labelled = ok(
        preview(
            ops_a,
            csv_bytes(
                f"TX-5,Ref-a/1,z1234567,1,AUD,2026-10-05,,{other['payment_id']}",
                header=HEADER + ",Internal Payment ID",
            ),
            name="both.csv",
        )
    )
    matches = labelled["rows"][0]["case_matches"]
    assert {m["case_id"] for m in matches} == {imported["id"], other["id"]}
    assert all("different Cases" in m["conflicts"][-1] for m in matches)


def test_confirmation_refuses_a_preview_overtaken_by_newer_evidence(ops_a, ops_b, runtime):
    early = ok(preview(ops_a, csv_bytes(ROWS[0])))
    ok(confirm(ops_b, ok(preview(ops_b, csv_bytes(ROWS[0]), name="other.csv"))), 200)
    stale = confirm(ops_a, early)
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "PAYMENT_PREVIEW_STALE")
    assert payments(runtime) == 1


def test_team_and_role_boundaries(ops_a, admin, foreign_ops):
    batch = ok(preview(ops_a, csv_bytes(*ROWS)))
    assert foreign_ops.get(f"{URL}/{batch['id']}").status_code == 404
    assert confirm(foreign_ops, batch).status_code == 404
    assert preview(admin, csv_bytes(*ROWS)).status_code == 403


def test_file_problems_are_reported_without_creating_anything(ops_a, runtime):
    missing = preview(ops_a, b"Transaction ID,Currency\nTX-1,AUD\n")
    assert (missing.status_code, missing.json()["error"]["code"]) == (422, "PAYMENT_FILE_INVALID")
    assert "columns.amount" in missing.json()["error"]["fields"]
    assert preview(ops_a, b"Amount\n", name="empty.csv").status_code == 422
    assert payments(runtime) == 0


def test_xlsx_payments_sheet(ops_a):
    wb = Workbook()
    sheet = wb.active
    assert sheet is not None
    sheet.title = "Payments"
    sheet.append(["Transaction ID", "Amount", "Currency", "Payment Date", "Employee zID"])
    sheet.append(["TX-X1", 1200.5, "AUD", "2026-10-05", "z1234567"])
    out = io.BytesIO()
    wb.save(out)
    [row] = ok(preview(ops_a, out.getvalue(), name="payroll.xlsx", file_format="xlsx"))["rows"]
    assert (row["status"], row["values"]["amount"], row["location"]) == (
        "new",
        "1200.5",
        "Payments row 2",
    )


def test_confirmed_evidence_is_usable_by_the_allocation_ledger(ops_a, runtime):
    done = ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(*ROWS)))), 200)
    actor = Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"}))
    with runtime["factory"]() as db:
        snapshot = store.read_snapshot(db, actor, UUID(done["rows"][0]["actual_payment_id"]))
    assert snapshot.source.usable and snapshot.remaining == 1200


PAYMENT_EMAIL = """Record type: actual payment
Transaction ID: EM-1
Payment Reference: Ref-mail-1
Employee zID: z1234567
Actual Amount: 450.00
Currency: AUD
Payment Date: 2026-10-05
"""


def email_preview(api, extracted, candidate, values, **context):
    body = {
        "source_name": "Synthetic payroll",
        "source_context": "Remittance emails",
        "source_kind": "synthetic",
        "amount_basis": "above_ea_supplement",
        "coverage_status": "unknown",
        "source_sha256": extracted["source_sha256"],
        "extraction_version": extracted["extraction_version"],
        "rows": [{"candidate_id": candidate["id"], "values": values}],
        "review_note": "Checked against the retained remittance.",
        **context,
    }
    return api.post(f"/api/payment-intake/email/{extracted['message_id']}/previews", json=body)


def test_email_payment_candidates_reach_the_same_preview(receiver, ops_a, runtime):  # noqa: F811
    extracted, _ = received_extraction(receiver, ops_a, body=PAYMENT_EMAIL, key="payment-1")
    [candidate] = extracted["candidates"]
    assert candidate["classification"] == "actual_payment"
    values = {
        "transaction_id": "EM-1",
        "payment_reference": "Ref-mail-1",
        "recipient_zid": "z1234567",
        "amount": "450.00",
        "currency": "AUD",
        "payment_date": "2026-10-05",
    }
    batch = ok(email_preview(ops_a, extracted, candidate, values))
    [row] = batch["rows"]
    assert (batch["file_format"], row["status"], row["external_row_id"]) == (
        "email",
        "new",
        "EM-1",
    )
    assert row["provenance"]["candidate_id"] == candidate["id"]
    assert payments(runtime) == 0
    ok(confirm(ops_a, batch), 200)
    assert payments(runtime) == 1


def test_a_request_is_never_previewed_as_payment_evidence(receiver, ops_a):  # noqa: F811
    extracted, _ = received_extraction(receiver, ops_a, key="request-1")
    [candidate] = extracted["candidates"]
    assert candidate["classification"] == "expected_request"
    refused = email_preview(
        ops_a,
        extracted,
        candidate,
        {"amount": "1", "currency": "AUD", "payment_date": "2026-10-05"},
    )
    assert (refused.status_code, refused.json()["error"]["code"]) == (
        422,
        "CANDIDATE_NOT_PAYMENT_EVIDENCE",
    )


def test_template_download(ops_a):
    response = ops_a.get(f"{URL}/template.csv")
    assert response.status_code == 200
    assert response.text.startswith("Transaction ID,Payment Reference,Internal Payment ID")


# ---------------- review of 5059506 ----------------


def test_a_transaction_recorded_by_the_legacy_import_is_a_repeat(ops_a, runtime):
    """The intake key is the plain Transaction ID, as in /api/actual-payment-imports."""
    legacy = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": str(uuid4())},
        json=payload(row_id="TX-1"),
    )
    assert legacy.status_code == 201, legacy.text
    batch = ok(
        preview(
            ops_a,
            csv_bytes("TX-1,PAY-TEST-001,,100.00,AUD,2026-10-20,"),
            source_name="synthetic-payments-v1",
            source_context="demo-cycle-2026-10",
        )
    )
    [row] = batch["rows"]
    assert row["status"] == "repeat", row
    assert row["match_payment_id"] == legacy.json()["rows"][0]["actual_payment"]["id"]
    ok(confirm(ops_a, batch), 200)
    assert payments(runtime) == 1


def _xlsx_with_amount_literal(literal: str) -> bytes:
    wb = Workbook()
    sheet = wb.active
    assert sheet is not None
    sheet.title = "Payments"
    sheet.append(["Transaction ID", "Amount", "Currency", "Payment Date"])
    sheet.append(["TX-X2", 12345.25, "AUD", "2026-10-05"])
    out = io.BytesIO()
    wb.save(out)
    source = zipfile.ZipFile(io.BytesIO(out.getvalue()))
    patched = io.BytesIO()
    with zipfile.ZipFile(patched, "w", zipfile.ZIP_DEFLATED) as target:
        for item in source.infolist():
            data = source.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                assert b"<v>12345.25</v>" in data
                data = data.replace(b"<v>12345.25</v>", f"<v>{literal}</v>".encode())
            target.writestr(item, data)
    return patched.getvalue()


@pytest.mark.parametrize(
    "literal, amount, error",
    [
        ("0.10000000000000001", None, "decimal places"),  # a float would read 0.1
        ("9999999999999999.99", "9999999999999999.99", None),  # a float would read 1e16
        ("1200.5", "1200.5", None),
    ],
)
def test_xlsx_amounts_use_the_stored_decimal_text(ops_a, literal, amount, error):
    data = _xlsx_with_amount_literal(literal)
    [row] = ok(preview(ops_a, data, name="payroll.xlsx", file_format="xlsx"))["rows"]
    if error:
        assert row["status"] == "invalid"
        assert error in row["errors"]["amount"], row
    else:
        assert (row["status"], row["values"]["amount"]) == ("new", amount)


def test_an_attribution_only_change_blocks_allocation(ops_a, runtime):
    """A changed zID or Chartfield under the same Transaction ID is a source conflict
    the allocation ledger sees too, so a draft built on the old evidence is refused."""
    first = ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(ROWS[0])))), 200)
    payment_id = UUID(first["rows"][0]["actual_payment_id"])
    case_id = create(ops_a, MINIMAL).json()["id"]
    actor = Principal(runtime["users"]["ops-a"], runtime["team_id"], frozenset({"operations"}))
    with runtime["factory"]() as db:
        before = store.read_snapshot(db, actor, payment_id).source
    assert before.usable
    old_draft = allocation_draft(
        runtime, actor, allocation_content(runtime, actor, payment_id, {case_id: "1200.00"})
    )
    changed = ok(preview(ops_a, csv_bytes("TX-1,Ref-a/1,z1234567,1200.00,AUD,2026-10-05,CF-Z")))
    [row] = changed["rows"]
    assert row["status"] == "source_conflict"
    ok(confirm(ops_a, changed, rows=[row["row_id"]]), 200)
    with runtime["factory"]() as db:
        after = store.read_snapshot(db, actor, payment_id).source
    assert after.semantic_token != before.semantic_token
    assert "source_conflict" in after.issues and not after.usable
    with pytest.raises(ApiError):
        allocation_submit(runtime, actor, old_draft)


def test_a_changed_set_of_similar_payments_makes_the_preview_stale(ops_a, ops_b, runtime):
    ok(confirm(ops_a, ok(preview(ops_a, csv_bytes(ROWS[0])))), 200)
    unnamed = csv_bytes(",,z1234567,1200,AUD,2026-10-05,CF-A")
    early = ok(preview(ops_a, unnamed, name="bank-statement.csv"))
    [row] = early["rows"]
    assert row["status"] == "possible_duplicate" and len(row["similar_payment_ids"]) == 1
    # Another similar payment arrives with its own identity after the preview.
    ok(
        confirm(ops_b, ok(preview(ops_b, csv_bytes("TX-5,,z1234567,1200,AUD,2026-10-05,CF-A")))),
        200,
    )
    stale = confirm(ops_a, early, rows=[row["row_id"]], keep=[row["row_id"]])
    assert (stale.status_code, stale.json()["error"]["code"]) == (409, "PAYMENT_PREVIEW_STALE")
    assert payments(runtime) == 2
