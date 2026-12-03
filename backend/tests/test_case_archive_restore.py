"""Phase 3 R27-R29 / A17, A23, A25: Archive for every team business user, Supervisor
Restore that resumes the current truth.

Archive and Restore keep the stage, money, evidence, tasks, deadlines and owner. An
owner who is no longer an active Operations user of the team needs an explicit
handover; the restoring Supervisor is never silently assigned.
"""

from datetime import UTC, datetime

import pytest
from case_helpers import MINIMAL, create, error_of, fetch, history
from sqlalchemy import delete, func, select
from test_allocation_foundations import apply, content, draft, principal, setup, snapshot, submit
from test_case_handover import _add_user

from app.core.errors import ApiError
from app.modules.accounts.models import UserCapability
from app.modules.allocations.models import AllocationLedgerEntry
from app.modules.cases.models import Case

RECEIPT = {"deprecated": True, "archived": True}


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "archive-supervisor", ["operations", "case_supervisor"])
    return sign_in("archive-supervisor")


def archive(api, case, reason="Duplicate request", version=None):
    return api.post(
        f"/api/cases/{case['id']}/archive",
        json={"expected_version": version or case["version"], "reason": reason},
    )


def restore(api, case_id, version, reason="Archived by mistake"):
    return api.post(
        f"/api/cases/{case_id}/restore", json={"expected_version": version, "reason": reason}
    )


def _set(runtime, case_id, **values):
    with runtime["factory"]() as db:
        case = db.get(Case, case_id)
        for key, value in values.items():
            setattr(case, key, value)
        db.commit()


def _version(runtime, case_id):
    with runtime["factory"]() as db:
        return db.get(Case, case_id).version


@pytest.mark.parametrize("stage", ["Requested", "Payroll Processing", "Paid", "Reconciled"])
def test_any_team_business_user_archives_at_any_stage(ops_a, ops_b, supervisor, runtime, stage):
    case = create(ops_a, MINIMAL).json()
    _set(runtime, case["id"], stage=stage)
    case = {**case, "version": _version(runtime, case["id"])}
    # ops_b is neither the creator nor the owner and holds no special capability.
    response = archive(ops_b, case)
    assert response.status_code == 200, response.text
    assert response.json() == {"id": case["id"], **RECEIPT}
    retained = fetch(supervisor, case["id"])
    assert (retained["archived"], retained["stage"]) == (True, stage)
    assert retained["archived_by_user_id"] == ops_b.user_id
    assert retained["archive_reason"] == "Duplicate request"
    assert history(supervisor, case["id"])[0]["event_type"] == "case.archived"  # newest first
    assert ops_a.get(f"/api/cases/{case['id']}").status_code == 404  # owner decision


def test_archive_needs_operations_access_and_a_reason(ops_a, admin, foreign_ops):
    case = create(ops_a, MINIMAL).json()
    assert archive(admin, case).status_code == 403
    assert archive(foreign_ops, case).status_code == 404
    assert archive(ops_a, case, reason="  ").status_code == 422
    assert fetch(ops_a, case["id"])["archived"] is False


def test_legacy_deprecate_route_and_list_remain_aliases(ops_a, supervisor):
    case = create(ops_a, MINIMAL).json()
    legacy = ops_a.post(
        f"/api/cases/{case['id']}/deprecate",
        json={"expected_version": case["version"], "reason": "Legacy client"},
    )
    assert legacy.json() == {"id": case["id"], **RECEIPT}
    for path in ("/api/cases/archived", "/api/cases/deprecated"):
        body = supervisor.get(path).json()
        assert [item["id"] for item in body["items"]] == [case["id"]]


def test_only_a_same_team_supervisor_restores(ops_a, supervisor, runtime, sign_in):
    case = create(ops_a, MINIMAL).json()
    archive(ops_a, case)
    version = _version(runtime, case["id"])
    response = restore(ops_a, case["id"], version)
    assert (response.status_code, error_of(response)["code"]) == (403, "FORBIDDEN")
    _add_user(
        runtime,
        "foreign-supervisor",
        ["operations", "case_supervisor"],
        team="Other synthetic team",
    )
    assert restore(sign_in("foreign-supervisor"), case["id"], version).status_code == 404

    restored = restore(supervisor, case["id"], version)
    assert restored.status_code == 200, restored.text
    body = restored.json()
    assert (body["archived"], body["deprecated"], body["archive_reason"]) == (False, False, None)
    assert body["owner_user_id"] == ops_a.user_id  # not reassigned to the Supervisor
    [event] = [e for e in history(ops_a, case["id"]) if e["event_type"] == "case.restored"]
    assert (event["actor_user_id"], event["reason"]) == (supervisor.user_id, "Archived by mistake")
    assert event["changes"] == {"archived": {"old": True, "new": False}}
    # The archive itself stays in history.
    assert any(e["event_type"] == "case.archived" for e in history(ops_a, case["id"]))
    assert fetch(ops_a, case["id"])["archived"] is False


