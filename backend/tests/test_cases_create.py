"""EA-2 Payment case creation - backend subtask EA-22."""

import re
from concurrent.futures import ThreadPoolExecutor

import pytest
from case_helpers import MINIMAL, OPTIONAL_FIELDS, VALID, create, error_of, fetch, history, new_key
from sqlalchemy import select

from app.modules.audit.models import AuditEvent
from app.modules.cases import service
from app.modules.cases.models import Case, IdempotencyKey


# AC1 - Create a case
def test_ac1_creates_case_with_payment_id_stage_and_owner(ops_a):
    r = create(ops_a)
    assert r.status_code == 201
    case = r.json()
    assert re.fullmatch(r"AEA-2026-\d{6}", case["payment_id"])  # year from the server clock
    assert case["stage"] == "Requested"
    assert case["owner_user_id"] == case["created_by_user_id"] == ops_a.user_id
    assert case["owner_display_name"] == "ops-a"
    assert (case["version"], case["source"]) == (1, "manual_entry")
    assert case["created_at"] == case["updated_at"] == "2026-10-07T00:00:00Z"


# AC2 - Separate payment obligations
def test_ac2_two_obligations_under_one_reference_get_different_payment_ids(ops_a):
    a = create(ops_a, {**VALID, "subject": "Delivery"}).json()
    b = create(ops_a, {**VALID, "subject": "Marking"}).json()
    assert a["payment_id"] != b["payment_id"]
    assert a["business_reference"] == b["business_reference"] == "SOW-2026-014"
    assert fetch(ops_a, a["id"])["payment_id"] == a["payment_id"]  # reopening keeps the ID


# AC3 - Check submitted values
@pytest.mark.parametrize(
    "payload, bad_field",
    [
        ({**VALID, "business_reference": "R" * 101}, "business_reference"),
        ({k: v for k, v in VALID.items() if k != "description"}, "description"),
        ({**VALID, "description": ""}, "description"),
        ({**VALID, "description": " \n\t "}, "description"),
        ({**VALID, "description": None}, "description"),
        ({k: v for k, v in VALID.items() if k != "subject"}, "subject"),
        ({**VALID, "subject": "   "}, "subject"),
        ({**VALID, "subject": None}, "subject"),
        ({**VALID, "subject": "S" * 201}, "subject"),
        ({**VALID, "work_start_date": "31/12/2026"}, "work_start_date"),
        ({**VALID, "work_start_date": "2026-02-30"}, "work_start_date"),
        (
            {**VALID, "work_start_date": "2026-10-10", "work_end_date": "2026-10-01"},
            "work_end_date",
        ),
        ({**VALID, "approved_hours": -1}, "approved_hours"),
        ({**VALID, "approved_hours": "abc"}, "approved_hours"),
        ({**VALID, "agreed_rate": -0.01}, "agreed_rate"),
        ({**VALID, "agreed_rate": "three hundred"}, "agreed_rate"),
        ({**VALID, "agreed_rate": True}, "agreed_rate"),
        ({**VALID, "agreed_rate": "NaN"}, "agreed_rate"),
    ],
)
def test_ac3_invalid_values_return_field_errors_and_create_nothing(
    ops_a, count_rows, payload, bad_field
):
    r = create(ops_a, payload)
    assert r.status_code == 422
    assert error_of(r)["code"] == "VALIDATION_ERROR"
    assert f"body.{bad_field}" in error_of(r)["fields"]
    assert r.json()["request_id"] == r.headers["x-request-id"]
    assert count_rows(Case) == 0


def test_ac3_field_messages_help_the_user_without_echoing_input(ops_a):
    r = create(ops_a, {"subject": "", "approved_hours": "-3", "agreed_rate": "secret-value"})
    fields = error_of(r)["fields"]
    assert fields["body.description"] == "This field is required."
    assert fields["body.subject"] == "Enter at least 1 character(s)."
    assert fields["body.approved_hours"] == "Enter a value of 0 or more."
    assert fields["body.agreed_rate"] == "Enter a number."
    assert "secret-value" not in r.text and "input" not in r.text


def test_ac3_missing_optional_values_stay_null_not_zero(ops_a):
    case = create(
        ops_a, {**VALID, "approved_hours": "", "agreed_rate": None, "ps_code": " "}
    ).json()
    for field in OPTIONAL_FIELDS:
        if field != "business_reference":
            assert case[field] is None, field


