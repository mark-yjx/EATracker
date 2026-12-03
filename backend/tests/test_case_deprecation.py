"""EA-57 / Phase 3 R27: retained soft deletion, now named Archive.

The legacy /deprecate route stays an alias of /archive and is exercised here.

A Deprecated Case keeps its stage, evidence and history permanently. It leaves
ordinary lists, queues and current workload, every write treats it as not
found, and only Supervisors of the same team can still read it.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier

import pytest
from case_helpers import MINIMAL, add_blocker, create, error_of, fetch, history, patch
from test_case_handover import _add_user

from app.modules.cases import service
from app.modules.cases.models import Case

NOW = datetime(2026, 10, 7, tzinfo=UTC)
READS = (
    "",
    "/history",
    "/blockers",
    "/actions",
    "/comments",
    "/calculations",
    "/evidence",
    "/reconciliation",
    "/reconciliations",
)


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "deprecation-supervisor", ["operations", "case_supervisor"])
    return sign_in("deprecation-supervisor")


def _mark_deprecated(runtime, case_id, by_user):
    with runtime["factory"]() as db:
        case = db.get(Case, case_id)
        case.deprecated_at = NOW
        case.deprecated_by_user_id = by_user
        db.commit()


def _ids(response, key="id"):
    assert response.status_code == 200, response.text
    return {item[key] for item in response.json()["items"]}


def test_a_deprecated_case_leaves_every_ordinary_list(ops_a, supervisor, runtime):
    kept, gone = create(ops_a, MINIMAL).json(), create(ops_a, MINIMAL).json()
    _mark_deprecated(runtime, gone["id"], runtime["users"]["ops-a"])

    for api in (ops_a, supervisor):
        assert _ids(api.get("/api/cases")) == {kept["id"]}
        assert _ids(api.get("/api/cases/attention?include=all"), "case_id") == {kept["id"]}
        assert api.get("/api/cases/summary").json()["total"] == 1
    insights = supervisor.get("/api/cases/insights").json()
    assert insights["total"] == 1


def test_only_a_supervisor_can_still_read_a_deprecated_case(ops_a, supervisor, runtime):
    case = create(ops_a, MINIMAL).json()
    add_blocker(ops_a, case["id"], "Waiting for HR")
    before = history(ops_a, case["id"])
    _mark_deprecated(runtime, case["id"], runtime["users"]["ops-a"])

    reads = [f"/api/cases/{case['id']}{path}" for path in READS] + [
        f"/api/payroll/cases/{case['id']}"
    ]
    for url in reads:
        assert ops_a.get(url).status_code == 404, url
        assert supervisor.get(url).status_code == 200, url
    assert fetch(supervisor, case["id"])["stage"] == "Requested"  # original stage kept
    assert history(supervisor, case["id"]) == before  # history kept, nothing rewritten


def test_every_write_treats_a_deprecated_case_as_not_found(ops_a, supervisor, runtime):
    case = create(ops_a, MINIMAL).json()
    _mark_deprecated(runtime, case["id"], runtime["users"]["ops-a"])
    for api in (ops_a, supervisor):
        writes = [
            api.patch(f"/api/cases/{case['id']}", json={"expected_version": 1, "subject": "X"}),
            add_blocker(api, case["id"]),
            api.post(f"/api/cases/{case['id']}/comments", json={"body": "Rejected"}),
            api.post(
                f"/api/cases/{case['id']}/actions",
                json={"expected_version": 1, "description": "Rejected"},
            ),
            api.post(f"/api/cases/{case['id']}/calculations", json={"expected_version": 1}),
        ]
        assert [r.status_code for r in writes] == [404] * len(writes)


@pytest.fixture
def deprecator(runtime, sign_in):
    """Holds only Operations plus the explicit deprecation capability."""
    _add_user(runtime, "ops-deprecator", ["operations", "case_deprecator"])
    return sign_in("ops-deprecator")


def deprecate(api, case, reason="Duplicate Case", version=None):
    body = {"expected_version": version or case["version"]}
    if reason is not None:
        body["reason"] = reason
    return api.post(f"/api/cases/{case['id']}/deprecate", json=body)


RECEIPT = {"deprecated": True, "archived": True}


def _events(api, case_id, kind="case.archived"):
    return [e for e in history(api, case_id) if e["event_type"] == kind]


def test_any_operations_user_may_archive_without_a_capability(ops_a, supervisor, admin):
    case = create(ops_a, MINIMAL).json()
    assert deprecate(admin, case).status_code == 403  # no Operations access at all
    assert fetch(ops_a, case["id"])["archived"] is False
    # Phase 3 R27: no Supervisor approval and no special capability for Archive.
    assert deprecate(ops_a, case).status_code == 200
    retained = fetch(supervisor, case["id"])
    assert retained["archive_reason"] == retained["deprecation_reason"] == "Duplicate Case"
    assert retained["archived_by_user_id"] == ops_a.user_id
    assert len(_events(supervisor, case["id"])) == 1


def test_deprecating_keeps_stage_and_history_and_records_who_and_why(
    ops_a, deprecator, supervisor, runtime
):
    case = create(ops_a, MINIMAL).json()
    response = deprecate(deprecator, case, reason="  Duplicate of an imported Case  ")
    assert response.status_code == 200, response.text
    assert response.json() == {"id": case["id"], **RECEIPT}
    result = fetch(supervisor, case["id"])
    assert result["deprecated"] is True
    assert result["deprecated_by_user_id"] == deprecator.user_id
    assert result["deprecated_by_display_name"] == "ops-deprecator"
    assert result["deprecation_reason"] == "Duplicate of an imported Case"
    assert result["deprecated_at"] == "2026-10-07T00:00:00Z"
    assert (result["stage"], result["version"]) == ("Requested", case["version"] + 1)

    seen = fetch(supervisor, case["id"])
    assert seen["deprecated"] is True and seen["stage"] == "Requested"
    [event] = _events(supervisor, case["id"])
    assert event["actor_user_id"] == deprecator.user_id
    assert event["changes"] == {"archived": {"old": False, "new": True}}
    assert event["reason"] == "Duplicate of an imported Case"
    assert ops_a.get(f"/api/cases/{case['id']}").status_code == 404


@pytest.mark.parametrize("reason", [None, "", "   ", "x" * 1001])
def test_a_nonblank_bounded_reason_is_required(ops_a, deprecator, supervisor, reason):
    case = create(ops_a, MINIMAL).json()
    assert deprecate(deprecator, case, reason=reason).status_code == 422
    assert fetch(ops_a, case["id"])["deprecated"] is False
    assert _events(supervisor, case["id"]) == []


def test_repeating_a_deprecation_is_harmless(ops_a, deprecator, supervisor):
    case = create(ops_a, MINIMAL).json()
    first = deprecate(deprecator, case, reason="Duplicate").json()
    again = deprecate(deprecator, case, reason="Another reason", version=1)  # stale is fine
    assert again.status_code == 200
    assert again.json() == first == {"id": case["id"], **RECEIPT}
    assert fetch(supervisor, case["id"])["deprecation_reason"] == "Duplicate"
    assert len(_events(supervisor, case["id"])) == 1


def test_a_stale_version_is_a_conflict(ops_a, deprecator):
    case = create(ops_a, MINIMAL).json()
    patch(ops_a, case, {"subject": "Changed meanwhile"})
    response = deprecate(deprecator, case)
    assert (response.status_code, error_of(response)["code"]) == (409, "CASE_VERSION_CONFLICT")
    assert fetch(ops_a, case["id"])["deprecated"] is False


def test_other_teams_cannot_deprecate_or_see_it(ops_a, deprecator, runtime, sign_in):
    case = create(ops_a, MINIMAL).json()
    _add_user(
        runtime,
        "foreign-deprecator",
        ["operations", "case_deprecator", "case_supervisor"],
        team="Other synthetic team",
    )
    foreign = sign_in("foreign-deprecator")
    assert deprecate(foreign, case).status_code == 404
    assert deprecate(deprecator, case).status_code == 200
    assert foreign.get(f"/api/cases/{case['id']}").status_code == 404
    assert foreign.get("/api/cases/deprecated").json()["total"] == 0


def test_supervisors_list_deprecated_cases_newest_first(ops_a, deprecator, supervisor, runtime):
    older, newer, kept = (create(ops_a, MINIMAL).json() for _ in range(3))
    deprecate(deprecator, older)
    runtime["clock"].current = datetime(2026, 10, 7, 0, 5, tzinfo=UTC)
    deprecate(deprecator, newer)

    listed = supervisor.get("/api/cases/deprecated")
    assert listed.status_code == 200
    body = listed.json()
    assert [item["id"] for item in body["items"]] == [newer["id"], older["id"]]
    assert body["total"] == 2 and kept["id"] not in {i["id"] for i in body["items"]}
    found = supervisor.get(f"/api/cases/deprecated?q=%23{older['id']}").json()
    assert [item["id"] for item in found["items"]] == [older["id"]]
    for api in (ops_a, deprecator):
        response = api.get("/api/cases/deprecated")
        assert (response.status_code, error_of(response)["code"]) == (403, "FORBIDDEN")


def test_pg_two_deprecations_at_once_record_one_event(
    ops_a, deprecator, supervisor, runtime, sign_in, monkeypatch
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks and independent concurrent writers")
    _add_user(runtime, "ops-deprecator-2", ["operations", "case_deprecator"])
    second = sign_in("ops-deprecator-2")
    case = create(ops_a, MINIMAL).json()
    barrier, require = Barrier(2), service.require_capability

    def arrive_together(principal, capability):
        require(principal, capability)
        barrier.wait(timeout=5)

    monkeypatch.setattr(service, "require_capability", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [pool.submit(deprecate, api, case) for api in (deprecator, second)]
        responses = [future.result(timeout=15) for future in pending]
    monkeypatch.undo()
    assert [r.status_code for r in responses] == [200, 200]
    assert len(_events(supervisor, case["id"])) == 1
    assert responses[0].json() == responses[1].json() == {"id": case["id"], **RECEIPT}
    assert second.get(f"/api/cases/{case['id']}").status_code == 404


def test_a_deprecator_cannot_retrieve_another_actors_retained_case(
    ops_a, deprecator, supervisor, runtime, sign_in
):
    _add_user(runtime, "other-deprecator", ["operations", "case_deprecator"])
    other = sign_in("other-deprecator")
    case = create(ops_a, MINIMAL).json()
    deprecate(deprecator, case, reason="Retained for audit")
    reply = deprecate(other, case)
    assert reply.status_code == 200
    assert reply.json() == {"id": case["id"], **RECEIPT}
    assert other.get(f"/api/cases/{case['id']}").status_code == 404
    assert len(_events(supervisor, case["id"])) == 1


def test_import_snapshots_and_replays_do_not_bypass_deprecated_visibility(
    ops_a, deprecator, supervisor
):
    from test_case_import_confirm import confirm, preview, read
    from test_case_imports import csv_of, upload

    line = "RETAIN-1,Private title,Private description,SOW-1,1,85"
    batch = preview(ops_a, line)
    created = confirm(ops_a, batch).json()
    case = fetch(ops_a, created["rows"][0]["case_id"])
    duplicate = preview(ops_a, line)
    deprecate(deprecator, case)
    for snapshot in (batch, duplicate):
        assert read(ops_a, snapshot).status_code == 404
        assert confirm(ops_a, snapshot).status_code == 404
        assert read(supervisor, snapshot).status_code == 200
    assert upload(ops_a, csv_of(line)).status_code == 404
    assert upload(supervisor, csv_of(line)).status_code == 201
    assert upload(ops_a, csv_of("NEW-1,New title,New description,SOW-2,1,85")).status_code == 201
