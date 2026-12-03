"""Real instants govern reminders; Sydney offsets follow the deadline date."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from case_helpers import MINIMAL, create, fetch
from test_case_handover import _add_user
from test_client_feedback import assign, cycle, settings

from app.core.deadlines import SYDNEY, as_utc, deadline_state, parse_deadline
from app.modules.payroll.models import PayrollCycle, PayrollSettings
from app.modules.payroll.service import evaluate


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "deadline-supervisor", ["operations", "case_supervisor"])
    return sign_in("deadline-supervisor")


@pytest.mark.parametrize(
    "value, utc, zone",
    [
        ("2026-10-23T14:00:00+11:00", "2026-10-23T03:00:00+00:00", "AEDT"),
        ("2027-06-23T14:00:00+10:00", "2027-06-23T04:00:00+00:00", "AEST"),
        ("2026-10-23", "2026-10-23T12:59:00+00:00", "AEDT"),
        ("2027-06-23", "2027-06-23T13:59:00+00:00", "AEST"),
    ],
)
def test_deadlines_and_legacy_dates_use_the_actual_local_offset(value, utc, zone):
    instant = parse_deadline(value)
    assert instant.isoformat() == utc
    assert instant.astimezone(SYDNEY).tzname() == zone


@pytest.mark.parametrize(
    "value", ["2026-10-23T14:00", "2026-10-23T14:00:01+11:00", True, 1792724400, "not a date"]
)
def test_new_deadlines_require_an_explicit_offset_and_whole_minute(value):
    with pytest.raises(ValueError):
        parse_deadline(value)


def test_action_changes_at_the_minute_and_reports_match(supervisor, ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    response = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "expected_version": case["version"],
            "description": "Confirm synthetic evidence",
            "deadline": "2026-10-07T11:01:00+11:00",
            "deadline_source": "Demo schedule",
        },
    )
    assert response.status_code == 201, response.text
    assert response.json()["deadline"] == "2026-10-07T00:01:00Z"
    runtime["clock"].advance(59)
    assert fetch(ops_a, case["id"])["current_action"]["due_state"] == "due_today"
    assert supervisor.get("/api/cases/insights").json()["overdue"] == 0
    runtime["clock"].advance(1)
    current = fetch(ops_a, case["id"])["current_action"]
    assert current["due_state"] == "overdue"
    assert current["due_evaluation"]["evaluated_at"] == "2026-10-07T00:01:00Z"
    queue = ops_a.get("/api/cases/attention?action_status=overdue").json()
    assert queue["total"] == supervisor.get("/api/cases/insights").json()["overdue"] == 1
    assert queue["items"][0]["next_action_deadline"] == current["deadline"]


def test_api_refuses_timezone_free_deadline(ops_a):
    case = create(ops_a, MINIMAL).json()
    response = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Follow up",
            "deadline": "2026-10-23T14:00",
            "deadline_source": "Plan",
        },
    )
    assert response.status_code == 422
    assert fetch(ops_a, case["id"])["current_action"] is None


def test_payroll_boundary_and_same_day_pay_date(supervisor, ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    assert settings(supervisor, warning_days=1).status_code == 200
    selected = cycle(supervisor, cutoff="2026-10-07T11:01:00+11:00", pay_date="2026-10-07")
    assert selected["cutoff"] == "2026-10-07T00:01:00Z"
    risk = assign(ops_a, case, selected["id"]).json()
    assert risk["reasons"][0]["state"] == "cutoff_today"
    assert risk["reasons"][0]["minutes_remaining"] == 1
    runtime["clock"].advance(60)
    risk = ops_a.get(f"/api/payroll/cases/{case['id']}").json()
    assert risk["reasons"][0]["state"] == "past_cutoff"
    assert risk["reasons"][0]["minutes_remaining"] == 0
    assert risk["evaluated_at"] == "2026-10-07T00:01:00Z"


@pytest.mark.parametrize(
    "cutoff, warning_start",
    [
        ("2026-10-04T14:00:00+11:00", "2026-10-03T14:00:00+10:00"),
        ("2027-04-04T14:00:00+10:00", "2027-04-03T14:00:00+11:00"),
    ],
)
def test_warning_calendar_days_preserve_local_time_across_dst(cutoff, warning_start):
    instant = parse_deadline(cutoff)
    local_date = instant.astimezone(SYDNEY).date()
    case = SimpleNamespace(id=1, version=1, stage="Requested")
    calendar = PayrollCycle(
        id=uuid4(),
        version=1,
        label="Synthetic period",
        active=True,
        period_start=local_date,
        period_end=local_date,
        cutoff=instant,
        pay_date=local_date,
        source="Synthetic calendar",
    )
    config = PayrollSettings(version=1, warning_days=1)
    start = parse_deadline(warning_start)
    assert evaluate(case, calendar, config, start - timedelta(minutes=1)).state == "scheduled"
    risk = evaluate(case, calendar, config, start)
    assert risk.state == "attention"
    assert risk.reasons[0].state == "approaching_cutoff"
    assert risk.reasons[0].days_remaining == 1
    assert risk.reasons[0].minutes_remaining in (23 * 60, 25 * 60)


def test_utc_midnight_and_sydney_calendar_day_are_distinct():
    deadline = parse_deadline("2026-10-23T00:15:00+11:00")
    assert deadline_state(deadline, datetime(2026, 10, 22, 12, 59, tzinfo=UTC)) == "due"
    assert deadline_state(deadline, datetime(2026, 10, 22, 13, 0, tzinfo=UTC)) == "due_today"
    assert deadline_state(deadline, datetime(2026, 10, 22, 13, 15, tzinfo=UTC)) == "overdue"
    assert as_utc(deadline.replace(tzinfo=None)) == deadline  # SQLite read normalization.