# First Demo: a case is created from its subject and description alone
def test_ac1_subject_and_description_are_enough_to_create_a_case(ops_a, ops_b, count_rows):
    r = create(ops_a, MINIMAL)
    assert r.status_code == 201
    case = r.json()
    assert isinstance(case["id"], int)  # numeric ID for the detail and update endpoints
    assert re.fullmatch(r"AEA-2026-\d{6}", case["payment_id"])  # shown to the user
    assert (case["subject"], case["description"]) == (MINIMAL["subject"], MINIMAL["description"])
    assert {field: case[field] for field in OPTIONAL_FIELDS} == dict.fromkeys(OPTIONAL_FIELDS)
    assert (case["stage"], case["version"], case["is_blocked"]) == ("Requested", 1, False)
    assert case["owner_user_id"] == case["created_by_user_id"] == ops_a.user_id
    assert count_rows(Case) == 1

    # A case without a reference reads the same in detail and list, for any colleague.
    assert fetch(ops_b, case["id"]) == case
    assert ops_b.get("/api/cases").json()["items"] == [case]
    created = history(ops_a, case["id"])
    assert [event["event_type"] for event in created] == ["case.created"]


def test_ac1_subject_and_description_are_stored_without_surrounding_spaces(ops_a):
    case = create(ops_a, {"subject": "  Marking  ", "description": "\n Term 3 marking \t"}).json()
    assert (case["subject"], case["description"]) == ("Marking", "Term 3 marking")


@pytest.mark.parametrize("blank", ["", "   ", None])
def test_ac3_optional_fields_sent_blank_or_null_are_stored_as_null(ops_a, blank):
    r = create(ops_a, {**MINIMAL, **dict.fromkeys(OPTIONAL_FIELDS, blank)})
    assert r.status_code == 201
    assert {field: r.json()[field] for field in OPTIONAL_FIELDS} == dict.fromkeys(OPTIONAL_FIELDS)
    with_reference_only = create(ops_a, {**MINIMAL, "business_reference": " SOW-2026-030 "}).json()
    assert with_reference_only["business_reference"] == "SOW-2026-030"


def test_ac3_zero_hours_and_rate_are_kept_as_zero_not_treated_as_missing(ops_a):
    for zero in (0, "0", "0.00"):
        case = create(ops_a, {**MINIMAL, "approved_hours": zero, "agreed_rate": zero}).json()
        assert (case["approved_hours"], case["agreed_rate"]) == ("0.00", "0.00")
        assert fetch(ops_a, case["id"]) == case


def test_ac3_money_is_stored_exactly_and_returned_as_decimal_strings(ops_a):
    case = create(
        ops_a,
        {
            **VALID,
            "work_start_date": "2026-10-01",
            "work_end_date": "2026-10-31",
            "approved_hours": "20",
            "agreed_rate": "300.5",
            "ps_code": "PS76710",
            "expected_pay_cycle": "2026-PP22",
        },
    ).json()
    assert (case["approved_hours"], case["agreed_rate"]) == ("20.00", "300.50")
    assert (case["ps_code"], case["expected_pay_cycle"]) == ("PS76710", "2026-PP22")


# AC4 - Safe retries
def test_ac4_retry_with_same_key_returns_the_same_case(ops_a, count_rows):
    key = new_key()
    first, second = create(ops_a, key=key), create(ops_a, key=key)
    assert (first.status_code, second.status_code) == (201, 200)
    assert first.json() == second.json()
    assert count_rows(Case) == 1
    assert count_rows(AuditEvent) == 1  # no duplicate audit event


def test_ac4_retry_of_a_minimal_case_does_not_create_a_second_one(ops_a, count_rows):
    key = new_key()
    first = create(ops_a, MINIMAL, key=key)
    # Omitted, empty and null all mean "not supplied", so these are the same submission.
    blank = create(ops_a, {**MINIMAL, "business_reference": "", "ps_code": "  "}, key=key)
    null = create(ops_a, {**MINIMAL, "business_reference": None, "approved_hours": None}, key=key)
    assert (first.status_code, blank.status_code, null.status_code) == (201, 200, 200)
    assert first.json() == blank.json() == null.json()
    assert (count_rows(Case), count_rows(IdempotencyKey), count_rows(AuditEvent)) == (1, 1, 1)

    # Adding a reference under the same key is different data, and is refused unchanged.
    changed = create(ops_a, {**MINIMAL, "business_reference": "SOW-2026-030"}, key=key)
    assert (changed.status_code, error_of(changed)["code"]) == (409, "IDEMPOTENCY_KEY_REUSED")
    assert fetch(ops_a, first.json()["id"]) == first.json()
    assert count_rows(Case) == 1


