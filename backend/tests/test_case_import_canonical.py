"""EA-40 (S2-05): the versioned canonical import-row contract.

CSV and XLSX readers feed one shared validation, which produces one canonical
business payload per valid row. Only that payload is serialised (RFC 8785,
UTF-8) and hashed (SHA-256), so equivalent rows give identical payloads and
hashes whatever the file format, column order or value representation.
"""

import math
from datetime import UTC, date, datetime
from uuid import UUID

import pytest
from case_helpers import create
from sqlalchemy import select
from test_case_imports_xlsx import workbook

from app.modules.cases.models import Case
from app.modules.imports import template
from app.modules.imports.models import CaseImportReference, CaseImportRow

URL = "/api/case-imports/preview"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

# The worked example in docs/case-import-api.md, section 10.
EXAMPLE = {
    "payment_reference": "PAY-001",
    "subject": "Consulting payment",
    "description": "October consulting work",
    "business_reference": "SOW-014",
    "approved_hours": "12.50",
    "agreed_rate": "85.00",
    "work_start_date": "2026-10-01",
    "work_end_date": "2026-10-15",
    "expected_pay_cycle": None,
    "ps_code": "0012",
    "chartfield": None,
}
EXAMPLE_JSON = (
    b'{"canonical_version":2,"case":{"agreed_rate":"85.00","approved_hours":"12.50",'
    b'"business_reference":"SOW-014","chartfield":null,"description":"October consulting work",'
    b'"expected_pay_cycle":null,"ps_code":"0012","subject":"Consulting payment",'
    b'"work_end_date":"2026-10-15","work_start_date":"2026-10-01"},"payment_reference":"PAY-001"}'
)
EXAMPLE_SHA256 = "1ff79a5f4b2efade6841b2cb54a46469a8e3f9fe41aeb2fd9ebd100385ca4b97"


def csv_upload(api, text: str, name: str = "cases.csv") -> dict:
    r = api.post(
        URL, content=text.encode(), headers={"Content-Type": "text/csv", "X-File-Name": name}
    )
    assert r.status_code == 201, r.text
    return r.json()


def xlsx_upload(api, data: bytes, name: str = "cases.xlsx") -> dict:
    r = api.post(URL, content=data, headers={"Content-Type": XLSX, "X-File-Name": name})
    assert r.status_code == 201, r.text
    return r.json()


def stored(runtime, batch: dict) -> list[CaseImportRow]:
    with runtime["factory"]() as db:
        return list(
            db.scalars(
                select(CaseImportRow)
                .where(CaseImportRow.batch_id == UUID(batch["id"]))
                .order_by(CaseImportRow.row_number)
            )
        )


# ---------------- serialisation ----------------


def test_payload_has_a_version_and_every_case_field():
    payload = template.canonical_payload({"payment_reference": "PAY-1", "subject": "S"})
    assert payload["canonical_version"] == template.CANONICAL_VERSION == 2
    assert payload["payment_reference"] == "PAY-1"
    assert list(payload["case"]) == list(template.CASE_FIELDS)
    assert payload["case"]["agreed_rate"] is None


def test_canonical_json_and_hash_match_the_documented_example():
    payload = template.canonical_payload(EXAMPLE)
    assert template.canonical_json(payload) == EXAMPLE_JSON
    assert template.content_hash(EXAMPLE) == EXAMPLE_SHA256
    # Key order of the input never matters.
    assert template.content_hash(dict(reversed(list(EXAMPLE.items())))) == EXAMPLE_SHA256


def test_canonical_json_is_utf8_without_ascii_escapes():
    payload = template.canonical_payload({**EXAMPLE, "subject": "Café – tutoring"})
    assert "Café – tutoring".encode() in template.canonical_json(payload)


@pytest.mark.parametrize("bad", [math.nan, math.inf, -math.inf])
def test_canonical_json_rejects_nan_and_infinity(bad):
    with pytest.raises(ValueError):
        template.canonical_json({"canonical_version": 1, "x": bad})


def test_unknown_canonical_versions_are_refused():
    with pytest.raises(template.UnknownCanonicalVersion):
        template.upgrade_snapshot({"canonical_version": 99})
    payload = template.canonical_payload(EXAMPLE)
    assert template.upgrade_snapshot(payload) is payload


