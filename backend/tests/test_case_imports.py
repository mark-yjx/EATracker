"""EA-40 (S2-05): Case import preview and batch read.

The tests sign in through the real API and upload the file as the raw request
body. Preview must never create or change a Case. Test names start with the
S2-05 acceptance criterion they cover.
"""

from datetime import UTC, datetime

import pytest
from case_helpers import MINIMAL, create, error_of, fetch, history, patch
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case
from app.modules.imports import template
from app.modules.imports.models import CaseImportBatch, CaseImportReference, CaseImportRow

URL = "/api/case-imports/preview"
HEADER = "Payment Reference,Title,Description,SOW Reference,Approved Hours,Agreed Rate"


def csv_of(*lines: str, header: str = HEADER) -> bytes:
    return ("\n".join([header, *lines]) + "\n").encode()


def upload(api, data: bytes, name: str | None = "cases.csv", content_type: str = "text/csv"):
    headers = {"Content-Type": content_type}
    if name is not None:
        headers["X-File-Name"] = name
    return api.post(URL, content=data, headers=headers)


def rows_by_number(batch) -> dict[int, dict]:
    return {row["row_number"]: row for row in batch["rows"]}


def canonical(**values) -> dict:
    out = {name: None for name in template.FIELDS}
    out.update(values)
    return out


# AC1 - template, limits and interpreted values
def test_ac1_preview_shows_canonical_values_counts_and_record_numbers(ops_a):
    r = upload(
        ops_a,
        csv_of(
            "PAY-0101,Marking - term 3,Assessment marking,SOW-2026-014,20,300.5",
            "  pay-0102 , Delivery - day 2 , Workshop delivery ,,,",
            "007-A,Unpaid prep,Preparation,SOW-2026-014,0,0.00",
        ),
    )
    assert r.status_code == 201, r.text
    batch = r.json()
    assert (batch["status"], batch["preview_version"], batch["row_count"]) == ("previewed", 1, 3)
    assert batch["counts"] == {
        "ready": 3,
        "choice_required": 0,
        "duplicate": 0,
        "conflict": 0,
        "invalid": 0,
    }
    assert batch["conflict_groups"] == []
    assert batch["file_name"] == "cases.csv"
    assert batch["created_by_user_id"] == ops_a.user_id
    assert (batch["created_at"], batch["expires_at"]) == (
        "2026-10-07T00:00:00Z",
        "2026-10-08T00:00:00Z",
    )
    rows = rows_by_number(batch)
    assert list(rows) == [2, 3, 4]  # the header is record 1
    assert rows[2]["values"] == canonical(
        payment_reference="PAY-0101",
        subject="Marking - term 3",
        description="Assessment marking",
        business_reference="SOW-2026-014",
        approved_hours="20.00",
        agreed_rate="300.50",
    )
    assert (rows[2]["status"], rows[2]["errors"], rows[2]["location"]) == ("ready", {}, "Row 2")
    assert (rows[2]["selectable"], rows[2]["selected_by_default"]) == (True, True)
    assert rows[2]["original"]["agreed_rate"] == "300.5"
    assert rows[2]["normalizations"] == [
        {"field": "approved_hours", "reason": "Written with two decimal places."},
        {"field": "agreed_rate", "reason": "Written with two decimal places."},
    ]
    # The reference is trimmed and keeps its letter case (Phase 3 R05); blanks stay
    # null, never 0.
    assert rows[3]["payment_reference"] == "pay-0102"
    assert rows[3]["values"]["subject"] == "Delivery - day 2"
    assert (rows[3]["values"]["approved_hours"], rows[3]["values"]["agreed_rate"]) == (None, None)
    # Leading zeros and punctuation are kept; a real zero is a value.
    assert rows[4]["payment_reference"] == "007-A"
    assert (rows[4]["values"]["approved_hours"], rows[4]["values"]["agreed_rate"]) == (
        "0.00",
        "0.00",
    )


def test_ac1_headers_match_ignoring_case_spaces_order_and_bom(ops_a):
    header = " title ,DESCRIPTION,payment reference,Work Start Date,work end date,PS Code"
    data = "﻿".encode() + csv_of(
        "Marking,Term 3 marking,PAY-1,2026-10-01,2026-10-31,PS-9", header=header
    )
    row = upload(ops_a, data).json()["rows"][0]
    assert row["status"] == "ready"
    assert (row["values"]["work_start_date"], row["values"]["work_end_date"]) == (
        "2026-10-01",
        "2026-10-31",
    )
    assert row["values"]["ps_code"] == "PS-9"