def test_restore_is_idempotent_and_version_checked(ops_a, supervisor, runtime):
    case = create(ops_a, MINIMAL).json()
    archive(ops_a, case)
    stale = restore(supervisor, case["id"], case["version"])
    assert (stale.status_code, error_of(stale)["code"]) == (409, "CASE_VERSION_CONFLICT")
    version = _version(runtime, case["id"])
    assert restore(supervisor, case["id"], version).status_code == 200
    again = restore(supervisor, case["id"], 1, reason="Repeat")  # already restored
    assert again.status_code == 200
    events = [e for e in history(ops_a, case["id"]) if e["event_type"] == "case.restored"]
    assert len(events) == 1


def test_restore_keeps_original_deadline_and_task_without_duplicates(ops_a, supervisor, runtime):
    case = create(ops_a, MINIMAL).json()
    deadline = "2026-10-08T05:00:00Z"  # one day after the test clock
    action = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Confirm payment with HR",
            "deadline": deadline,
            "deadline_source": "Synthetic HR email",
        },
    ).json()
    assert action["due_state"] != "overdue"
    archive(ops_a, {**case, "version": _version(runtime, case["id"])})
    runtime["clock"].current = datetime(2026, 10, 7, 0, 9, tzinfo=UTC)
    version = _version(runtime, case["id"])
    restored = restore(supervisor, case["id"], version).json()
    current = restored["current_action"]
    assert (current["id"], current["deadline"]) == (action["id"], deadline)
    assert current["completed_at"] is None
    assert current["responsible_user_id"] == ops_a.user_id
    listed = ops_a.get(f"/api/cases/{case['id']}/actions").json()
    assert len(listed["items"] if isinstance(listed, dict) else listed) == 1


def test_overdue_is_recomputed_from_the_original_deadline(ops_a, supervisor, runtime):
    case = create(ops_a, MINIMAL).json()
    ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Chase payroll",
            "deadline": "2026-10-07T00:05:00Z",
            "deadline_source": "Synthetic payroll calendar",
        },
    )
    archive(ops_a, {**case, "version": _version(runtime, case["id"])})
    # Archive does not stop the real deadline; restoring after it shows overdue.
    runtime["clock"].current = datetime(2026, 10, 7, 0, 9, tzinfo=UTC)
    restored = restore(supervisor, case["id"], _version(runtime, case["id"])).json()
    assert restored["current_action"]["deadline"] == "2026-10-07T00:05:00Z"
    assert restored["current_action"]["due_state"] == "overdue"


@pytest.mark.parametrize("change", ["deactivated", "lost_operations", "moved_team"])
def test_ineligible_owner_needs_assignment_after_restore(supervisor, runtime, sign_in, change):
    owner_id = _add_user(runtime, f"owner-{change}", ["operations"])
    owner = sign_in(f"owner-{change}")
    case = create(owner, MINIMAL).json()
    archive(owner, case)
    with runtime["factory"]() as db:
        from app.modules.accounts.models import OperationsTeam, User

        user = db.get(User, owner_id)
        if change == "deactivated":
            user.active = False
        elif change == "lost_operations":
            db.execute(
                delete(UserCapability).where(
                    UserCapability.user_id == owner_id, UserCapability.capability == "operations"
                )
            )
        else:
            user.operations_team_id = db.scalar(
                select(OperationsTeam.id).where(OperationsTeam.name == "Other synthetic team")
            )
        db.commit()
    restored = restore(supervisor, case["id"], _version(runtime, case["id"])).json()
    assert restored["owner_user_id"] == str(owner_id)  # history kept, no silent reassignment
    assert restored["owner_needs_assignment"] is True
    queue = supervisor.get("/api/cases/attention?include=all&kind=inactive_owner").json()
    assert [item["case_id"] for item in queue["items"]] == [case["id"]]


def test_eligible_owner_needs_no_assignment(ops_a):
    case = create(ops_a, MINIMAL).json()
    assert case["owner_needs_assignment"] is False
    assert fetch(ops_a, case["id"])["owner_needs_assignment"] is False


def test_archive_keeps_effective_allocations_occupied(ops_a, supervisor, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    apply(
        runtime,
        actor,
        submit(
            runtime,
            actor,
            draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "1000.00"})),
        ),
    )
    archive(ops_a, {"id": cases[0], "version": _version(runtime, cases[0])})
    after = snapshot(runtime, actor, payment_id)
    assert (after.allocated, after.remaining) == (1000, 2600)  # money is not released
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 1


def test_archive_during_pending_group_survives_for_restore_and_revalidation(
    ops_a, supervisor, runtime
):
    """A17: Archive under normal permission; apply neither restores nor half-commits."""
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(
            runtime,
            actor,
            content(runtime, actor, payment_id, {cases[0]: "1000.00", cases[1]: "1200.00"}),
        ),
    )
    assert (
        archive(ops_a, {"id": cases[1], "version": _version(runtime, cases[1])}).status_code == 200
    )
    with pytest.raises(ApiError) as blocked:
        apply(runtime, actor, proposal)
    assert blocked.value.code == "ALLOCATION_CASE_ARCHIVED"
    assert snapshot(runtime, actor, payment_id).allocated == 0
    assert fetch(supervisor, cases[1])["archived"] is True  # not silently restored

    restore(supervisor, cases[1], _version(runtime, cases[1]))
    apply(runtime, actor, proposal)  # the same proposal, revalidated after Restore
    assert snapshot(runtime, actor, payment_id).allocated == 2200
