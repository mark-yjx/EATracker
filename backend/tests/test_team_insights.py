"""Supervisor reports and their queue links agree across scopes and calendar boundaries."""

from datetime import UTC, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from case_helpers import MINIMAL, create
from test_case_handover import _add_user
from test_client_feedback import assign, cycle

from app.modules.cases.attention import case_age_bucket
from app.modules.cases.models import Case


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "insights-supervisor", ["operations", "case_supervisor"])
    return sign_in("insights-supervisor")


def test_permissions_and_team_isolation(supervisor, ops_a, sign_in, foreign_ops):
    create(ops_a, MINIMAL)
    create(foreign_ops, MINIMAL)
    personal = ops_a.get("/api/cases/insights")
    assert personal.status_code == 200
    assert personal.json()["scope"] == "me"
    assert ops_a.get("/api/cases/insights?scope=team").status_code == 403
    assert sign_in("admin").get("/api/cases/insights").status_code == 403
    assert sign_in("supervisor").get("/api/cases/insights").status_code == 403
    result = supervisor.get("/api/cases/insights").json()
    assert result["total"] == 1
    assert result["activity"]["totals"]["created"] == 1
    assert len(result["owners"]) == 1
    assert result["owners"][0]["display_name"] == "ops-a"
    assert supervisor.get("/api/cases/insights?days=91").status_code == 422
    assert supervisor.get("/api/cases/insights?scope=everyone").status_code == 422


def test_full_queue_counts_and_all_drilldown_filters(supervisor, ops_a, runtime):
    first = create(ops_a, MINIMAL).json()
    selected = cycle(supervisor)
    assert assign(ops_a, first, selected["id"]).status_code == 200
    now = runtime["clock"]()
    with runtime["factory"]() as db:
        original = db.get(Case, first["id"])
        original.stage = "Paid"
        for index in range(105):
            db.add(
                Case(
                    payment_id=f"INSIGHT-{index}",
                    operations_team_id=original.operations_team_id,
                    subject=f"Queue fixture {index}",
                    description="Synthetic test only",
                    stage="Reconciled" if index == 104 else "Requested",
                    owner_user_id=original.owner_user_id,
                    created_by_user_id=original.owner_user_id,
                    source="manual",
                    created_at=now - timedelta(days=index),
                    updated_at=now,
                    version=1,
                )
            )
        db.commit()
    report = supervisor.get("/api/cases/insights").json()
    assert report["total"] == 105  # Includes Paid, excludes Reconciled; never page-limited.
    assert sum(report["ages"].values()) == 105
    assert report["stages"]["Paid"] == 1
    assert report["stages"]["Reconciled"] == 0
    for owner in report["owners"]:
        queue = ops_a.get(
            "/api/cases/attention",
            params={
                "include": "all",
                "active_only": "true",
                "owner_user_id": owner["user_id"],
                "limit": 1,
            },
        ).json()
        assert queue["total"] == owner["total"]
    for bucket, count in report["ages"].items():
        queue = ops_a.get(
            "/api/cases/attention",
            params={
                "include": "all",
                "active_only": "true",
                "age_bucket": bucket,
            },
        ).json()
        assert queue["total"] == count
    for reason, count in report["risks"].items():
        queue = ops_a.get(
            "/api/cases/attention",
            params={
                "include": "all",
                "active_only": "true",
                "kind": reason,
            },
        ).json()
        assert queue["total"] == count
    scoped = supervisor.get("/api/cases/insights", params={"cycle_id": selected["id"]}).json()
    assert scoped["total"] == 1
    queue = ops_a.get(
        "/api/cases/attention",
        params={
            "include": "all",
            "active_only": "true",
            "cycle_id": selected["id"],
        },
    ).json()
    assert [item["case_id"] for item in queue["items"]] == [first["id"]]


def test_due_states_activity_dates_and_inactive_owner(supervisor, ops_a, runtime, sign_in):
    case = create(ops_a, MINIMAL).json()
    action = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "expected_version": case["version"],
            "description": "Confirm payroll",
            "deadline": "2026-10-07",
            "deadline_source": "Synthetic follow-up",
        },
    )
    assert action.status_code in (200, 201), action.text
    result = supervisor.get("/api/cases/insights?days=7").json()
    assert result["due_today"] == 1 and result["overdue"] == 0
    runtime["clock"].current = datetime(2026, 10, 7, 13, 1, tzinfo=UTC)  # Oct 8 Sydney
    supervisor = sign_in("insights-supervisor")
    ops_a = sign_in("ops-a")
    result = supervisor.get("/api/cases/insights?days=7").json()
    assert result["overdue"] == 1 and result["due_today"] == 0
    assert result["activity"]["daily"][-2]["created"] == 1
    assert result["activity"]["daily"][-1]["created"] == 0
    assert len(result["activity"]["daily"]) == 7
    queue = ops_a.get(
        "/api/cases/attention", params={"active_only": "true", "action_status": "overdue"}
    ).json()
    assert queue["total"] == result["overdue"]
    from app.modules.accounts.models import User

    with runtime["factory"]() as db:
        db.get(User, UUID(ops_a.user_id)).active = False
        db.commit()
    inactive = supervisor.get("/api/cases/insights").json()
    assert inactive["owners"][0]["active"] is False
    assert inactive["risks"]["inactive_owner"] == 1
    assert inactive["needs_attention"] == 1  # Several reasons still describe one Case.


@pytest.mark.parametrize(
    "days,bucket", [(0, "0-7"), (7, "0-7"), (8, "8-30"), (30, "8-30"), (31, "31+"), (-1, "0-7")]
)
def test_age_boundaries(days, bucket):
    today = datetime(2026, 10, 22).date()
    created = (
        datetime(2026, 10, 22, 0, 30, tzinfo=ZoneInfo("Australia/Sydney")) - timedelta(days=days)
    ).astimezone(UTC)
    assert case_age_bucket(created, today) == bucket
    assert case_age_bucket(created.replace(tzinfo=None), today) == bucket


def test_activity_counts_recorded_actors_and_excludes_events_outside_period(
    supervisor, ops_a, ops_b, runtime, sign_in
):
    from case_helpers import fetch
    from test_case_actions import add, complete
    from test_case_handover import transfer

    case = create(ops_a, MINIMAL).json()
    action = add(ops_a, case).json()
    assert complete(ops_b, case, action).status_code == 200
    current = fetch(ops_a, case["id"])
    assert transfer(supervisor, current, ops_b.user_id).status_code == 200
    activity = supervisor.get("/api/cases/insights?days=7").json()["activity"]
    assert activity["totals"] == {"created": 1, "completed": 1, "transferred": 1}
    people = {person["display_name"]: person for person in activity["contributors"]}
    assert people["ops-b"]["completed"] == 1
    assert people["ops-a"]["created"] == 1
    assert people["insights-supervisor"]["transferred"] == 1
    runtime["clock"].advance(8 * 86400)
    supervisor = sign_in("insights-supervisor")
    assert supervisor.get("/api/cases/insights?days=7").json()["activity"]["totals"] == {
        "created": 0,
        "completed": 0,
        "transferred": 0,
    }
    assert (
        supervisor.get("/api/cases/insights?days=30").json()["activity"]["totals"]["completed"] == 1
    )
