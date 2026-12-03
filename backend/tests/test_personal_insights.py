"""Personal reports expose only self attribution; elapsed-time samples need real history."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from case_helpers import MINIMAL, create, fetch
from test_case_actions import add, complete
from test_case_handover import _add_user
from test_client_feedback import assign, cycle

from app.modules.audit import service as audit
from app.modules.cases.models import Case
from app.modules.payroll.models import CasePayrollCycle
from app.security.principal import Principal


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "insights-supervisor", ["operations", "case_supervisor"])
    return sign_in("insights-supervisor")


def sample(
    runtime,
    *,
    owner,
    actor,
    duration,
    ended=None,
    current="Reconciled",
    history=True,
    cycle_id=None,
):
    """Explicit synthetic historical facts, never the application production path."""
    ended = ended or runtime["clock"]()
    owner_id, actor_id = UUID(owner.user_id), UUID(actor.user_id)
    with runtime["factory"]() as db:
        case = Case(
            payment_id=f"DURATION-{uuid4().hex[:12]}",
            operations_team_id=runtime["team_id"],
            subject="Synthetic completion sample",
            description="Elapsed-time fixture",
            stage=current,
            owner_user_id=owner_id,
            created_by_user_id=owner_id,
            source="synthetic",
            created_at=ended - timedelta(seconds=duration),
            updated_at=ended,
            version=1,
        )
        db.add(case)
        db.flush()
        if cycle_id:
            db.add(CasePayrollCycle(case_id=case.id, cycle_id=UUID(cycle_id)))
        if history:
            audit.append_event(
                db,
                Principal(actor_id, runtime["team_id"], frozenset({"operations"})),
                lambda: ended,
                entity_kind="case",
                entity_id=str(case.id),
                event_type="case.stage_changed",
                operations_team_id=runtime["team_id"],
                before_values={"stage": "Paid", "version": 1},
                after_values={"stage": "Reconciled", "version": 2},
                reason="Synthetic completion history",
            )
        db.commit()
        return case.id


def test_personal_scope_hides_other_owners_and_contributors(supervisor, ops_a, ops_b, foreign_ops):
    mine = create(ops_a, MINIMAL).json()
    other = create(ops_b, MINIMAL).json()
    create(foreign_ops, MINIMAL)
    # Work attribution follows the actor, not the current Case owner.
    mine_action = add(ops_a, mine).json()
    other_action = add(ops_b, other).json()
    assert complete(ops_b, mine, mine_action).status_code == 200
    assert complete(ops_a, other, other_action).status_code == 200
    response = ops_a.get("/api/cases/insights?scope=me")
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["scope"] == "me" and result["scope_user_id"] == ops_a.user_id
    assert result["total"] == 1
    assert {row["user_id"] for row in result["owners"]} == {ops_a.user_id}
    assert {row["user_id"] for row in result["activity"]["contributors"]} == {ops_a.user_id}
    assert result["activity"]["totals"] == {"created": 1, "completed": 1, "transferred": 0}
    assert ops_b.user_id not in response.text and '"ops-b"' not in response.text
    assert foreign_ops.user_id not in response.text
    assert ops_a.get("/api/cases/insights?scope=team").status_code == 403
    team = supervisor.get("/api/cases/insights?scope=team").json()
    assert team["total"] == 2 and len(team["owners"]) == 2
    assert supervisor.get("/api/cases/insights?scope=me").json()["total"] == 0


def test_completion_statistics_use_real_history_and_completion_actor(
    supervisor, ops_a, ops_b, runtime
):
    sample(runtime, owner=ops_b, actor=ops_a, duration=3600)
    sample(runtime, owner=ops_a, actor=ops_b, duration=7200)
    sample(runtime, owner=ops_b, actor=ops_a, duration=10800)
    sample(runtime, owner=ops_a, actor=ops_a, duration=3000, current="Payroll Processing")
    sample(runtime, owner=ops_a, actor=ops_a, duration=-60)
    sample(runtime, owner=ops_a, actor=ops_a, duration=5000, history=False)
    team = supervisor.get("/api/cases/insights").json()["completion"]
    assert team["sample_count"] == 3
    assert (team["average_seconds"], team["median_seconds"], team["p90_seconds"]) == (
        7200,
        7200,
        10800,
    )
    assert team["excluded_count"] == 2
    assert team["exclusions"] == {"reopened": 1, "invalid_timestamps": 1}
    assert team["missing_history_count"] == 1
    personal = ops_a.get("/api/cases/insights").json()["completion"]
    assert personal["attribution"] == "completed_by_you"
    assert personal["sample_count"] == 2  # Both currently owned by ops-b.
    assert personal["average_seconds"] == 7200 and personal["median_seconds"] == 7200
    assert personal["p90_seconds"] == 10800
    assert personal["missing_history_count"] == 1


def test_period_sydney_boundary_cycle_filter_and_empty_samples(
    supervisor, ops_a, ops_b, runtime, sign_in
):
    runtime["clock"].current = datetime(2026, 10, 8, 1, 0, tzinfo=UTC)  # Sydney noon Oct8
    supervisor, ops_a, ops_b = sign_in("insights-supervisor"), sign_in("ops-a"), sign_in("ops-b")
    selected = cycle(supervisor)
    second = cycle(supervisor, label="Second synthetic cycle")
    # Oct8 Sydney starts Oct7 13:00 UTC. The latest transition, not creation, sets the period.
    sample(
        runtime,
        owner=ops_b,
        actor=ops_a,
        duration=3600,
        ended=datetime(2026, 10, 7, 13, 0, tzinfo=UTC),
        cycle_id=selected["id"],
    )
    sample(
        runtime,
        owner=ops_a,
        actor=ops_a,
        duration=7200,
        ended=datetime(2026, 10, 7, 12, 59, tzinfo=UTC),
        cycle_id=selected["id"],
    )
    sample(runtime, owner=ops_a, actor=ops_b, duration=10800, cycle_id=second["id"])
    result = ops_a.get("/api/cases/insights", params={"days": 1, "cycle_id": selected["id"]}).json()
    assert result["completion"]["start"] == result["completion"]["end"] == "2026-10-08"
    assert (
        result["completion"]["sample_count"] == 1
        and result["completion"]["average_seconds"] == 3600
    )
    wider = ops_a.get("/api/cases/insights", params={"days": 7, "cycle_id": selected["id"]}).json()
    assert (
        wider["completion"]["sample_count"] == 2 and wider["completion"]["average_seconds"] == 5400
    )
    empty = ops_a.get("/api/cases/insights", params={"cycle_id": second["id"]}).json()["completion"]
    assert empty["sample_count"] == 0
    assert empty["average_seconds"] is empty["median_seconds"] is empty["p90_seconds"] is None


def test_open_age_is_current_scope_not_selected_activity_period(supervisor, ops_a, ops_b, runtime):
    mine = create(ops_a, MINIMAL).json()
    other = create(ops_b, MINIMAL).json()
    with runtime["factory"]() as db:
        db.get(Case, mine["id"]).created_at = runtime["clock"]() - timedelta(days=10)
        db.get(Case, other["id"]).created_at = runtime["clock"]() - timedelta(days=20)
        db.commit()
    personal = ops_a.get("/api/cases/insights?days=1").json()
    assert personal["average_open_age_seconds"] == 10 * 86400
    assert personal["open_age_sample_count"] == 1
    assert (
        supervisor.get("/api/cases/insights?days=1").json()["average_open_age_seconds"]
        == 15 * 86400
    )
    selected = cycle(supervisor)
    assert assign(ops_a, fetch(ops_a, mine["id"]), selected["id"]).status_code == 200
    filtered = supervisor.get("/api/cases/insights", params={"cycle_id": selected["id"]}).json()
    assert filtered["average_open_age_seconds"] == 10 * 86400
    assert filtered["open_age_sample_count"] == 1


def test_latest_completion_transition_controls_attribution(ops_a, ops_b, supervisor, runtime):
    case_id = sample(
        runtime,
        owner=ops_a,
        actor=ops_a,
        duration=7200,
        ended=runtime["clock"]() - timedelta(hours=1),
    )
    with runtime["factory"]() as db:
        audit.append_event(
            db,
            Principal(UUID(ops_b.user_id), runtime["team_id"], frozenset({"operations"})),
            runtime["clock"],
            entity_kind="case",
            entity_id=str(case_id),
            event_type="case.stage_changed",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "Paid", "version": 3},
            after_values={"stage": "Reconciled", "version": 4},
            reason="Latest synthetic completion after a reopening",
        )
        db.commit()
    assert ops_a.get("/api/cases/insights").json()["completion"]["sample_count"] == 0
    completed = ops_b.get("/api/cases/insights").json()["completion"]
    assert completed["sample_count"] == 1 and completed["average_seconds"] == 10800
    assert supervisor.get("/api/cases/insights").json()["completion"]["sample_count"] == 1
