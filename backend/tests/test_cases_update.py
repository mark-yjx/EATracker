"""EA-4 External outcomes and history - backend subtask EA-27."""

import pytest
from case_helpers import MINIMAL, OPTIONAL_FIELDS, VALID, create, error_of, fetch, history, patch
from sqlalchemy import delete, select, update
from sqlalchemy.exc import DBAPIError
from test_phase3_lifecycle_repairs import action, setup_financial

from app.modules.audit.models import AuditEvent
from app.modules.cases import service
from app.modules.cases.models import Case, CaseBlocker


@pytest.fixture
def case(ops_a):
    return create(ops_a, {**VALID, "approved_hours": "20", "agreed_rate": "300"}).json()


# AC1 - Record an external outcome
def test_ac1_colleague_records_outcome_and_owner_is_retained(ops_a, ops_b, case):
    r = patch(
        ops_b,
        case,
        {
            "stage": "Approved",
            "outcome": {
                "source": "Email from programme director",
                "reference": "MSG-4471",
                "note": "Approved as per SOW",
            },
        },
    )
    assert r.status_code == 200
    updated = r.json()
    assert updated["stage"] == "Approved"
    assert updated["owner_user_id"] == ops_a.user_id  # ops-b acted; ops-a still owns it
    assert updated["version"] == case["version"] + 1

    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.outcome_recorded"
    assert (event["actor_user_id"], event["actor_display_name"]) == (ops_b.user_id, "ops-b")
    assert event["details"] == {
        "source": "Email from programme director",
        "reference": "MSG-4471",
        "note": "Approved as per SOW",
    }
    assert event["changes"] == {"stage": {"old": "Requested", "new": "Approved"}}


def test_ac1_outcome_can_be_recorded_without_moving_the_stage(ops_a, case):
    updated = patch(ops_a, case, {"outcome": {"source": "HR phone call"}}).json()
    assert (updated["stage"], updated["version"]) == ("Requested", 2)
    assert history(ops_a, case["id"])[0]["changes"] == {}


def test_ac1_outcome_needs_a_source(ops_a, case):
    assert patch(ops_a, case, {"outcome": {"source": " "}}).status_code == 422
    assert patch(ops_a, case, {"outcome": {"reference": "X"}}).status_code == 422
    assert fetch(ops_a, case["id"]) == case


def test_ac1_plain_stage_change_follows_the_policy(ops_a, case):
    assert case["allowed_next_stages"] == ["Approved"]
    updated = patch(ops_a, case, {"stage": "Approved"}).json()
    assert updated["stage"] == "Approved"
    assert updated["allowed_next_stages"] == ["Requested", "Submitted to HR"]
    # A forward move is saved together with the confirmation that supports it.
    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.outcome_recorded"
    assert event["changes"]["stage"] == {"old": "Requested", "new": "Approved"}
    assert event["details"]["reference"] == "SYN-REF-1"


@pytest.mark.parametrize(
    ("outcome", "field"),
    [(None, "body.outcome"), ({"source": "Approver email"}, "body.outcome.reference")],
)
def test_forward_stage_move_needs_a_sourced_and_referenced_confirmation(
    ops_a, case, outcome, field
):
    body = {"stage": "Approved", "outcome": outcome}
    response = patch(ops_a, case, body)
    assert response.status_code == 422
    assert list(error_of(response)["fields"]) == [field]
    assert fetch(ops_a, case["id"]) == case


def test_backward_stage_move_needs_only_a_reason(ops_a, case):
    approved = patch(ops_a, case, {"stage": "Approved"}).json()
    back = patch(ops_a, approved, {"stage": "Requested", "reason": "Recorded by mistake"})
    assert back.status_code == 200
    assert history(ops_a, case["id"])[0]["event_type"] == "case.stage_changed"