def test_ac1_blank_records_are_skipped_but_numbers_follow_the_file(ops_a):
    data = csv_of("PAY-1,A,B,,,", ",,,,,", "", "PAY-2,C,D,,,")
    batch = upload(ops_a, data).json()
    assert batch["row_count"] == 2
    assert [row["row_number"] for row in batch["rows"]] == [2, 5]


def test_ac1_100_records_are_accepted_and_101_rejected(ops_a, count_rows):
    lines = [f"PAY-{i},Subject,Description,,," for i in range(101)]
    r = upload(ops_a, csv_of(*lines[:100], "", ",,,,,"))  # blank records do not count
    assert (r.status_code, r.json()["row_count"]) == (201, 100)
    r = upload(ops_a, csv_of(*lines))
    assert (r.status_code, error_of(r)["code"]) == (413, "IMPORT_TOO_LARGE")
    assert "100 data rows" in error_of(r)["message"]
    assert count_rows(CaseImportBatch) == 1


@pytest.mark.parametrize(
    "line, fields",
    [
        ("PAY-1,,Missing title,,,", {"subject": "Enter the Title."}),
        ("PAY-1,Title,   ,,,", {"description": "Enter the Description."}),
        (",Title,Description,,,", {"payment_reference": "Enter the Payment Reference."}),
        ("PAY-1,S,D,,-4,300", {"approved_hours": "Enter a value of 0 or more."}),
        ("PAY-1,S,D,,abc,", {"approved_hours": "Enter a number such as 12 or 12.50."}),
        ("PAY-1,S,D,,1e3,", {"approved_hours": "Enter a number such as 12 or 12.50."}),
        ("PAY-1,S,D,,12.345,", {"approved_hours": "Enter at most 2 decimal places."}),
        ("R" * 101 + ",S,D,,,", {"payment_reference": "Enter at most 100 character(s)."}),
        ("PAY-1,S,D,SOW", {"row": "This record has 4 values but the header has 6 columns."}),
        ("PAY-1,S,D,,,,extra", {"row": "This record has 7 values but the header has 6 columns."}),
    ],
)
def test_ac1_invalid_rows_report_field_errors_without_echoing_input(ops_a, line, fields):
    batch = upload(ops_a, csv_of(line)).json()
    row = batch["rows"][0]
    assert (row["status"], row["errors"]) == ("invalid", fields)
    assert batch["counts"]["invalid"] == 1
    for message in row["errors"].values():
        assert "abc" not in message and "-4" not in message and "12.345" not in message


def test_ac1_trailing_empty_values_are_not_an_error(ops_a):
    assert upload(ops_a, csv_of("PAY-1,S,D,,,,,")).json()["rows"][0]["status"] == "ready"


def test_ac1_over_precision_is_rejected_but_trailing_zeros_are_not(ops_a):
    batch = upload(ops_a, csv_of("PAY-1,S,D,,12.500,7.10", "PAY-2,S,D,,0.001,")).json()
    rows = rows_by_number(batch)
    assert (rows[2]["values"]["approved_hours"], rows[2]["values"]["agreed_rate"]) == (
        "12.50",
        "7.10",
    )
    assert rows[3]["errors"] == {"approved_hours": "Enter at most 2 decimal places."}


def test_ac1_dates_are_checked_without_guessing(ops_a):
    header = "Payment Reference,Title,Description,Work Start Date,Work End Date"
    batch = upload(
        ops_a,
        csv_of(
            "PAY-1,S,D,31/12/2026,",
            "PAY-2,S,D,10/10/2026,01/10/2026",
            "PAY-3,S,D,30/02/2026,",
            "PAY-4,S,D,1717200000,",
            "PAY-5,S,D,03/04/2026,",
            "PAY-6,S,D,12/31/2026,",
            "PAY-7,S,D,29/02/2028,",
            "PAY-8,S,D,29/02/2026,",
            "PAY-9,S,D,3/4/2026,",
            "PAY-10,S,D, 03/04/2026 ,",
            header=header,
        ),
    ).json()
    rows = rows_by_number(batch)
    assert rows[2]["status"] == "ready"
    assert rows[2]["values"]["work_start_date"] == "2026-12-31"
    assert rows[3]["errors"] == {"work_end_date": "The end date cannot be before the start date."}
    calendar_error = {
        "work_start_date": "Enter a real calendar date as DD/MM/YYYY (day/month/year)."
    }
    format_error = {"work_start_date": "Enter a date as DD/MM/YYYY (day/month/year)."}
    assert rows[4]["errors"] == calendar_error
    assert rows[5]["errors"] == format_error
    assert rows[6]["values"]["work_start_date"] == "2026-04-03"
    assert rows[6]["original"]["work_start_date"] == "03/04/2026"
    assert rows[7]["errors"] == calendar_error
    assert rows[8]["values"]["work_start_date"] == "2028-02-29"
    assert rows[9]["errors"] == calendar_error
    assert rows[10]["errors"] == format_error
    assert rows[11]["values"]["work_start_date"] == "2026-04-03"
    assert rows[11]["original"]["work_start_date"] == " 03/04/2026 "


