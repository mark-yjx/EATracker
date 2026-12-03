"""EA-4 AC5 - blockers are kept separate from the lifecycle stage."""

import pytest
from case_helpers import VALID, add_blocker, create, edit_blocker, error_of, fetch, history, patch


@pytest.fixture
def case(ops_a):
    return create(ops_a, VALID).json()


def test_new_case_is_not_blocked(case):
    assert (case["is_blocked"], case["open_blockers"]) == (False, [])


def test_browser_blocker_writes_reject_stale_versions_without_a_second_event(ops_a, case):
    url = f"/api/cases/{case['id']}/blockers"
    payload = {"expected_version": case["version"], "description": "Browser blocker"}
    created = ops_a.post(url, json=payload)
    assert created.status_code == 201
    blocker = created.json()
    assert ops_a.post(url, json=payload).status_code == 409
    for change in (
        {"description": "Stale edit"},
        {
            "resolved": True,
            "submission_id": "stale",
            "resolution_note": "Evidence received",
            "evidence_reference": "HR-1",
        },
    ):
        response = ops_a.patch(
            f"{url}/{blocker['id']}", json={"expected_version": case["version"], **change}
        )
        assert response.status_code == 409
        assert response.json()["error"]["current"]["version"] == blocker["case_version"]
    current = fetch(ops_a, case["id"])
    assert len(current["open_blockers"]) == 1
    assert current["open_blockers"][0]["description"] == "Browser blocker"
    assert len(history(ops_a, case["id"])) == 2


def test_ac5_adding_a_blocker_keeps_the_stage(ops_a, ops_b, case):
    r = add_blocker(ops_b, case["id"])
    assert r.status_code == 201
    blocker = r.json()
    assert (blocker["description"], blocker["is_resolved"]) == ("Waiting for HR", False)
    assert blocker["created_by_user_id"] == ops_b.user_id

    current = fetch(ops_a, case["id"])
    assert (current["stage"], current["is_blocked"]) == ("Requested", True)
    assert current["open_blockers"][0]["id"] == blocker["id"]
    assert current["version"] == blocker["case_version"] == case["version"] + 1
    assert current["owner_user_id"] == ops_a.user_id

    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.blocker_added"
    assert event["actor_user_id"] == ops_b.user_id
    assert event["changes"] == {"blocker_description": {"old": None, "new": "Waiting for HR"}}
    assert event["details"] == {"blocker_id": blocker["id"], "blocker_kind": "ordinary"}
    assert event["case_version"] == blocker["case_version"]


def test_ac5_revising_a_blocker_is_logged_and_keeps_the_stage(ops_a, case):
    blocker = add_blocker(ops_a, case["id"]).json()
    r = edit_blocker(ops_a, case["id"], blocker["id"], {"description": "Waiting for Salaries"})
    assert r.status_code == 200
    current = fetch(ops_a, case["id"])
    assert current["stage"] == "Requested"
    assert current["open_blockers"][0]["description"] == "Waiting for Salaries"
    event = history(ops_a, case["id"])[0]
    assert (event["event_type"], event["details"]) == (
        "case.blocker_updated",
        {"blocker_id": blocker["id"]},
    )
    assert event["changes"] == {
        "blocker_description": {"old": "Waiting for HR", "new": "Waiting for Salaries"}
    }


def test_ac5_resolving_a_blocker_does_not_advance_the_stage(ops_a, ops_b, case):
    blocker = add_blocker(ops_a, case["id"]).json()
    r = edit_blocker(
        ops_b, case["id"], blocker["id"], {"resolved": True, "resolution_note": "Ticket received"}
    )
    assert r.status_code == 200
    resolved = r.json()
    assert resolved["is_resolved"] is True
    assert (resolved["resolved_by_user_id"], resolved["resolution_note"]) == (
        ops_b.user_id,
        "Ticket received",
    )

    current = fetch(ops_a, case["id"])
    assert (current["stage"], current["is_blocked"], current["open_blockers"]) == (
        "Requested",
        False,
        [],
    )
    event = history(ops_a, case["id"])[0]
    assert (event["event_type"], event["reason"]) == ("case.blocker_resolved", "Ticket received")
    assert event["changes"] == {"blocker_resolved": {"old": False, "new": True}}
    assert event["details"]["blocker_id"] == blocker["id"]
    assert event["details"]["evidence_reference"] == "Synthetic evidence HR-1"
    assert event["details"]["resolution_status"] == "resolved"


def test_ac5_a_blocked_case_keeps_its_stage_and_can_still_be_moved_explicitly(ops_a, case):
    add_blocker(ops_a, case["id"])
    current = fetch(ops_a, case["id"])
    moved = patch(ops_a, current, {"stage": "Approved"}).json()
    assert (moved["stage"], moved["is_blocked"]) == ("Approved", True)


def test_ac5_a_case_can_have_several_blockers(ops_a, case):
    first = add_blocker(ops_a, case["id"], "Waiting for HR").json()
    add_blocker(ops_a, case["id"], "PS code missing")
    edit_blocker(ops_a, case["id"], first["id"], {"resolved": True})
    current = fetch(ops_a, case["id"])
    assert current["is_blocked"] is True
    assert [b["description"] for b in current["open_blockers"]] == ["PS code missing"]


def test_blocker_change_makes_an_older_case_version_stale(ops_a, ops_b, case):
    add_blocker(ops_b, case["id"])
    r = patch(ops_a, case, {"ps_code": "PS1"})  # still sends version 1
    assert r.status_code == 409
    assert error_of(r)["current"]["is_blocked"] is True  # the editor sees the new blocker


def test_invalid_blocker_requests_change_nothing(ops_a, case):
    assert add_blocker(ops_a, case["id"], "  ").status_code == 422
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    assert edit_blocker(ops_a, case["id"], blocker["id"], {}).status_code == 400
    assert edit_blocker(ops_a, case["id"], blocker["id"], {"resolved": False}).status_code == 422
    assert edit_blocker(ops_a, case["id"], blocker["id"], {"stage": "Paid"}).status_code == 422
    assert edit_blocker(ops_a, case["id"], 999, {"resolved": True}).status_code == 404
    assert add_blocker(ops_a, 999).status_code == 404
    assert fetch(ops_a, case["id"]) == before


def test_resolved_blocker_cannot_be_changed_again(ops_a, case):
    blocker = add_blocker(ops_a, case["id"]).json()
    edit_blocker(ops_a, case["id"], blocker["id"], {"resolved": True})
    r = edit_blocker(ops_a, case["id"], blocker["id"], {"resolved": True})
    assert r.status_code == 409
    assert error_of(r)["code"] == "BLOCKER_ALREADY_RESOLVED"


# Workspace list reflects blockers
def test_blocked_filter_is_independent_of_stage(ops_a, case):
    free = create(ops_a, {**VALID, "subject": "Not blocked"}).json()
    add_blocker(ops_a, case["id"])

    def ids(query):
        return {c["id"] for c in ops_a.get(f"/api/cases{query}").json()["items"]}

    assert ids("?blocked=true") == {case["id"]}
    assert ids("?blocked=false") == {free["id"]}
    assert ids("?blocked=true&stage=Requested") == {case["id"]}  # blocked, stage kept
    assert ids("?blocked=true&stage=Approved") == set()

    row = ops_a.get("/api/cases?blocked=true").json()["items"][0]
    assert row["is_blocked"] is True
    assert row["open_blockers"][0]["description"] == "Waiting for HR"