# ---------------- what is stored ----------------


def test_valid_rows_store_the_payload_apart_from_the_diagnostics(ops_a, runtime):
    batch = csv_upload(
        ops_a,
        "Payment Reference,Title,Description,Approved Hours\n"
        " PAY-1 ,Marking,Term 3,7.5\n"
        "PAY-2,,No title,\n",
    )
    assert batch["canonical_version"] == 2
    valid, invalid = stored(runtime, batch)
    assert valid.canonical == template.canonical_payload(
        {
            "payment_reference": "PAY-1",
            "subject": "Marking",
            "description": "Term 3",
            "approved_hours": "7.50",
        }
    )
    assert valid.canonical_version == 2
    assert valid.content_sha256 == template.payload_hash(valid.canonical)
    assert valid.original["payment_reference"] == " PAY-1 "
    assert valid.original_kinds == {
        "payment_reference": "text",
        "subject": "text",
        "description": "text",
        "approved_hours": "text",
    }
    # Invalid rows keep their diagnostics but have no canonical payload.
    assert (invalid.canonical, invalid.canonical_version, invalid.content_sha256) == (
        None,
        None,
        None,
    )
    assert invalid.errors == {"subject": "Enter the Title."}


# ---------------- equivalent rows ----------------


def test_reordered_headers_give_the_same_payload_and_hash(ops_a, runtime):
    a = csv_upload(ops_a, "Payment Reference,Title,Description,PS Code\nPAY-1,S,D,0012\n")
    b = csv_upload(ops_a, "PS Code,Description,payment reference,TITLE\n0012,D,PAY-1,S\n")
    (row_a,), (row_b,) = stored(runtime, a), stored(runtime, b)
    assert row_a.canonical == row_b.canonical
    assert row_a.canonical["case"]["ps_code"] == "0012"  # leading zeros kept
    assert row_a.content_sha256 == row_b.content_sha256


def test_blank_and_missing_optional_fields_are_the_same(ops_a, runtime):
    missing = csv_upload(ops_a, "Payment Reference,Title,Description\nPAY-1,S,D\n")
    blank = csv_upload(
        ops_a,
        "Payment Reference,Title,Description,SOW Reference,Approved Hours,Work Start Date\n"
        "PAY-1,S,D,,  ,\n",
    )
    (a,), (b,) = stored(runtime, missing), stored(runtime, blank)
    assert a.canonical == b.canonical
    assert a.content_sha256 == b.content_sha256
    assert all(
        value is None
        for name, value in a.canonical["case"].items()
        if name not in ("subject", "description")
    )


@pytest.mark.parametrize("text", ["20", "20.0", "20.00", " 20.00 "])
def test_decimal_representations_give_one_hash(ops_a, runtime, text):
    reference = template.content_hash(
        {
            "payment_reference": "PAY-1",
            "subject": "S",
            "description": "D",
            "approved_hours": "20.00",
        }
    )
    batch = csv_upload(
        ops_a, f"Payment Reference,Title,Description,Approved Hours\nPAY-1,S,D,{text}\n"
    )
    (row,) = stored(runtime, batch)
    assert row.canonical["case"]["approved_hours"] == "20.00"
    assert row.content_sha256 == reference


@pytest.mark.parametrize("number", [20, 20.0])
def test_excel_numbers_match_the_csv_text(ops_a, runtime, number):
    csv = csv_upload(ops_a, "Payment Reference,Title,Description,Approved Hours\nPAY-1,S,D,20\n")
    xlsx = xlsx_upload(
        ops_a,
        workbook(
            ["PAY-1", "S", "D", number],
            header=["Payment Reference", "Title", "Description", "Approved Hours"],
        ),
    )
    (c,), (x,) = stored(runtime, csv), stored(runtime, xlsx)
    assert (c.canonical, c.content_sha256) == (x.canonical, x.content_sha256)
    assert (c.original_kinds["approved_hours"], x.original_kinds["approved_hours"]) == (
        "text",
        "number",
    )


def test_over_precise_decimals_are_rejected_not_rounded(ops_a, runtime):
    batch = csv_upload(
        ops_a, "Payment Reference,Title,Description,Approved Hours\nPAY-1,S,D,12.345\n"
    )
    (row,) = stored(runtime, batch)
    assert row.canonical is None
    assert row.errors == {"approved_hours": "Enter at most 2 decimal places."}


