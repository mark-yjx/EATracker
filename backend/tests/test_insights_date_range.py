"""Custom reports keep Sydney date boundaries, permissions and current queue semantics."""

from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from case_helpers import MINIMAL, create
from test_case_handover import _add_user
from test_client_feedback import assign, cycle
from test_personal_insights import sample


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "range-supervisor", ["operations", "case_supervisor"])
    return sign_in("range-supervisor")


@pytest.mark.parametrize("day, hours", [(date(2026, 4, 5), 25), (date(2026, 10, 4), 23)])
def test_inclusive_sydney_day_across_dst_and_scope(
    supervisor, ops_a, ops_b, foreign_ops, runtime, sign_in, day, hours
):
    zone = ZoneInfo("Australia/Sydney")
    first = datetime.combine(day, time.min, zone).astimezone(UTC)
    until = datetime.combine(day + timedelta(days=1), time.min, zone).astimezone(UTC)
    assert (until - first).total_seconds() == hours * 3600
    current = runtime["clock"]()
    times = [first - timedelta(microseconds=1), first, until - timedelta(microseconds=1), until]
    records = []
    try:
        for at in times:
            runtime["clock"].current = at
            records.append(create(sign_in("ops-a"), MINIMAL).json())
        runtime["clock"].current = first
        create(sign_in("ops-b"), MINIMAL)
        create(sign_in("ops-foreign"), MINIMAL)
    finally:
        runtime["clock"].current = current
    supervisor, ops_a = sign_in("range-supervisor"), sign_in("ops-a")
    selected = cycle(supervisor)
    for record in records[1:3]:
        assert assign(ops_a, record, selected["id"]).status_code == 200
    params = {"start_date": day.isoformat(), "end_date": day.isoformat()}
    response = supervisor.get("/api/cases/insights", params=params)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report["activity"]["daily"] == [
        {"date": day.isoformat(), "created": 3, "completed": 0, "transferred": 0}
    ]
    assert report["activity"]["days"] == 1
    assert report["total"] == 5  # Current queue is independent of the activity date filter.
    mine = ops_a.get("/api/cases/insights", params={**params, "scope": "me"}).json()
    assert mine["activity"]["totals"]["created"] == 2
    assert mine["total"] == 4
    assert {person["user_id"] for person in mine["activity"]["contributors"]} == {ops_a.user_id}
    assert ops_a.get("/api/cases/insights", params={**params, "scope": "team"}).status_code == 403
    scoped = supervisor.get(
        "/api/cases/insights", params={**params, "cycle_id": selected["id"]}
    ).json()
    assert scoped["activity"]["totals"]["created"] == 2
    assert scoped["total"] == 2


def test_completion_uses_same_historical_period_and_actor(supervisor, ops_a, ops_b, runtime):
    first = datetime(2026, 4, 1, tzinfo=ZoneInfo("Australia/Sydney")).astimezone(UTC)
    until = datetime(2026, 5, 31, tzinfo=ZoneInfo("Australia/Sydney")).astimezone(UTC)
    for ended in [first - timedelta(microseconds=1), first, until]:
        sample(runtime, owner=ops_b, actor=ops_a, duration=3600, ended=ended)
    sample(
        runtime, owner=ops_a, actor=ops_b, duration=7200, ended=until - timedelta(microseconds=1)
    )
    params = {"start_date": "2026-04-01", "end_date": "2026-05-30"}
    team = supervisor.get("/api/cases/insights", params=params).json()
    assert team["activity"]["days"] == 60
    assert team["completion"]["sample_count"] == 2
    assert team["completion"]["average_seconds"] == 5400
    assert team["total"] == 0  # Completed cases remain in history, not today's queue.
    for section in ["activity", "completion"]:
        assert team[section]["start"] == params["start_date"]
        assert team[section]["end"] == params["end_date"]
    mine = ops_a.get("/api/cases/insights", params=params).json()["completion"]
    assert mine["sample_count"] == 1 and mine["average_seconds"] == 3600
    assert mine["attribution"] == "completed_by_you"


@pytest.mark.parametrize(
    "params",
    [
        {"start_date": "2026-04-01"},
        {"end_date": "2026-05-30"},
        {"start_date": "2026-05-30", "end_date": "2026-04-01"},
        {"start_date": "2026-10-07", "end_date": "2026-10-08"},
        {"start_date": "2024-01-01", "end_date": "2026-10-07"},
        {"start_date": "2026-02-30", "end_date": "2026-05-30"},
    ],
)
def test_invalid_dates_return_validation_feedback(ops_a, params):
    response = ops_a.get("/api/cases/insights", params=params)
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert response.json()["error"]["fields"]


def test_maximum_window_and_presets(ops_a):
    response = ops_a.get("/api/cases/insights?start_date=2025-10-07&end_date=2026-10-07")
    assert response.status_code == 200, response.text
    assert response.json()["activity"]["days"] == 366
    for days in (7, 30, 90):
        report = ops_a.get(f"/api/cases/insights?days={days}").json()
        assert report["activity"]["days"] == days
        assert report["activity"]["end"] == "2026-10-07"