def test_changing_hours_or_rate_after_approval_returns_the_case_to_requested(ops_a, case):
    terms = {"approved_hours": "10", "agreed_rate": "80", "reason": "Terms received"}
    priced = patch(ops_a, case, terms).json()
    approved = patch(ops_a, priced, {"stage": "Approved"}).json()
    held = patch(ops_a, approved, {"ps_code": "PS-1"}).json()
    assert held["stage"] == "Approved"  # other details do not reopen the approval
    refused = patch(
        ops_a, held, {"agreed_rate": "90", "reason": "Rate corrected", "stage": "Submitted to HR"}
    )
    assert refused.status_code == 422 and list(error_of(refused)["fields"]) == ["body.stage"]
    changed = patch(ops_a, held, {"agreed_rate": "90", "reason": "Rate corrected"}).json()
    assert (changed["stage"], changed["agreed_rate"]) == ("Requested", "90.00")
    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.updated" and event["reason"] == "Rate corrected"
    assert event["changes"]["stage"] == {"old": "Approved", "new": "Requested"}

    queue = "/api/cases/attention?kind=reapproval_required"
    assert patch(ops_a, changed, {"description": "Payroll asked for an update"}).status_code == 200
    page = ops_a.get(queue).json()
    assert page["total"] == page["counts"]["reapproval_required"] == 1
    [item] = page["items"]
    assert item["case_id"] == case["id"]
    assert any(
        "agreed rate" in entry["text"]
        for entry in item["reasons"]
        if entry["code"] == "reapproval_required"
    )
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    assert patch(ops_a, current, {"stage": "Approved"}).status_code == 200
    assert ops_a.get(queue).json()["total"] == 0


# AC2 - Record the committed change
def test_ac2_field_update_records_actor_time_old_and_new_values(ops_a, ops_b, case, runtime):
    runtime["clock"].advance(90)
    r = patch(ops_b, case, {"ps_code": "PS76710", "subject": "Updated"})
    assert r.status_code == 200
    assert r.json()["updated_at"] == "2026-10-07T00:01:30Z"
    assert r.json()["created_at"] == "2026-10-07T00:00:00Z"
    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.updated"
    assert event["actor_user_id"] == ops_b.user_id
    assert event["occurred_at"] == "2026-10-07T00:01:30Z"  # server clock, not client input
    assert event["case_version"] == r.json()["version"] == case["version"] + 1
    assert event["changes"] == {
        "ps_code": {"old": None, "new": "PS76710"},
        "subject": {"old": VALID["subject"], "new": "Updated"},
    }


@pytest.mark.parametrize(
    "field, value, old", [("approved_hours", "24", "20.00"), ("agreed_rate", "310", "300.00")]
)
def test_ac2_changing_hours_or_rate_needs_a_reason(ops_a, case, field, value, old):
    r = patch(ops_a, case, {field: value})
    assert r.status_code == 422
    assert list(error_of(r)["fields"]) == ["body.reason"]
    assert fetch(ops_a, case["id"]) == case

    r = patch(ops_a, case, {field: value, "reason": "Approver confirmed"})
    assert r.status_code == 200
    event = history(ops_a, case["id"])[0]
    assert event["reason"] == "Approver confirmed"
    assert event["changes"][field]["old"] == old


def test_ac2_case_and_audit_event_are_saved_together_or_not_at_all(
    ops_a, case, count_rows, monkeypatch
):
    def boom(*args, **kwargs):
        raise RuntimeError("audit write failed")

    monkeypatch.setattr(service.audit, "append_event", boom)
    with pytest.raises(RuntimeError):
        patch(ops_a, case, {"stage": "Approved"})
    monkeypatch.undo()
    assert fetch(ops_a, case["id"]) == case  # stage change rolled back
    assert count_rows(AuditEvent) == 1


def test_ac2_update_with_no_actual_change_is_rejected(ops_a, case, count_rows):
    r = patch(ops_a, case, {"approved_hours": "20.00"})
    assert r.status_code == 400
    assert error_of(r)["code"] == "NO_CHANGES"
    assert patch(ops_a, case, {}).status_code == 400
    assert count_rows(AuditEvent) == 1


def test_ac2_update_validates_values_like_creation(ops_a, case):
    assert patch(ops_a, case, {"approved_hours": -5, "reason": "x"}).status_code == 422
    assert patch(ops_a, case, {"description": ""}).status_code == 422
    assert patch(ops_a, case, {"business_reference": "R" * 101}).status_code == 422
    r = patch(ops_a, case, {"work_start_date": "2026-10-10", "work_end_date": "2026-10-01"})
    assert r.status_code == 422
    assert "body.work_end_date" in error_of(r)["fields"]
    assert fetch(ops_a, case["id"]) == case