@pytest.mark.parametrize(
    "data, fields",
    [
        (HEADER.encode() + b"\n", {"file": "Add at least one data row."}),
        (b"\n\nTitle\n", {"file": "Put the header row on the first line of the file."}),
        (
            csv_of("S,D", header="Title,Description"),
            {"columns.payment_reference": 'Add the required column "Payment Reference".'},
        ),
        (
            csv_of("P,S,D,o", header="Payment Reference,Title,Description,Owner"),
            {
                "columns.Owner": "This column is not part of the template. "
                "Remove it or fix its name."
            },
        ),
        (
            csv_of("P,S,D,S2", header="Payment Reference,Title,Description,title"),
            {"columns.subject": "This column appears more than once."},
        ),
        (
            "Payment Reference,Title,Description\nP,Caf\xe9,D\n".encode("latin-1"),
            {"file": "Save the file as CSV UTF-8 and try again."},
        ),
    ],
)
def test_ac1_file_level_problems_reject_the_whole_file(ops_a, count_rows, data, fields):
    r = upload(ops_a, data)
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    assert error_of(r)["fields"] == fields
    assert count_rows(CaseImportBatch) == 0


def test_ac1_empty_wrong_type_and_oversized_uploads_are_rejected(ops_a, count_rows):
    r = upload(ops_a, b"")
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    r = upload(ops_a, csv_of("PAY-1,S,D,,,"), content_type="application/json")
    assert (r.status_code, error_of(r)["code"]) == (415, "IMPORT_UNSUPPORTED_TYPE")
    r = upload(ops_a, b"x" * (template.MAX_FILE_BYTES + 1))
    assert (r.status_code, error_of(r)["code"]) == (413, "IMPORT_TOO_LARGE")
    assert count_rows(CaseImportBatch) == 0


def test_ac1_file_name_is_reduced_to_a_plain_name(ops_a):
    data = csv_of("P,S,D,,,")
    assert (
        upload(ops_a, data, name="C%3A%5Cfakepath%5CQ3%20payments.csv").json()["file_name"]
        == "Q3 payments.csv"
    )
    assert upload(ops_a, data, name=None).json()["file_name"] == "upload.csv"


# AC2 - one Payment Reference per obligation, unique within the team
def test_ac2_identical_rows_are_skipped_and_differing_rows_need_a_choice(ops_a):
    batch = upload(
        ops_a,
        csv_of(
            "PAY-1,Marking,Term 3,SOW-1,10,300",
            "PAY-1 ,Marking,Term 3,SOW-1,10.00,300",  # same once canonical
            "PAY-1,Marking,Term 3,SOW-1,11,300",  # changed hours
            "PAY-01,Marking,Term 3,SOW-1,10,300",  # a different reference
            "PAY-1,Marking,Term 3,SOW-1,12,300",  # a third version
        ),
    ).json()
    rows = rows_by_number(batch)
    assert [rows[n]["status"] for n in (2, 3, 4, 5, 6)] == [
        "choice_required",
        "duplicate",
        "choice_required",
        "ready",
        "choice_required",
    ]
    # The repeat points at the row it repeats; it is skipped, not offered.
    assert rows[3]["matches"] == {
        "row_id": rows[2]["row_id"],
        "row_number": 2,
        "case_id": None,
        "payment_id": None,
    }
    assert (rows[3]["selectable"], rows[3]["selected_by_default"]) == (False, False)
    # Every candidate is in one group, none is selected: the first row never wins.
    (group,) = batch["conflict_groups"]
    assert group["payment_reference"] == "PAY-1"
    assert group["row_numbers"] == [2, 4, 6]
    assert group["row_ids"] == [rows[n]["row_id"] for n in (2, 4, 6)]
    for n in (2, 4, 6):
        assert rows[n]["conflict_group_id"] == group["group_id"]
        assert (rows[n]["selectable"], rows[n]["selected_by_default"]) == (True, False)
    assert batch["counts"] == {
        "ready": 1,
        "choice_required": 3,
        "duplicate": 1,
        "conflict": 0,
        "invalid": 0,
    }
    assert sum(batch["counts"].values()) == batch["row_count"]


