"""Retained email/file → reviewed request/payment evidence across real services."""

import importlib
import sys
from uuid import uuid4

import pytest
from test_email_intake import email_bytes, enable, receive
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only

from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment


@pytest.fixture
def source_tools(runtime, client):
    pytest.importorskip("app.modules.email_intake.extraction")
    pytest.importorskip("app.modules.payment_intake.service")
    enable(runtime["app"].state.settings, runtime)
    return (
        client,
        importlib.import_module("test_email_extraction"),
        importlib.import_module("test_payment_intake"),
    )


@pytest.mark.parametrize("kind", ["body", "csv", "xlsx", "digital-pdf", "scan", "mixed"])
def test_a01_retained_formats_keep_provenance_and_never_create_business_records(
    source_tools, ops_a, count_rows, kind
):
    receiver, extraction, _ = source_tools
    request = extraction.REQUEST
    csv = b"Payment Reference,Title,Description\nSyn-Csv,CSV request,Expected request only\n"
    attachments = {
        "body": [],
        "csv": [("requests.csv", csv, "text/csv")],
        "xlsx": [
            (
                "payments.xlsx",
                extraction.workbook_bytes(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        ],
        "digital-pdf": [("digital.pdf", extraction.pdf_bytes(), "application/pdf")],
        "scan": [("scan.pdf", extraction.pdf_bytes(blank=True), "application/pdf")],
    }
    attachments["mixed"] = attachments["csv"] + attachments["xlsx"] + attachments["scan"]
    extracted, raw = extraction.received_extraction(
        receiver,
        ops_a,
        body=request if kind in {"body", "mixed"} else "",
        attachments=attachments[kind],
        key="formats-" + kind,
    )
    root = f"/api/email-intake/{extracted['message_id']}"
    assert ops_a.get(root + "/original").content == raw
    assert extracted["status"] == "review_required"
    source = ops_a.get(root).json()
    if kind == "scan" or (kind == "digital-pdf" and sys.platform != "linux"):
        item = next(part for part in source["parts"] if part["filename"] == attachments[kind][0][0])
        assert item["review_kind"] == "manual_review" and item["issues"]
        candidate = next(c for c in extracted["candidates"] if c["part_id"] == item["id"])
        assert candidate["fields"] == {}
    else:
        fields = [
            value
            for candidate in extracted["candidates"]
            for values in candidate["fields"].values()
            for value in values
        ]
        assert fields
        assert all(value["source"]["part_id"] for value in fields)
    assert count_rows(Case) == count_rows(ActualPayment) == 0


def test_a02_replacement_receiver_address_is_visible_and_old_envelope_is_rejected(
    source_tools, ops_a, foreign_ops, runtime
):
    receiver, _, _ = source_tools
    configuration = ops_a.get("/api/email-intake/configuration").json()
    assert configuration["receiver_configured"] is True
    old = configuration["recipient"]
    replacement = "phase3-replacement@synthetic.example"
    runtime["app"].state.settings.email_intake_recipient = replacement
    current = ops_a.get("/api/email-intake/configuration").json()
    assert current["recipient"] == replacement
    assert foreign_ops.get("/api/email-intake/configuration").json()["recipient"] is None
    stale = receive(receiver, email_bytes(), key="old-address", headers={"X-Envelope-To": old})
    assert stale.status_code == 422
    accepted = receive(
        receiver, email_bytes(), key="new-address", headers={"X-Envelope-To": replacement}
    )
    assert accepted.status_code == 202, accepted.text


def test_a03_external_reference_and_internal_id_are_not_interchangeable(source_tools, ops_a):
    receiver, extraction, _ = source_tools
    extracted, _ = extraction.received_extraction(receiver, ops_a)
    response = ops_a.post(
        f"/api/email-intake/{extracted['message_id']}/candidate-previews",
        json=extraction.preview_input(extracted),
    )
    assert response.status_code == 201, response.text
    created = extraction.confirm(ops_a, response.json()["batch"])["cases"][0]
    for label, value, expected in [
        ("Payment Reference", "Req-Body.a", "unique_candidate"),
        ("Internal Payment ID", created["payment_id"], "unique_candidate"),
        ("Payment Reference", created["payment_id"], "no_match"),
    ]:
        found, _ = extraction.received_extraction(
            receiver, ops_a, body=f"{label}: {value}", key=str(uuid4())
        )
        assert found["candidates"][0]["match_status"] == expected
    a = extraction.create_case(ops_a)
    b = extraction.create_case(ops_a, chartfield="CF-B")
    found, _ = extraction.received_extraction(
        receiver,
        ops_a,
        key="shared-obligation",
        body=("SOW Reference: SOW-Shared\nWork Start Date: 2026-04-03\nWork End Date: 2026-04-30"),
    )
    candidate = found["candidates"][0]
    assert candidate["match_status"] == "candidates"
    assert {a["id"], b["id"]} <= {match["case_id"] for match in candidate["matches"]}


def test_a11_actual_file_renaming_reordering_and_human_duplicate_decision(
    source_tools, ops_a, count_rows
):
    _, _, intake = source_tools
    rows = [
        "TX-A,,z1234567,500.00,AUD,2026-10-05,CF-A",
        "TX-B,,z1234567,500.00,AUD,2026-10-05,CF-A",
    ]
    first = intake.ok(intake.preview(ops_a, intake.csv_bytes(*rows)))
    recorded = intake.ok(intake.confirm(ops_a, first), 200)
    ids = {row["actual_payment_id"] for row in recorded["rows"]}
    assert len(ids) == 2
    renamed = intake.ok(
        intake.preview(ops_a, intake.csv_bytes(*reversed(rows)), name="renamed-payroll.csv")
    )
    assert all(row["status"] == "repeat" for row in renamed["rows"])
    repeated = intake.ok(intake.confirm(ops_a, renamed), 200)
    assert {row["actual_payment_id"] for row in repeated["rows"]} == ids
    uncertain = intake.ok(
        intake.preview(
            ops_a,
            intake.csv_bytes(",,z1234567,500.00,AUD,2026-10-05,CF-A"),
            name="other-source.csv",
        )
    )
    row = uncertain["rows"][0]
    assert row["status"] == "possible_duplicate" and row["requires_decision"]
    blocked = intake.confirm(ops_a, uncertain, rows=[row["row_id"]])
    assert blocked.status_code == 422, blocked.text
    confirmed = intake.confirm(ops_a, uncertain, rows=[row["row_id"]], keep=[row["row_id"]])
    assert confirmed.status_code == 200, confirmed.text
    assert count_rows(ActualPayment) == 3
    assert count_rows(Case) == 0


def test_a29_ambiguous_email_date_keeps_alternatives_until_explicit_review(source_tools, ops_a):
    receiver, extraction, _ = source_tools
    found, raw = extraction.received_extraction(receiver, ops_a)
    field = found["candidates"][0]["fields"]["work_start_date"][0]
    assert field["suggested"] is None
    assert set(field["alternatives"]) == {"2026-04-03", "2026-03-04"}
    response = ops_a.post(
        f"/api/email-intake/{found['message_id']}/candidate-previews",
        json=extraction.preview_input(found),
    )
    assert response.status_code == 201, response.text
    result = extraction.confirm(ops_a, response.json()["batch"])
    case = ops_a.get(f"/api/cases/{result['cases'][0]['case_id']}").json()
    assert case["work_start_date"] == "2026-04-03"
    assert ops_a.get(f"/api/email-intake/{found['message_id']}/original").content == raw