@pytest.mark.parametrize(
    "field",
    ["payment_id", "owner_user_id", "version", "created_at", "operations_team_id", "unknown"],
)
def test_ac2_fields_outside_the_allowed_set_are_rejected(ops_a, case, field):
    r = patch(ops_a, case, {field: "1"})
    assert r.status_code == 422
    assert error_of(r)["fields"] == {f"body.{field}": "This field is not accepted."}
    assert fetch(ops_a, case["id"]) == case


def test_ac2_optional_value_can_be_cleared_back_to_null(ops_a, case):
    c = patch(ops_a, case, {"ps_code": "PS1"}).json()
    c = patch(ops_a, c, {"ps_code": None}).json()
    assert c["ps_code"] is None


# AC3 - Preserve previous history
def test_ac3_corrections_add_events_and_keep_earlier_ones(ops_a, case):
    c1 = patch(ops_a, case, {"stage": "Approved"}).json()
    c2 = patch(ops_a, c1, {"stage": "Requested", "reason": "Recorded by mistake"}).json()
    events = history(ops_a, case["id"])
    assert [e["event_type"] for e in events] == [
        "case.stage_changed",
        "case.outcome_recorded",
        "case.created",
    ]
    assert events[0]["reason"] == "Recorded by mistake"
    assert [e["case_version"] for e in events] == [3, 2, 1]
    assert (events[2]["changes"], events[2]["details"]) == ({}, {})
    assert c2["stage"] == "Requested"


def test_ac3_history_has_no_edit_or_delete_api(ops_a, case):
    url = f"/api/cases/{case['id']}/history"
    for method in (ops_a.put, ops_a.patch, ops_a.delete, ops_a.post):
        assert method(url).status_code == 405
    assert ops_a.delete(f"/api/cases/{case['id']}").status_code == 405


def test_ac3_database_rejects_editing_or_deleting_case_events(runtime, case, count_rows):
    """Case history lives in the shared audit table, which the database keeps append-only."""
    for statement in (update(AuditEvent).values(reason="tampered"), delete(AuditEvent)):
        with runtime["factory"]() as db:
            with pytest.raises(DBAPIError):
                db.execute(statement)
            db.rollback()
    with runtime["factory"]() as db:
        assert db.scalar(select(AuditEvent.reason)) is None
    assert count_rows(AuditEvent) == 1


# AC4 - Reject conflicting edits
def test_ac4_stale_version_is_rejected_and_returns_the_current_case(ops_a, ops_b, case, count_rows):
    winner = patch(ops_a, case, {"stage": "Approved"}).json()
    events_before = count_rows(AuditEvent)

    stale = patch(ops_b, case, {"ps_code": "PS1"})  # still sends version 1
    assert stale.status_code == 409
    assert error_of(stale)["code"] == "CASE_VERSION_CONFLICT"
    assert error_of(stale)["current"] == winner  # the UI can show the latest version
    assert stale.json()["request_id"]
    assert fetch(ops_a, case["id"]) == winner  # nothing overwritten
    assert count_rows(AuditEvent) == events_before  # no successful-change event


def test_ac4_expected_version_is_required(ops_a, case):
    r = ops_a.patch(f"/api/cases/{case['id']}", json={"ps_code": "PS1"})
    assert r.status_code == 422
    assert error_of(r)["fields"] == {"body.expected_version": "This field is required."}
    assert fetch(ops_a, case["id"]) == case


def test_ac4_true_race_between_read_and_write_is_caught(
    ops_a, case, runtime, count_rows, monkeypatch
):
    """Both requests read version 1; the second write must fail, not overwrite."""
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL: SQLite allows only one writer at a time")
    real_load = service._load_current

    def load_then_let_someone_else_win(db, team_id, case_id, expected_version, *rest):
        loaded = real_load(db, team_id, case_id, expected_version, *rest)
        with runtime["factory"]() as other:
            rival = other.get(Case, case_id)
            rival.ps_code = "RIVAL"
            other.commit()
        return loaded

    monkeypatch.setattr(service, "_load_current", load_then_let_someone_else_win)
    r = patch(ops_a, case, {"stage": "Approved"})
    monkeypatch.undo()
    assert r.status_code == 409
    current = fetch(ops_a, case["id"])
    assert (current["ps_code"], current["stage"]) == ("RIVAL", "Requested")
    assert error_of(r)["current"] == current
    assert count_rows(AuditEvent) == 1