def test_ac2_invalid_rows_never_join_a_group_or_count_as_the_first_row(ops_a):
    batch = upload(ops_a, csv_of("PAY-1,S,D,,-1,", "PAY-1,S,D,,2,", "PAY-1,S,D,,2,")).json()
    rows = rows_by_number(batch)
    assert [rows[n]["status"] for n in (2, 3, 4)] == ["invalid", "ready", "duplicate"]
    assert (rows[2]["selectable"], rows[2]["conflict_group_id"]) == (False, None)


def test_ac2_payments_sharing_a_sow_need_their_own_references(ops_a):
    batch = upload(
        ops_a,
        csv_of(
            "PAY-1,Delivery,Day 1,SOW-2026-014,8,300", "PAY-2,Delivery,Day 1,SOW-2026-014,8,300"
        ),
    ).json()
    assert [row["status"] for row in batch["rows"]] == ["ready", "ready"]


def _record_import(runtime, api, values: dict, team=None) -> dict:
    """Stand in for confirmation (S2-06): a Case plus its original import snapshot."""
    case = create(api, {k: v for k, v in values.items() if k in template.CASE_FIELDS and v}).json()
    with runtime["factory"]() as db:
        team_id = team or db.get(Case, case["id"]).operations_team_id
        db.add(
            CaseImportReference(
                operations_team_id=team_id,
                payment_reference=values["payment_reference"],
                canonical_version=template.CANONICAL_VERSION,
                content_sha256=template.content_hash(values),
                snapshot=template.canonical_payload(values),
                case_id=case["id"],
                created_at=datetime(2026, 10, 6, tzinfo=UTC),
            )
        )
        db.commit()
    return case


def test_ac2_references_imported_by_any_colleague_are_matched(ops_a, ops_b, runtime):
    values = canonical(
        payment_reference="PAY-7", subject="Marking", description="Term 3", approved_hours="20.00"
    )
    existing = _record_import(runtime, ops_a, values)
    batch = upload(ops_b, csv_of("PAY-7,Marking,Term 3,,20,", "PAY-7 ,Marking,Term 3,,22,")).json()
    rows = rows_by_number(batch)
    match = {
        "row_id": None,
        "row_number": None,
        "case_id": existing["id"],
        "payment_id": existing["payment_id"],
    }
    assert (rows[2]["status"], rows[2]["matches"]) == ("duplicate", match)
    assert (rows[3]["status"], rows[3]["matches"]) == ("conflict", match)
    assert batch["conflict_groups"] == []
    assert [rows[n]["selectable"] for n in (2, 3)] == [False, False]


def test_ac2_repeats_compare_with_the_original_import_not_the_edited_case(ops_a, runtime):
    values = canonical(
        payment_reference="PAY-9", subject="Marking", description="Term 3", approved_hours="10.00"
    )
    case = _record_import(runtime, ops_a, values)
    edited = patch(ops_a, case, {"approved_hours": "12", "reason": "Approver confirmed"})
    assert edited.status_code == 200, edited.text

    batch = upload(
        ops_a, csv_of("PAY-9,Marking,Term 3,,10,", "PAY-9,Marking,Term 3,,11,", header=HEADER)
    ).json()
    rows = rows_by_number(batch)
    # 10 matches the original import: skipped, and the manual edit to 12 is kept.
    assert rows[2]["status"] == "duplicate"
    # 11 differs from the original import: a conflict that cannot overwrite the Case.
    assert rows[3]["status"] == "conflict"
    assert fetch(ops_a, case["id"])["approved_hours"] == "12.00"


def test_ac2_another_teams_references_do_not_match(ops_a, foreign_ops, runtime):
    _record_import(
        runtime, foreign_ops, canonical(payment_reference="PAY-7", subject="S", description="D")
    )
    row = upload(ops_a, csv_of("PAY-7,S,D,,,")).json()["rows"][0]
    assert (row["status"], row["matches"]) == ("ready", None)