def test_ac4_same_key_with_different_data_is_rejected(ops_a, count_rows):
    key = new_key()
    first = create(ops_a, key=key).json()
    r = create(ops_a, {**VALID, "subject": "Something else"}, key=key)
    assert r.status_code == 409
    assert error_of(r)["code"] == "IDEMPOTENCY_KEY_REUSED"
    assert count_rows(Case) == 1
    assert fetch(ops_a, first["id"]) == first


def test_ac4_new_key_creates_a_separate_case(ops_a, count_rows):
    create(ops_a)
    create(ops_a)
    assert count_rows(Case) == 2


def test_ac4_keys_are_scoped_to_the_signed_in_user(ops_a, ops_b):
    key = new_key()
    a = create(ops_a, key=key).json()
    b = create(ops_b, key=key).json()
    assert a["payment_id"] != b["payment_id"]
    assert (a["owner_user_id"], b["owner_user_id"]) == (ops_a.user_id, ops_b.user_id)


def test_ac4_identical_requests_arriving_together_create_one_case(ops_a, count_rows):
    key = new_key()
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: create(ops_a, key=key), range(4)))
    assert {r.status_code for r in results} <= {200, 201}
    assert len({r.json()["payment_id"] for r in results}) == 1
    assert count_rows(Case) == 1


def test_ac4_missing_or_short_idempotency_key_is_rejected(ops_a, count_rows):
    for headers in ({}, {"Idempotency-Key": "short"}):
        r = ops_a.post("/api/cases", json=VALID, headers=headers)
        assert r.status_code == 422
        assert "header.idempotency-key" in error_of(r)["fields"]
    assert count_rows(Case) == 0


# AC5 - Reopen a saved case
def test_ac5_saved_case_matches_for_creator_and_colleague(ops_a, ops_b):
    created = create(ops_a, {**VALID, "approved_hours": "20", "agreed_rate": "300"}).json()
    assert fetch(ops_a, created["id"]) == created
    assert fetch(ops_b, created["id"]) == created  # shared access, same owner
    assert created["owner_user_id"] == ops_a.user_id


def test_ac5_missing_case_returns_404(ops_a):
    r = ops_a.get("/api/cases/999")
    assert r.status_code == 404
    assert error_of(r)["code"] == "NOT_FOUND"


# AC6 - Save creation details together
@pytest.mark.parametrize(
    "extra",
    [
        {"created_by_user_id": "00000000-0000-4000-8000-000000000001"},
        {"owner_user_id": "00000000-0000-4000-8000-000000000001"},
        {"operations_team_id": "00000000-0000-4000-8000-000000000002"},
        {"created_at": "2001-01-01T00:00:00Z"},
        {"payment_id": "FAKE-1"},
        {"stage": "Paid"},
        {"version": 42},
        {"source": "import"},
    ],
)
def test_ac6_client_cannot_supply_server_controlled_fields(ops_a, count_rows, extra):
    r = create(ops_a, {**VALID, **extra})
    assert r.status_code == 422
    assert error_of(r)["fields"] == {f"body.{next(iter(extra))}": "This field is not accepted."}
    assert count_rows(Case) == 0


def test_ac6_creation_event_records_actor_team_and_source(ops_a, runtime):
    case = create(ops_a).json()
    with runtime["factory"]() as db:
        (event,) = db.scalars(select(AuditEvent)).all()
        row = db.get(Case, case["id"])
    assert (event.entity_kind, event.entity_id) == ("case", str(case["id"]))
    assert event.event_type == "case.created"
    assert event.actor_user_id == runtime["users"]["ops-a"]
    assert event.operations_team_id == runtime["team_id"]
    assert event.before_values == {}
    assert event.after_values == {
        **VALID,
        "payment_id": case["payment_id"],
        "stage": "Requested",
        "owner_user_id": ops_a.user_id,
        "version": 1,
    }
    assert (row.source, case["source"]) == ("manual_entry", "manual_entry")


def test_ac6_failed_save_leaves_no_partial_case(ops_a, count_rows, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("audit write failed")

    key = new_key()
    monkeypatch.setattr(service.audit, "append_event", boom)
    with pytest.raises(RuntimeError):
        create(ops_a, key=key)
    monkeypatch.undo()
    assert (count_rows(Case), count_rows(IdempotencyKey), count_rows(AuditEvent)) == (0, 0, 0)
    # The same submission can be retried once the fault is gone.
    assert create(ops_a, key=key).status_code == 201
    assert count_rows(Case) == 1