# AC6 - Enforce permitted updates
@pytest.mark.parametrize("target", ["Paid", "Submitted to HR", "Reconciled"])
def test_ac6_disallowed_transition_is_rejected_with_guidance(ops_a, case, count_rows, target):
    r = patch(ops_a, case, {"stage": target})
    if target in {"Paid", "Reconciled"}:
        assert r.status_code == 409
        assert error_of(r)["code"] == "FINANCIAL_ACTION_REQUIRED"
    else:
        assert r.status_code == 422
        assert error_of(r)["code"] == "TRANSITION_NOT_ALLOWED"
        assert error_of(r)["allowed_next_stages"] == ["Approved"]
    assert fetch(ops_a, case["id"]) == case
    assert count_rows(AuditEvent) == 1


def test_ac6_moving_to_the_same_stage_is_rejected(ops_a, case):
    assert patch(ops_a, case, {"stage": "Requested"}).status_code == 422


def test_ac6_reconciled_cannot_be_set_manually_even_from_paid(ops_a, runtime):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    confirmed = action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id])
    assert confirmed.status_code == 200, confirmed.text
    current = fetch(ops_a, case["id"])
    assert current["stage"] == "Paid"
    for body in ({"stage": "Reconciled"}, {"stage": "Reconciled", "outcome": {"source": "x"}}):
        response = patch(ops_a, current, body)
        assert response.status_code == 409
        assert error_of(response)["code"] == "FINANCIAL_ACTION_REQUIRED"
    assert fetch(ops_a, case["id"]) == current


def test_ac6_moving_backwards_needs_a_reason(ops_a, case):
    c = patch(ops_a, case, {"stage": "Approved"}).json()
    r = patch(ops_a, c, {"stage": "Requested"})
    assert r.status_code == 422
    assert list(error_of(r)["fields"]) == ["body.reason"]
    assert fetch(ops_a, case["id"]) == c


def test_ac6_rejected_stage_move_does_not_save_other_fields_either(ops_a, case):
    r = patch(ops_a, case, {"ps_code": "PS1", "stage": "Paid"})
    assert r.status_code == 409
    assert error_of(r)["code"] == "FINANCIAL_ACTION_REQUIRED"
    assert fetch(ops_a, case["id"]) == case


def test_ac6_no_named_person_is_required_and_unknown_stage_is_rejected(ops_a, case):
    r = patch(ops_a, case, {"stage": "Signed off by Sara"})
    assert r.status_code == 422
    assert error_of(r)["fields"] == {"body.stage": "Choose one of the allowed values."}


def test_missing_case_returns_404(ops_a):
    assert ops_a.get("/api/cases/999/history").status_code == 404
    r = ops_a.patch("/api/cases/999", json={"expected_version": 1, "stage": "Approved"})
    assert r.status_code == 404
    assert error_of(r)["code"] == "NOT_FOUND"


# Workspace list reflects updates
def test_stage_filter_and_ordering_follow_updates(ops_a, case, runtime):
    other = create(ops_a, {**VALID, "subject": "Second case"}).json()
    runtime["clock"].advance(60)
    patch(ops_a, case, {"stage": "Approved"})

    listed = ops_a.get("/api/cases").json()["items"]
    assert [c["id"] for c in listed] == [case["id"], other["id"]]  # most recently updated first
    approved = ops_a.get("/api/cases?stage=Approved").json()
    assert [c["id"] for c in approved["items"]] == [case["id"]]
    requested = ops_a.get("/api/cases?stage=Requested").json()
    assert [c["id"] for c in requested["items"]] == [other["id"]]


# Completing a case later (first Demo): created from subject and description only,
# then filled in through the same versioned PATCH.
@pytest.fixture
def minimal(ops_a):
    return create(ops_a, MINIMAL).json()


