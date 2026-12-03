"""EA-48: one current next action per case, with a sourced deadline.

Any Operations colleague in the team maintains the action; responsibility
follows the case owner. The due state compares the date-only deadline with
today in Australia/Sydney. Completing an action keeps it in history and changes
nothing else on the case.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier

import pytest
from case_helpers import MINIMAL, add_blocker, create, error_of, fetch, history, patch
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session
from test_case_handover import _add_user, transfer

from app.modules.accounts.models import UserCapability
from app.modules.cases import service
from app.modules.cases.models import CaseAction

SOURCE = "Client email, 6 Oct"


@pytest.fixture
def case(ops_a):
    return create(ops_a, MINIMAL).json()


def add(api, case, description="Contact finance", deadline=None, source=None, **extra):
    body = {"description": description, **extra}
    if deadline is not None:
        body["deadline"] = deadline
    if source is not None:
        body["deadline_source"] = source
    return api.post(f"/api/cases/{case['id']}/actions", json=body)


def edit(api, case, action, body):
    return api.patch(f"/api/cases/{case['id']}/actions/{action['id']}", json=body)


def complete(api, case, action, **body):
    return api.post(f"/api/cases/{case['id']}/actions/{action['id']}/complete", json=body)


def actions(api, case):
    return api.get(f"/api/cases/{case['id']}/actions").json()


def at(runtime, iso):
    runtime["clock"].current = datetime.fromisoformat(iso)


# Recording the current action
def test_a_case_starts_without_an_action(ops_a, case):
    assert case["current_action"] is None
    assert actions(ops_a, case) == []


def test_a_colleague_records_the_current_action_with_a_sourced_deadline(ops_a, ops_b, case):
    r = add(ops_b, case, deadline="2026-10-09", source=SOURCE)
    assert r.status_code == 201, r.text
    action = r.json()
    assert {k: action[k] for k in ("description", "deadline", "deadline_source", "status")} == {
        "description": "Contact finance",
        "deadline": "2026-10-09T12:59:00Z",
        "deadline_source": SOURCE,
        "status": "active",
    }
    # Responsibility follows the case owner, not whoever recorded it.
    assert (action["responsible_user_id"], action["responsible_display_name"]) == (
        ops_a.user_id,
        "ops-a",
    )
    assert (action["created_by_user_id"], action["case_version"]) == (ops_b.user_id, 2)
    assert action["due_state"] == "due"
    assert action["due_evaluation"] == {
        "evaluated_on": "2026-10-07",
        "timezone": "Australia/Sydney",
        "rule_version": "due-v2-minute",
        "evaluated_at": "2026-10-07T00:00:00Z",
    }
    latest = fetch(ops_a, case["id"])
    assert latest["current_action"] == action
    listed = ops_a.get("/api/cases").json()["items"][0]
    assert listed["current_action"] == action


@pytest.mark.parametrize(
    "deadline, state",
    [
        (None, "no_deadline"),
        ("2026-10-08", "due"),
        ("2026-10-07", "due_today"),
        ("2026-10-06", "overdue"),
    ],
)
def test_due_state_follows_the_deadline_with_no_early_warning(ops_a, case, deadline, state):
    action = add(ops_a, case, deadline=deadline, source=SOURCE if deadline else None).json()
    assert action["due_state"] == state


@pytest.mark.parametrize(
    "deadline, source, field",
    [
        ("2026-10-09", None, "deadline_source"),
        (None, SOURCE, "deadline"),
        ("2026-10-09", "  ", "deadline_source"),
    ],
)
def test_a_deadline_and_its_source_go_together(ops_a, case, deadline, source, field):
    body = {"description": "Contact finance", "deadline": deadline, "deadline_source": source}
    r = ops_a.post(f"/api/cases/{case['id']}/actions", json=body)
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")
    assert f"body.{field}" in error_of(r)["fields"]


@pytest.mark.parametrize("body", [{}, {"description": ""}, {"description": "x" * 501}])
def test_the_description_is_required(ops_a, case, body):
    r = ops_a.post(f"/api/cases/{case['id']}/actions", json=body)
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")


def test_only_one_action_is_current_and_a_retry_is_safe(ops_a, ops_b, case, count_rows):
    first = add(ops_a, case).json()
    for api in (ops_a, ops_b):
        r = add(api, case, description="Something else")
        assert (r.status_code, error_of(r)["code"]) == (409, "ACTION_ALREADY_ACTIVE")
        assert error_of(r)["current"]["id"] == first["id"]
    assert count_rows(CaseAction) == 1


# Editing and completing
def test_the_active_action_can_be_edited_and_the_change_is_in_history(ops_a, ops_b, case):
    action = add(ops_a, case).json()
    r = edit(ops_b, case, action, {"deadline": "2026-10-12", "deadline_source": SOURCE})
    assert r.status_code == 200, r.text
    edited = r.json()
    assert (edited["deadline"], edited["updated_by_user_id"]) == (
        "2026-10-12T12:59:00Z",
        ops_b.user_id,
    )
    r = edit(ops_a, case, edited, {"deadline": None, "deadline_source": None})
    assert (r.status_code, r.json()["due_state"]) == (200, "no_deadline")
    event = history(ops_a, case["id"])[1]
    assert event["event_type"] == "case.action_updated"
    assert event["changes"] == {
        "action_deadline": {"old": None, "new": "2026-10-12T12:59:00Z"},
        "action_deadline_source": {"old": None, "new": SOURCE},
    }
    assert event["details"] == {"action_id": action["id"], "responsible_user_id": ops_a.user_id}
    assert event["actor_user_id"] == ops_b.user_id


def test_editing_keeps_the_deadline_sourced_and_must_change_something(ops_a, case):
    action = add(ops_a, case, deadline="2026-10-12", source=SOURCE).json()
    r = edit(ops_a, case, action, {"deadline": None})
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")
    r = edit(ops_a, case, action, {"description": "Contact finance"})
    assert (r.status_code, error_of(r)["code"]) == (400, "NO_CHANGES")
    r = edit(ops_a, case, action, {"description": None})
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")


def test_completing_ends_the_due_indication_and_changes_nothing_else(ops_a, ops_b, case, runtime):
    blocker = add_blocker(ops_a, case["id"]).json()
    action = add(ops_a, case, deadline="2026-10-01", source=SOURCE).json()
    before = fetch(ops_a, case["id"])
    runtime["clock"].advance(60)
    r = complete(ops_b, case, action, note="Finance confirmed by phone")
    assert r.status_code == 200, r.text
    done = r.json()
    assert (done["status"], done["due_state"], done["due_evaluation"]) == ("completed", None, None)
    assert (done["completed_by_user_id"], done["completed_at"], done["completion_note"]) == (
        ops_b.user_id,
        "2026-10-07T00:01:00Z",
        "Finance confirmed by phone",
    )
    after = fetch(ops_a, case["id"])
    assert after["current_action"] is None
    for field in ("stage", "approved_hours", "agreed_rate", "owner_user_id", "is_blocked"):
        assert after[field] == before[field], field
    assert [b["id"] for b in after["open_blockers"]] == [blocker["id"]]
    event = history(ops_a, case["id"])[0]
    assert (event["event_type"], event["reason"]) == (
        "case.action_completed",
        "Finance confirmed by phone",
    )


def test_a_completed_action_stays_in_history_and_a_new_one_can_follow(ops_a, case):
    first = add(ops_a, case).json()
    complete(ops_a, case, first)
    second = add(ops_a, case, description="Chase HR").json()
    listed = actions(ops_a, case)
    assert [(a["id"], a["status"]) for a in listed] == [
        (second["id"], "active"),
        (first["id"], "completed"),
    ]
    r = complete(ops_a, case, first)
    assert (r.status_code, error_of(r)["code"]) == (409, "ACTION_ALREADY_COMPLETED")
    r = edit(ops_a, case, first, {"description": "Changed"})
    assert (r.status_code, error_of(r)["code"]) == (409, "ACTION_COMPLETED")


def test_unknown_or_other_case_actions_are_not_found(ops_a, case):
    other = create(ops_a, MINIMAL).json()
    action = add(ops_a, other).json()
    r = edit(ops_a, case, action, {"description": "x"})
    assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")


# Responsibility across a transfer
def test_a_transfer_moves_current_responsibility_but_not_history(
    runtime, sign_in, ops_a, ops_b, case
):
    _add_user(runtime, "ops-supervisor", ["operations", "case_supervisor"])
    supervisor = sign_in("ops-supervisor")
    old = add(ops_a, case, description="Collect timesheet").json()
    complete(ops_a, case, old)
    current = add(ops_a, case).json()
    moved = transfer(supervisor, fetch(ops_a, case["id"]), ops_b.user_id).json()
    assert moved["current_action"]["responsible_user_id"] == ops_b.user_id
    listed = {a["id"]: a for a in actions(ops_a, case)}
    assert listed[current["id"]]["responsible_user_id"] == ops_b.user_id
    assert listed[old["id"]]["responsible_user_id"] == ops_a.user_id  # who it was when completed
    recorded = [e for e in history(ops_a, case["id"]) if e["event_type"] == "case.action_recorded"]
    assert {e["details"]["responsible_user_id"] for e in recorded} == {ops_a.user_id}


# Access, versions and failures
def test_actions_follow_operations_team_access(client, ops_a, admin, foreign_ops, case):
    url = f"/api/cases/{case['id']}/actions"
    r = client.post(url, json={"description": "x"}, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (401, "UNAUTHENTICATED")
    assert admin.post(url, json={"description": "x"}).status_code == 403
    for r in (foreign_ops.post(url, json={"description": "x"}), foreign_ops.get(url)):
        assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")
    r = ops_a.client.post(url, json={"description": "x"}, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (403, "CSRF_FAILED")


def test_revoking_operations_access_stops_action_writes(ops_a, ops_b, case, runtime):
    action = add(ops_a, case).json()
    with runtime["factory"]() as db:
        db.execute(
            UserCapability.__table__.delete().where(
                UserCapability.user_id == runtime["users"]["ops-b"]
            )
        )
        db.commit()
    r = complete(ops_b, case, action)
    assert r.status_code in (401, 403)
    assert fetch(ops_a, case["id"])["current_action"]["status"] == "active"


def test_a_stale_case_version_is_a_conflict(ops_a, case):
    patch(ops_a, case, {"business_reference": "SOW-1"})
    r = add(ops_a, case, expected_version=case["version"])
    assert (r.status_code, error_of(r)["code"]) == (409, "CASE_VERSION_CONFLICT")


def test_a_failed_save_records_no_action_and_no_history(ops_a, case, count_rows, monkeypatch):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    r = add(ops_a, case)
    monkeypatch.undo()
    assert (r.status_code, error_of(r)["code"]) == (503, "SERVICE_UNAVAILABLE")
    assert count_rows(CaseAction) == 0
    assert len(history(ops_a, case["id"])) == 1


# Sydney dates
def test_due_today_starts_at_sydney_midnight(ops_a, sign_in, runtime, case):
    add(ops_a, case, deadline="2026-10-08", source=SOURCE)
    at(runtime, "2026-10-07T12:59:59+00:00")  # 23:59:59 on 7 Oct in Sydney (UTC+11)
    action = fetch(sign_in("ops-b"), case["id"])["current_action"]
    assert (action["due_state"], action["due_evaluation"]["evaluated_on"]) == ("due", "2026-10-07")
    at(runtime, "2026-10-07T13:00:00+00:00")  # midnight in Sydney, still 7 Oct in UTC
    action = fetch(sign_in("ops-b"), case["id"])["current_action"]
    assert (action["due_state"], action["due_evaluation"]["evaluated_on"]) == (
        "due_today",
        "2026-10-08",
    )
    at(runtime, "2026-10-08T13:00:00+00:00")
    assert fetch(sign_in("ops-b"), case["id"])["current_action"]["due_state"] == "overdue"


def test_the_sydney_date_is_right_across_daylight_saving(ops_a, sign_in, runtime, case):
    add(ops_a, case, deadline="2027-04-05", source=SOURCE)
    at(runtime, "2027-04-04T13:30:00+00:00")  # 23:30 on 4 Apr in Sydney (UTC+10 after DST)
    assert fetch(sign_in("ops-b"), case["id"])["current_action"]["due_state"] == "due"
    at(runtime, "2027-04-04T14:00:00+00:00")
    assert fetch(sign_in("ops-b"), case["id"])["current_action"]["due_state"] == "due_today"


# PostgreSQL: concurrent writers
def _postgres(runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks and independent concurrent writers")


def test_pg_two_colleagues_recording_at_once_create_one_action(
    ops_a, ops_b, case, runtime, count_rows, monkeypatch
):
    _postgres(runtime)
    barrier, locked_case = Barrier(2), service._locked_case

    def arrive_together(*args, **kwargs):
        barrier.wait(timeout=5)
        return locked_case(*args, **kwargs)

    monkeypatch.setattr(service, "_locked_case", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [
            pool.submit(add, api, case, description=name)
            for api, name in ((ops_a, "A"), (ops_b, "B"))
        ]
        responses = [future.result(timeout=10) for future in pending]
    monkeypatch.undo()
    assert sorted(r.status_code for r in responses) == [201, 409]
    assert count_rows(CaseAction) == 1


def test_pg_completing_and_editing_at_once_leave_one_consistent_result(
    ops_a, ops_b, case, runtime, monkeypatch
):
    _postgres(runtime)
    action = add(ops_a, case).json()
    barrier, locked_case = Barrier(2), service._locked_case

    def arrive_together(*args, **kwargs):
        barrier.wait(timeout=5)
        return locked_case(*args, **kwargs)

    monkeypatch.setattr(service, "_locked_case", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        done = pool.submit(complete, ops_a, case, action)
        edited = pool.submit(edit, ops_b, case, action, {"description": "Edited"})
        results = done.result(timeout=10), edited.result(timeout=10)
    monkeypatch.undo()
    assert results[0].status_code == 200
    # Either the edit ran first (then completion), or it found the action completed.
    assert results[1].status_code in (200, 409)
    final = actions(ops_a, case)[0]
    assert final["status"] == "completed"
    expected = "Edited" if results[1].status_code == 200 else "Contact finance"
    assert final["description"] == expected
