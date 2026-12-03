"""EA-48 / EA-11: formal handover of a case to another colleague.

Only a supervisor (the case_supervisor capability together with Operations
access in the same team) can transfer a case. The new owner must be an active Operations
colleague in that team. Owner and history change together; stage, blockers and
shared visibility do not change.
"""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from time import sleep

import pytest
from case_helpers import MINIMAL, add_blocker, create, error_of, fetch, history, patch
from conftest import PASSWORD_HASH
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case


def _add_user(runtime, username, capabilities, *, team="Synthetic Operations", active=True):
    with runtime["factory"]() as db:
        team_id = None
        if team:
            team_id = db.scalar(select(OperationsTeam.id).where(OperationsTeam.name == team))
        user = User(
            username=username,
            display_name=username,
            password_hash=PASSWORD_HASH,
            active=active,
            operations_team_id=team_id,
        )
        db.add(user)
        db.flush()
        db.add_all(UserCapability(user_id=user.id, capability=cap) for cap in capabilities)
        db.commit()
        return user.id


@pytest.fixture
def team_admin(runtime, sign_in):
    """The team's supervisor: Operations access plus case_supervisor, same team."""
    _add_user(runtime, "ops-supervisor", ["operations", "case_supervisor"])
    return sign_in("ops-supervisor")


@pytest.fixture
def case(ops_a):
    return create(ops_a, MINIMAL).json()


def transfer(api, case, new_owner, reason="Covering while ops-a is on leave", version=None):
    return api.post(
        f"/api/cases/{case['id']}/transfer",
        json={
            "expected_version": case["version"] if version is None else version,
            "new_owner_user_id": str(new_owner),
            "reason": reason,
        },
    )


# AC1 - transfer to an eligible colleague
def test_ac1_supervisor_hands_a_case_to_an_active_colleague(team_admin, ops_a, ops_b, case):
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    r = transfer(team_admin, before, ops_b.user_id)
    assert r.status_code == 200, r.text
    moved = r.json()
    assert (moved["owner_user_id"], moved["owner_display_name"], moved["owner_active"]) == (
        ops_b.user_id,
        "ops-b",
        True,
    )
    assert moved["version"] == before["version"] + 1
    # Stage, blockers and every other field are unchanged.
    for field in ("stage", "subject", "payment_id", "created_by_user_id", "is_blocked"):
        assert moved[field] == before[field], field
    assert [b["id"] for b in moved["open_blockers"]] == [blocker["id"]]


def test_ac1_history_records_previous_and_new_owner_actor_time_and_reason(
    team_admin, ops_a, ops_b, case, runtime
):
    runtime["clock"].advance(90)
    transfer(team_admin, case, ops_b.user_id, reason="  Covering while ops-a is on leave  ")
    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.owner_transferred"
    assert event["changes"] == {"owner_user_id": {"old": ops_a.user_id, "new": ops_b.user_id}}
    assert event["details"] == {
        "previous_owner_display_name": "ops-a",
        "new_owner_display_name": "ops-b",
    }
    assert (event["actor_user_id"], event["occurred_at"], event["reason"]) == (
        team_admin.user_id,
        "2026-10-07T00:01:30Z",
        "Covering while ops-a is on leave",
    )
    assert event["case_version"] == case["version"] + 1


def test_ac1_everyone_in_the_team_still_sees_the_case(team_admin, ops_a, ops_b, case):
    transfer(team_admin, case, ops_b.user_id)
    assert fetch(ops_a, case["id"])["owner_user_id"] == ops_b.user_id
    assert ops_a.get(f"/api/cases/{case['id']}").status_code == 200


def test_ac1_a_case_can_be_handed_back(team_admin, ops_a, ops_b, case):
    moved = transfer(team_admin, case, ops_b.user_id).json()
    back = transfer(team_admin, moved, ops_a.user_id, reason="Back from leave")
    assert (back.status_code, back.json()["owner_user_id"]) == (200, ops_a.user_id)


# AC2 - who may transfer
def test_ac2_operations_colleagues_and_the_owner_cannot_transfer(ops_a, ops_b, case, count_rows):
    for api in (ops_a, ops_b):
        r = transfer(api, case, ops_b.user_id)
        assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")
    assert count_rows(AuditEvent) == 1  # only the creation event


def test_ac2_account_admin_without_operations_access_cannot_transfer(admin, ops_b, case):
    r = transfer(admin, case, ops_b.user_id)
    assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")