def test_details_added_later_keep_payment_id_owner_and_stage(
    ops_a, ops_b, minimal, count_rows, runtime
):
    runtime["clock"].advance(120)
    r = patch(
        ops_b,
        minimal,
        {
            "business_reference": " SOW-2026-030 ",
            "work_start_date": "2026-10-01",
            "work_end_date": "2026-10-31",
            "expected_pay_cycle": "2026-PP22",
            "ps_code": "PS76710",
            "chartfield": "CF-1001",
        },
    )
    assert r.status_code == 200
    updated = r.json()
    assert updated["business_reference"] == "SOW-2026-030"
    # A colleague completed it: same record, same Payment ID, owner and stage.
    for field in ("id", "payment_id", "owner_user_id", "created_by_user_id", "stage", "created_at"):
        assert updated[field] == minimal[field], field
    assert (updated["version"], updated["updated_at"]) == (2, "2026-10-07T00:02:00Z")
    assert (updated["is_blocked"], updated["open_blockers"]) == (False, [])
    assert (count_rows(Case), count_rows(CaseBlocker)) == (1, 0)
    assert fetch(ops_a, minimal["id"]) == updated

    event = history(ops_a, minimal["id"])[0]
    assert (event["event_type"], event["actor_user_id"]) == ("case.updated", ops_b.user_id)
    assert event["changes"]["business_reference"] == {"old": None, "new": "SOW-2026-030"}
    assert set(event["changes"]) == {
        "business_reference",
        "work_start_date",
        "work_end_date",
        "expected_pay_cycle",
        "ps_code",
        "chartfield",
    }
    # The reference added later can be searched like any other.
    found = ops_a.get("/api/cases", params={"q": "sow-2026-030"}).json()
    assert [c["id"] for c in found["items"]] == [minimal["id"]]


def test_case_without_a_reference_can_be_read_searched_and_updated(ops_a, minimal):
    by_subject = ops_a.get("/api/cases", params={"q": "marking"}).json()
    assert [c["id"] for c in by_subject["items"]] == [minimal["id"]]
    assert ops_a.get("/api/cases", params={"q": "SOW"}).json()["total"] == 0

    edited = patch(ops_a, minimal, {"ps_code": "PS1", "subject": "Marking - term 4"})
    assert edited.status_code == 200
    moved = patch(ops_a, edited.json(), {"stage": "Approved"})
    assert moved.status_code == 200
    current = fetch(ops_a, minimal["id"])
    assert (current["business_reference"], current["ps_code"]) == (None, "PS1")
    assert (current["stage"], current["version"]) == ("Approved", 3)
    assert current["payment_id"] == minimal["payment_id"]


def test_fields_that_are_not_sent_keep_their_values(ops_a, case):
    updated = patch(ops_a, case, {"ps_code": "PS1"}).json()
    for field in ("subject", "description", "business_reference", "approved_hours", "agreed_rate"):
        assert updated[field] == case[field], field


@pytest.mark.parametrize("blank", [None, "", "   "])
def test_optional_field_sent_as_null_or_blank_is_cleared(ops_a, case, blank):
    r = patch(ops_a, case, {"business_reference": blank})
    assert r.status_code == 200
    cleared = r.json()
    assert cleared["business_reference"] is None
    assert (cleared["subject"], cleared["approved_hours"]) == (case["subject"], "20.00")
    event = history(ops_a, case["id"])[0]
    assert event["changes"] == {"business_reference": {"old": "SOW-2026-014", "new": None}}
    # Clearing a value that is already empty changes nothing.
    again = patch(ops_a, cleared, {"business_reference": blank})
    assert (again.status_code, error_of(again)["code"]) == (400, "NO_CHANGES")


def test_every_optional_field_can_be_cleared_with_null(ops_a):
    full = create(
        ops_a,
        {
            **VALID,
            "approved_hours": "20",
            "agreed_rate": "300",
            "work_start_date": "2026-10-01",
            "work_end_date": "2026-10-31",
            "expected_pay_cycle": "2026-PP22",
            "ps_code": "PS76710",
            "chartfield": "CF-1001",
        },
    ).json()
    r = patch(
        ops_a, full, {**dict.fromkeys(OPTIONAL_FIELDS), "reason": "Entered on the wrong case"}
    )
    assert r.status_code == 200
    assert {field: r.json()[field] for field in OPTIONAL_FIELDS} == dict.fromkeys(OPTIONAL_FIELDS)
    assert (r.json()["subject"], r.json()["payment_id"]) == (full["subject"], full["payment_id"])