# AC3 - preview changes no Case and no history; a failed save leaves nothing
def test_ac3_preview_creates_no_case_and_no_history(ops_a, count_rows):
    case = create(ops_a, MINIMAL).json()
    before = history(ops_a, case["id"])
    assert upload(ops_a, csv_of("PAY-1,S,D,,,", "PAY-2,S,D,,,")).status_code == 201
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)
    assert history(ops_a, case["id"]) == before
    assert (count_rows(CaseImportBatch), count_rows(CaseImportRow)) == (1, 2)
    assert count_rows(CaseImportReference) == 0


def test_ac3_a_failed_save_stores_no_partial_batch(ops_a, count_rows, monkeypatch):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    r = upload(ops_a, csv_of("PAY-1,S,D,,,"))
    monkeypatch.undo()
    assert (r.status_code, error_of(r)["code"]) == (503, "SERVICE_UNAVAILABLE")
    assert (count_rows(CaseImportBatch), count_rows(CaseImportRow)) == (0, 0)


# AC4 - the stored preview can be read again; access follows the team
def test_ac4_batch_can_be_read_again_by_any_colleague_in_the_team(ops_a, ops_b, admin, foreign_ops):
    created = upload(ops_a, csv_of("PAY-1,S,D,,,", "PAY-1,S,D,,,")).json()
    url = f"/api/case-imports/{created['id']}"
    assert ops_a.get(url).json() == created
    assert ops_b.get(url).json() == created  # same-team takeover is allowed
    for api, status, code in ((admin, 403, "FORBIDDEN"), (foreign_ops, 404, "NOT_FOUND")):
        r = api.get(url)
        assert (r.status_code, error_of(r)["code"]) == (status, code)
        assert "PAY-1" not in r.text
    r = ops_a.get("/api/case-imports/00000000-0000-4000-8000-000000000000")
    assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")


def test_ac4_preview_needs_operations_session_origin_and_csrf(client, ops_a, admin, count_rows):
    data = csv_of("PAY-1,S,D,,,")
    headers = {"Content-Type": "text/csv", "Origin": "http://testserver"}
    r = client.post(URL, content=data, headers=headers)
    assert (r.status_code, error_of(r)["code"]) == (401, "UNAUTHENTICATED")
    r = upload(admin, data)
    assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")
    r = ops_a.client.post(URL, content=data, headers=headers)
    assert (r.status_code, error_of(r)["code"]) == (403, "CSRF_FAILED")
    r = ops_a.post(URL, content=data, headers={**headers, "Origin": "http://evil.test"})
    assert (r.status_code, error_of(r)["code"]) == (403, "ORIGIN_DENIED")
    assert count_rows(CaseImportBatch) == 0


def test_ac4_a_preview_expires_after_its_lifetime(ops_a, sign_in, runtime):
    batch = upload(ops_a, csv_of("PAY-1,S,D,,,")).json()
    url = f"/api/case-imports/{batch['id']}"
    runtime["clock"].advance(24 * 3600 - 1)
    assert sign_in("ops-a").get(url).json()["status"] == "previewed"
    runtime["clock"].advance(1)
    assert sign_in("ops-b").get(url).json()["status"] == "expired"


# Review of 36bbc71c: malformed quotes, NUL input and record numbering
@pytest.mark.parametrize(
    "data",
    [
        b'Payment Reference,Title,Description\nP-1,First,"no closing quote\nP-2,Second,Other\n',
        b'Payment Reference,Title,Description\nP-1,"First"tail,Desc\n',
    ],
)
def test_review_malformed_quotes_reject_the_file_and_save_nothing(ops_a, count_rows, data):
    r = upload(ops_a, data)
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    assert "quote" in error_of(r)["fields"]["file"]
    assert (count_rows(CaseImportBatch), count_rows(CaseImportRow)) == (0, 0)


@pytest.mark.parametrize("column", [0, 1, 2])
def test_review_nul_input_is_rejected_before_lookup_or_storage(ops_a, count_rows, column):
    cells = ["PAY-1", "Subject", "Description", "", "", ""]
    cells[column] += "\x00"
    r = upload(ops_a, csv_of(",".join(cells)))
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    assert error_of(r)["fields"] == {"file": template.NUL_MESSAGE}
    assert (count_rows(CaseImportBatch), count_rows(CaseImportRow)) == (0, 0)