@pytest.mark.parametrize("capability", ["account_admin", "ea_rule_admin"])
def test_ac2_other_admin_capabilities_never_imply_transfer_authority(
    runtime, sign_in, ops_b, case, capability
):
    _add_user(runtime, f"ops-{capability}", ["operations", capability])
    r = transfer(sign_in(f"ops-{capability}"), case, ops_b.user_id)
    assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")


def test_ac2_supervisor_access_ends_when_the_capability_is_removed(
    team_admin, runtime, ops_b, case
):
    with runtime["factory"]() as db:
        db.execute(
            UserCapability.__table__.delete().where(UserCapability.capability == "case_supervisor")
        )
        db.commit()
    r = transfer(team_admin, case, ops_b.user_id)
    assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")


def test_ac2_a_supervisor_of_another_team_sees_no_case(runtime, sign_in, ops_b, case):
    _add_user(
        runtime, "foreign-sup", ["operations", "case_supervisor"], team="Other synthetic team"
    )
    r = transfer(sign_in("foreign-sup"), case, ops_b.user_id)
    assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")


def test_ac2_transfer_needs_session_origin_and_csrf(client, team_admin, ops_b, case):
    url = f"/api/cases/{case['id']}/transfer"
    body = {"expected_version": 1, "new_owner_user_id": ops_b.user_id, "reason": "x"}
    r = client.post(url, json=body, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (401, "UNAUTHENTICATED")
    r = team_admin.client.post(url, json=body, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (403, "CSRF_FAILED")


# AC3 - who may receive a case
@pytest.mark.parametrize("who", ["inactive", "admin", "supervisor", "foreign", "unknown"])
def test_ac3_only_active_operations_colleagues_in_the_team_can_receive(
    team_admin, runtime, foreign_ops, case, count_rows, who
):
    target = {
        "inactive": runtime["users"]["inactive"],
        "admin": runtime["users"]["admin"],
        "supervisor": runtime["users"]["supervisor"],
        "foreign": foreign_ops.user_id,
        "unknown": "00000000-0000-4000-8000-000000000999",
    }[who]
    r = transfer(team_admin, case, target)
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")
    # The same answer for every case, so other teams' accounts are not revealed.
    assert error_of(r)["fields"] == {
        "body.new_owner_user_id": "Choose an active Operations colleague in your team."
    }
    with runtime["factory"]() as db:
        assert str(db.get(Case, case["id"]).owner_user_id) == case["owner_user_id"]
    assert count_rows(AuditEvent) == 1


def test_ac3_the_supervisor_can_take_a_case_themselves(team_admin, case):
    r = transfer(team_admin, case, team_admin.user_id)
    assert (r.status_code, r.json()["owner_user_id"]) == (200, team_admin.user_id)


def test_ac3_handing_a_case_to_its_current_owner_changes_nothing(team_admin, ops_a, case):
    r = transfer(team_admin, case, ops_a.user_id)
    assert (r.status_code, error_of(r)["code"]) == (400, "NO_CHANGES")


@pytest.mark.parametrize("reason", ["", "   ", None])
def test_ac3_a_reason_is_required(team_admin, ops_b, case, reason):
    body = {"expected_version": case["version"], "new_owner_user_id": ops_b.user_id}
    if reason is not None:
        body["reason"] = reason
    r = team_admin.post(f"/api/cases/{case['id']}/transfer", json=body)
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")
    assert "body.reason" in error_of(r)["fields"]


# AC4 - stale versions and failures change nothing
def test_ac4_a_stale_version_is_a_conflict_with_the_latest_case(team_admin, ops_a, ops_b, case):
    newer = patch(ops_a, case, {"business_reference": "SOW-1"}).json()
    r = transfer(team_admin, case, ops_b.user_id)
    assert (r.status_code, error_of(r)["code"]) == (409, "CASE_VERSION_CONFLICT")
    assert error_of(r)["current"]["version"] == newer["version"]
    assert fetch(ops_a, case["id"])["owner_user_id"] == ops_a.user_id


def test_ac4_a_later_edit_with_the_pre_transfer_version_is_a_conflict(
    team_admin, ops_a, ops_b, case
):
    transfer(team_admin, case, ops_b.user_id)
    r = patch(ops_a, case, {"business_reference": "SOW-1"})
    assert (r.status_code, error_of(r)["code"]) == (409, "CASE_VERSION_CONFLICT")


def test_ac4_a_failed_save_keeps_the_old_owner_and_history(
    team_admin, ops_a, ops_b, case, count_rows, monkeypatch
):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    r = transfer(team_admin, case, ops_b.user_id)
    monkeypatch.undo()
    assert (r.status_code, error_of(r)["code"]) == (503, "SERVICE_UNAVAILABLE")
    assert fetch(ops_a, case["id"])["owner_user_id"] == ops_a.user_id
    assert count_rows(AuditEvent) == 1


def test_ac4_the_other_case_fields_cannot_be_sent_with_a_transfer(team_admin, ops_b, case):
    r = team_admin.post(
        f"/api/cases/{case['id']}/transfer",
        json={
            "expected_version": case["version"],
            "new_owner_user_id": ops_b.user_id,
            "reason": "x",
            "stage": "Approved",
        },
    )
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")


# PostgreSQL: concurrent writers
def _postgres(runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks and independent concurrent writers")


def test_pg_two_supervisors_transferring_at_once_have_one_winner(
    team_admin, runtime, sign_in, ops_a, ops_b, case, count_rows, monkeypatch
):
    _postgres(runtime)
    _add_user(runtime, "ops-supervisor-2", ["operations", "case_supervisor"])
    second_admin = sign_in("ops-supervisor-2")
    third = _add_user(runtime, "ops-c", ["operations"])
    from app.modules.cases import router

    barrier, guard = Barrier(2), router.lock_account_changes

    def arrive_together(*args, **kwargs):
        barrier.wait(timeout=5)
        return guard(*args, **kwargs)

    monkeypatch.setattr(router, "lock_account_changes", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [
            pool.submit(transfer, team_admin, case, ops_b.user_id),
            pool.submit(transfer, second_admin, case, third),
        ]
        responses = [future.result(timeout=10) for future in pending]
    monkeypatch.undo()
    assert sorted(r.status_code for r in responses) == [200, 409]
    winner = next(r.json() for r in responses if r.status_code == 200)
    assert fetch(ops_a, case["id"])["owner_user_id"] == winner["owner_user_id"]
    events = [e for e in history(ops_a, case["id"]) if e["event_type"] == "case.owner_transferred"]
    assert len(events) == 1
    assert count_rows(AuditEvent) == 2


def test_pg_a_deactivation_waits_for_a_transfer_that_already_checked_the_recipient(
    team_admin, runtime, admin, ops_a, ops_b, case, monkeypatch
):
    _postgres(runtime)
    checked, release = Event(), Event()
    read_access = AccountReader.read_access

    def hold_after_lock(self, user_id, *, lock=False):
        access = read_access(self, user_id, lock=lock)
        if lock and str(user_id) == ops_b.user_id:
            checked.set()
            release.wait(timeout=10)
        return access

    monkeypatch.setattr(AccountReader, "read_access", hold_after_lock)
    with ThreadPoolExecutor(max_workers=2) as pool:
        moving = pool.submit(transfer, team_admin, case, ops_b.user_id)
        assert checked.wait(timeout=5)
        disabling = pool.submit(
            admin.patch,
            f"/api/accounts/{ops_b.user_id}/status",
            json={"active": False, "expected_version": 1, "reason": "Synthetic departure"},
        )
        sleep(0.5)
        # The recipient's row is locked by the transfer, so the deactivation waits.
        assert not disabling.done()
        release.set()
        assert moving.result(timeout=10).status_code == 200
        assert disabling.result(timeout=10).status_code == 200
    monkeypatch.undo()
    latest = fetch(ops_a, case["id"])
    # The handover happened while ops-b was active; afterwards the owner shows as inactive.
    assert (latest["owner_user_id"], latest["owner_active"]) == (ops_b.user_id, False)


def test_pg_reciprocal_supervisor_transfers_on_different_cases(
    runtime, sign_in, ops_a, monkeypatch
):
    _postgres(runtime)
    from app.modules.cases import router

    _add_user(runtime, "reciprocal-a", ["operations", "case_supervisor"])
    _add_user(runtime, "reciprocal-b", ["operations", "case_supervisor"])
    a, b = sign_in("reciprocal-a"), sign_in("reciprocal-b")
    first = create(ops_a, MINIMAL).json()
    second = create(ops_a, {**MINIMAL, "subject": "Second independent case"}).json()
    barrier, guard = Barrier(2), router.lock_account_changes

    def arrive_together(db):
        barrier.wait(timeout=5)
        return guard(db)

    monkeypatch.setattr(router, "lock_account_changes", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [
            pool.submit(transfer, a, first, b.user_id),
            pool.submit(transfer, b, second, a.user_id),
        ]
        replies = [future.result(timeout=15) for future in pending]
    assert [r.status_code for r in replies] == [200, 200]
    assert replies[0].json()["owner_user_id"] == b.user_id
    assert replies[1].json()["owner_user_id"] == a.user_id