@pytest.mark.parametrize("field", ["subject", "description"])
@pytest.mark.parametrize("value", [None, "", "   "])
def test_subject_and_description_cannot_be_cleared(ops_a, minimal, count_rows, field, value):
    r = patch(ops_a, minimal, {field: value, "ps_code": "PS1"})
    assert r.status_code == 422
    assert list(error_of(r)["fields"]) == [f"body.{field}"]
    assert fetch(ops_a, minimal["id"]) == minimal  # the valid part was not saved either
    assert count_rows(AuditEvent) == 1


@pytest.mark.parametrize("field", ["approved_hours", "agreed_rate"])
def test_hours_or_rate_supplied_for_the_first_time_needs_a_reason(ops_a, minimal, field):
    r = patch(ops_a, minimal, {field: "20"})
    assert r.status_code == 422
    assert list(error_of(r)["fields"]) == ["body.reason"]
    assert fetch(ops_a, minimal["id"]) == minimal

    r = patch(ops_a, minimal, {field: "20", "reason": "From the signed SOW"})
    assert r.status_code == 200
    assert r.json()[field] == "20.00"
    event = history(ops_a, minimal["id"])[0]
    assert event["changes"] == {field: {"old": None, "new": "20.00"}}
    assert event["reason"] == "From the signed SOW"


@pytest.mark.parametrize("field", ["approved_hours", "agreed_rate"])
def test_zero_is_saved_as_zero_and_is_different_from_null(ops_a, minimal, field):
    zero = patch(ops_a, minimal, {field: 0, "reason": "Confirmed as unpaid"})
    assert zero.status_code == 200
    assert zero.json()[field] == "0.00"
    assert history(ops_a, minimal["id"])[0]["changes"] == {field: {"old": None, "new": "0.00"}}

    # Zero is a value: sending it again changes nothing, and null clears it.
    same = patch(ops_a, zero.json(), {field: "0.00", "reason": "x"})
    assert (same.status_code, error_of(same)["code"]) == (400, "NO_CHANGES")
    cleared = patch(ops_a, zero.json(), {field: None, "reason": "Entered by mistake"})
    assert cleared.status_code == 200
    assert cleared.json()[field] is None
    assert history(ops_a, minimal["id"])[0]["changes"] == {field: {"old": "0.00", "new": None}}


def test_stale_version_while_completing_a_case_saves_nothing(ops_a, ops_b, minimal, count_rows):
    winner = patch(ops_a, minimal, {"business_reference": "SOW-2026-030"}).json()
    events = count_rows(AuditEvent)

    stale = patch(ops_b, minimal, {"business_reference": "SOW-2026-999", "ps_code": "PS9"})
    assert stale.status_code == 409
    assert error_of(stale)["code"] == "CASE_VERSION_CONFLICT"
    assert error_of(stale)["current"] == winner
    assert fetch(ops_a, minimal["id"]) == winner
    assert count_rows(AuditEvent) == events

    # With the latest version the same draft is accepted, on the same Payment ID.
    retry = patch(ops_b, winner, {"business_reference": "SOW-2026-999", "ps_code": "PS9"})
    assert retry.status_code == 200
    assert (retry.json()["payment_id"], retry.json()["version"]) == (minimal["payment_id"], 3)


def test_invalid_value_while_completing_a_case_saves_nothing(ops_a, minimal, count_rows):
    r = patch(
        ops_a,
        minimal,
        {
            "business_reference": "SOW-2026-030",
            "work_start_date": "2026-10-10",
            "work_end_date": "2026-10-01",
        },
    )
    assert r.status_code == 422
    assert "body.work_end_date" in error_of(r)["fields"]
    assert fetch(ops_a, minimal["id"]) == minimal
    assert count_rows(AuditEvent) == 1