def test_review_rows_are_numbered_by_csv_record_not_physical_line(ops_a):
    batch = upload(ops_a, csv_of('PAY-1,S,"two\nlines",,,', "PAY-2,S,D,,,")).json()
    # The second data record starts on physical line 4 but is CSV record 3.
    assert [row["row_number"] for row in batch["rows"]] == [2, 3]
    assert batch["rows"][0]["values"]["description"] == "two\nlines"


# Review of 62185ccb: oversized numbers and pre-March-1900 dates are row errors
@pytest.mark.parametrize(
    "hours, rate, fields",
    [
        ("9" * 27, "", {"approved_hours": "Enter a smaller number."}),
        ("", "1" + "0" * 26 + ".5", {"agreed_rate": "Enter a smaller number."}),
        (
            "123456789",
            "",
            {"approved_hours": "Enter at most 8 digit(s) before the decimal point."},
        ),
    ],
)
def test_review_oversized_numbers_are_row_errors(ops_a, hours, rate, fields):
    r = upload(ops_a, csv_of(f"PAY-1,S,D,,{hours},{rate}"))
    assert r.status_code == 201, r.text
    row = r.json()["rows"][0]
    assert (row["status"], row["errors"]) == ("invalid", fields)


def test_review_valid_early_1900_dates_are_kept(ops_a):
    header = "Payment Reference,Title,Description,Work Start Date"
    batch = upload(
        ops_a,
        csv_of(
            "PAY-1,S,D,1900-01-01",
            "PAY-2,S,D,1900-02-28",
            "PAY-3,S,D,1900-02-29",
            "PAY-4,S,D,1899-12-31",
            header=header,
        ),
    )
    rows = rows_by_number(batch.json())
    assert [rows[n]["values"]["work_start_date"] for n in (2, 3)] == ["1900-01-01", "1900-02-28"]
    assert rows[4]["errors"] == {
        "work_start_date": "Enter a real calendar date as DD/MM/YYYY (day/month/year)."
    }
    assert rows[5]["errors"] == {"work_start_date": "Enter a date from 1900 onwards."}


# Review of the 21 Oct client demo: imports must not duplicate Cases made by hand.
def test_reference_equal_to_an_existing_payment_id_is_a_conflict(ops_a, foreign_ops):
    case = create(ops_a, {**MINIMAL, "business_reference": "SOW-EXISTING"}).json()
    other_team = create(foreign_ops, MINIMAL).json()

    batch = upload(
        ops_a,
        csv_of(
            f"{case['payment_id'].lower()},Anything,Typed by hand earlier,,,",
            f"{other_team['payment_id']},Other team,Not ours,,,",
        ),
    ).json()

    rows = rows_by_number(batch)
    assert rows[2]["status"] == "conflict"
    assert rows[2]["selectable"] is False
    assert rows[2]["matches"]["case_id"] == case["id"]
    assert rows[2]["matches"]["payment_id"] == case["payment_id"]
    # Another team's Payment ID is invisible here, exactly as if it did not exist.
    if other_team["payment_id"] != case["payment_id"]:
        assert rows[3]["status"] == "ready"
    assert fetch(ops_a, case["id"])["version"] == case["version"]


def test_same_sow_reference_and_title_as_an_existing_case_is_flagged_not_ticked(ops_a):
    case = create(
        ops_a,
        {"subject": "Marking - Term 3", "description": "By hand", "business_reference": "SOW-77"},
    ).json()

    batch = upload(
        ops_a,
        csv_of(
            "PAY-NEW-1,  marking - term 3 ,Same work from the tracker, sow-77 ,,",
            "PAY-NEW-2,Marking - term 3,Different SOW,SOW-78,,",
            "PAY-NEW-3,Workshop,Same SOW different title,SOW-77,,",
        ),
    ).json()

    rows = rows_by_number(batch)
    assert [rows[n]["status"] for n in (2, 3, 4)] == ["ready", "ready", "ready"]
    assert rows[2]["selectable"] is True
    assert rows[2]["selected_by_default"] is False
    assert rows[2]["possible_duplicate"] == {
        "row_id": None,
        "row_number": None,
        "case_id": case["id"],
        "payment_id": case["payment_id"],
    }
    for n in (3, 4):
        assert rows[n]["possible_duplicate"] is None
        assert rows[n]["selected_by_default"] is True