@pytest.mark.parametrize("cell", [date(2026, 10, 5), datetime(2026, 10, 5)])
@pytest.mark.parametrize("csv_date", ["2026-10-05", "05/10/2026"])
def test_excel_dates_match_the_csv_text(ops_a, runtime, cell, csv_date):
    header = ["Payment Reference", "Title", "Description", "Work Start Date"]
    csv = csv_upload(
        ops_a, f"Payment Reference,Title,Description,Work Start Date\nPAY-1,S,D, {csv_date}\n"
    )
    xlsx = xlsx_upload(ops_a, workbook(["PAY-1", "S", "D", cell], header=header))
    (c,), (x,) = stored(runtime, csv), stored(runtime, xlsx)
    assert c.canonical["case"]["work_start_date"] == "2026-10-05"
    assert (c.canonical, c.content_sha256) == (x.canonical, x.content_sha256)


# ---------------- re-uploads and version changes ----------------


def _record_import(runtime, api, payload: dict, version: int = template.CANONICAL_VERSION):
    """Stand in for confirmation (S2-06): a Case plus its original import snapshot."""
    case_values = {k: v for k, v in payload["case"].items() if v is not None}
    case = create(api, case_values).json()
    with runtime["factory"]() as db:
        db.add(
            CaseImportReference(
                operations_team_id=db.get(Case, case["id"]).operations_team_id,
                payment_reference=payload["payment_reference"],
                canonical_version=version,
                content_sha256=template.payload_hash(payload),
                snapshot=payload,
                case_id=case["id"],
                created_at=datetime(2026, 10, 6, tzinfo=UTC),
            )
        )
        db.commit()
    return case


def test_a_csv_import_uploaded_again_as_xlsx_is_a_duplicate(ops_a, runtime):
    first = csv_upload(
        ops_a,
        "Payment Reference,Title,Description,Approved Hours,Work Start Date\n"
        "PAY-1,Marking,Term 3,20,2026-10-05\n",
    )
    (row,) = stored(runtime, first)
    case = _record_import(runtime, ops_a, row.canonical)

    again = xlsx_upload(
        ops_a,
        workbook(
            [date(2026, 10, 5), 20.0, "Term 3", "Marking", "PAY-1"],
            header=[
                "Work Start Date",
                "Approved Hours",
                "Description",
                "Title",
                "Payment Reference",
            ],
        ),
    )
    (out,) = again["rows"]
    assert out["status"] == "duplicate"
    assert out["matches"]["case_id"] == case["id"]

    australian = csv_upload(
        ops_a,
        "Payment Reference,Title,Description,Approved Hours,Work Start Date\n"
        "PAY-1,Marking,Term 3,20,05/10/2026\n",
    )
    assert australian["rows"][0]["status"] == "duplicate"
    assert australian["rows"][0]["matches"]["case_id"] == case["id"]


def test_a_canonical_version_change_alone_is_not_a_conflict(ops_a, runtime, monkeypatch):
    v1 = template.canonical_payload(
        {"payment_reference": "PAY-1", "subject": "Marking", "description": "Term 3"}
    )
    _record_import(runtime, ops_a, v1, version=1)

    # Pretend the rules moved to version 2 with a conversion for version 1 snapshots.
    def upgrade(snapshot):
        if snapshot["canonical_version"] == 1:
            return {**snapshot, "canonical_version": 2}
        assert snapshot["canonical_version"] == 2
        return snapshot

    original_payload = template.canonical_payload
    monkeypatch.setattr(template, "CANONICAL_VERSION", 2)
    monkeypatch.setattr(template, "upgrade_snapshot", upgrade)
    monkeypatch.setattr(
        template,
        "canonical_payload",
        lambda values: {**original_payload(values), "canonical_version": 2},
    )

    batch = csv_upload(
        ops_a,
        "Payment Reference,Title,Description\nPAY-1,Marking,Term 3\nPAY-1,Marking,Term 4\n",
    )
    assert batch["canonical_version"] == 2
    assert [row["status"] for row in batch["rows"]] == ["duplicate", "conflict"]
