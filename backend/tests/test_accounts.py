from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event
from uuid import uuid4

import pytest
from conftest import PASSWORD_HASH, csrf_headers, login
from fastapi.testclient import TestClient
from sqlalchemy import event, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.accounts import service
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import User, UserCapability
from app.modules.accounts.schemas import AccountStatusRequest
from app.modules.audit.models import AuditEvent
from app.modules.auth.models import AuthSession
from app.security.principal import Principal


def status(client, user_id, *, active=False, version=1, reason="Synthetic account change", **extra):
    return client.patch(
        f"/api/accounts/{user_id}/status",
        headers=csrf_headers(client),
        json={"active": active, "expected_version": version, "reason": reason, **extra},
    )


def add_admin(runtime, name="admin-2"):
    with runtime["factory"]() as db:
        user = User(username=name, display_name=name, password_hash=PASSWORD_HASH)
        db.add(user)
        db.flush()
        db.add(UserCapability(user_id=user.id, capability="account_admin"))
        db.commit()
        return user.id


def state(runtime, user_id):
    with runtime["factory"]() as db:
        user = db.get(User, user_id)
        return user.active, user.version, len(db.scalars(select(AuditEvent)).all())


def test_disable_reenable_revokes_every_old_session_and_requires_fresh_login(client, runtime):
    target = runtime["users"]["ops-a"]
    login(client, "admin")
    with TestClient(runtime["app"]) as first, TestClient(runtime["app"]) as second:
        login(first)
        login(second)
        response = status(client, target, reason="  Synthetic departure  ")
        assert response.status_code == 200
        assert response.json()["active"] is False and response.json()["version"] == 2
        assert first.get("/api/me").status_code == second.get("/api/me").status_code == 401
        assert first.get("/test/cases/shared").status_code == 401
        denied = login(first)
        assert denied.status_code == 401
        assert denied.json()["error"]["code"] == "INVALID_CREDENTIALS"
        runtime["clock"].advance(1)
        assert status(client, target, active=True, version=2).status_code == 200
        assert first.get("/api/me").status_code == second.get("/api/me").status_code == 401
        assert login(first).status_code == 200
        assert first.get("/test/cases/shared").status_code == 200
    history = client.get(f"/api/accounts/{target}/history").json()
    assert [row["event_type"] for row in history] == ["account.disabled", "account.reenabled"]
    assert history[0]["reason"] == "Synthetic departure"
    assert history[0]["before_values"] == {"active": True, "version": 1}
    assert history[0]["after_values"] == {"active": False, "version": 2}
    assert history[1]["after_values"] == {"active": True, "version": 3}
    assert all(row["actor_user_id"] == str(runtime["users"]["admin"]) for row in history)
    assert all(row["operations_team_id"] is None for row in history)
    assert history[0]["occurred_at"].startswith("2026-10-07T00:00:00")
    assert history[1]["occurred_at"].startswith("2026-10-07T00:00:01")


def test_reenable_revokes_residual_session_on_disabled_account(client, runtime):
    target = runtime["users"]["ops-a"]
    with TestClient(runtime["app"]) as old_session:
        login(old_session)
        with runtime["factory"]() as db:
            # Simulate an old administrative tool that disabled without revocation.
            db.get(User, target).active = False
            db.commit()
        login(client, "admin")
        assert status(client, target, active=True).status_code == 200
        assert old_session.get("/api/me").status_code == 401
        with runtime["factory"]() as db:
            session = db.scalar(select(AuthSession).where(AuthSession.user_id == target))
            assert session.revoked_at is not None


def test_operations_cannot_read_manage_or_audit_accounts(client, runtime):
    login(client)
    target = runtime["users"]["ops-b"]
    assert client.get("/api/accounts").status_code == 403
    assert client.get(f"/api/accounts/{target}").status_code == 403
    assert client.get(f"/api/accounts/{target}/history").status_code == 403
    assert status(client, target).status_code == 403
    assert state(runtime, target) == (True, 1, 0)
    assert client.get("/test/cases/shared").status_code == 200


def test_admin_can_read_accounts_but_does_not_gain_operations_access(client, runtime):
    login(client, "admin")
    response = client.get("/api/accounts?limit=2&offset=1")
    assert response.status_code == 200 and len(response.json()) == 2
    target = runtime["users"]["ops-a"]
    account = client.get(f"/api/accounts/{target}").json()
    assert account["capabilities"] == ["operations"]
    assert account["active"] is True and account["version"] == 1
    assert "password" not in str(account) and "session" not in str(account)
    assert response.headers["cache-control"] == "no-store"
    assert client.get("/test/cases/shared").status_code == 403


@pytest.mark.parametrize("path", ["", "/history", "/status"])
def test_unknown_account_returns_safe_404_for_admin(client, path):
    login(client, "admin")
    user_id = uuid4()
    response = (
        status(client, user_id)
        if path == "/status"
        else client.get(f"/api/accounts/{user_id}{path}")
    )
    assert response.status_code == 404


@pytest.mark.parametrize(
    "changes",
    [
        {"reason": ""},
        {"reason": "   "},
        {"reason": "x" * 2001},
        {"active": "false"},
        {"expected_version": True},
        {"expected_version": 0},
        {"actor_user_id": str(uuid4())},
        {"capabilities": ["account_admin"]},
    ],
)
def test_status_payload_rejects_empty_reason_and_client_privileges(client, runtime, changes):
    login(client, "admin")
    target = runtime["users"]["ops-a"]
    payload = {"active": False, "expected_version": 1, "reason": "Synthetic change", **changes}
    response = client.patch(
        f"/api/accounts/{target}/status", headers=csrf_headers(client), json=payload
    )
    assert response.status_code == 422
    assert state(runtime, target) == (True, 1, 0)


def test_status_requires_authenticated_session_allowed_origin_and_csrf(client, runtime):
    target = runtime["users"]["ops-a"]
    payload = {"active": False, "expected_version": 1, "reason": "Synthetic change"}
    path = f"/api/accounts/{target}/status"
    assert client.patch(path, json=payload).status_code == 401
    login(client, "admin")
    assert client.patch(path, json=payload).status_code == 403
    assert (
        client.patch(path, headers={"Origin": "http://testserver"}, json=payload).status_code == 403
    )
    assert (
        client.patch(
            path, headers={**csrf_headers(client), "Origin": "http://evil.example"}, json=payload
        ).status_code
        == 403
    )
    assert state(runtime, target) == (True, 1, 0)


def test_stale_and_repeated_status_leave_state_revocation_and_audit_unchanged(client, runtime):
    login(client, "admin")
    target = runtime["users"]["ops-a"]
    unchanged = status(client, target, active=True)
    assert unchanged.status_code == 409
    assert unchanged.json()["error"]["code"] == "ACCOUNT_STATE_UNCHANGED"
    assert status(client, target).status_code == 200
    stale = status(client, target, active=True, version=1)
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "VERSION_CONFLICT"
    repeated = status(client, target, version=2)
    assert repeated.status_code == 409
    assert state(runtime, target) == (False, 2, 1)


def test_last_active_admin_is_protected_and_inactive_admin_does_not_count(client, runtime):
    second = add_admin(runtime)
    with runtime["factory"]() as db:
        db.get(User, second).active = False
        db.commit()
    login(client, "admin")
    target = runtime["users"]["admin"]
    response = status(client, target)
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "LAST_ACTIVE_ADMIN"
    assert state(runtime, target) == (True, 1, 0)
    assert client.get("/api/me").status_code == 200


def test_admin_may_disable_self_when_another_admin_remains_and_cookies_clear(client, runtime):
    second = add_admin(runtime)
    login(client, "admin")
    token = client.cookies["donut-dev-session"]
    response = status(client, runtime["users"]["admin"])
    assert response.status_code == 200
    assert "donut-dev-session" not in client.cookies and "donut-dev-csrf" not in client.cookies
    client.cookies.set("donut-dev-session", token)
    assert client.get("/api/me").status_code == 401
    assert state(runtime, second)[0] is True


@pytest.mark.parametrize("failure_point", ["audit", "commit"])
def test_status_revocation_and_audit_roll_back_together(
    client, runtime, monkeypatch, failure_point
):
    login(client, "admin")
    target = runtime["users"]["ops-a"]
    with TestClient(runtime["app"]) as target_client:
        login(target_client)
        if failure_point == "audit":

            def fail_audit(*_args, **_kwargs):
                raise OperationalError("INSERT", None, RuntimeError("unavailable"))

            monkeypatch.setattr(service, "append_event", fail_audit)
        else:

            def fail_commit(_self):
                raise OperationalError("COMMIT", None, RuntimeError("unavailable"))

            monkeypatch.setattr(Session, "commit", fail_commit)
        response = status(client, target)
        assert response.status_code == 503
        assert state(runtime, target) == (True, 1, 0)
        with runtime["factory"]() as db:
            session = db.scalar(select(AuthSession).where(AuthSession.user_id == target))
            assert session.revoked_at is None
        monkeypatch.undo()
        assert target_client.get("/api/me").status_code == 200


def test_disabled_owner_is_retained_with_inactive_indicator_for_colleagues(client, runtime):
    login(client, "admin")
    owner_id = runtime["users"]["ops-a"]
    assert status(client, owner_id).status_code == 200
    principal = Principal(runtime["users"]["ops-b"], runtime["team_id"], frozenset({"operations"}))
    with runtime["factory"]() as db:
        owner = service.read_case_owner(
            db, principal, case_team_id=runtime["team_id"], owner_user_id=owner_id
        )
        assert owner.id == owner_id and owner.display_name == "ops-a" and owner.active is False
        with pytest.raises(ApiError) as denied:
            service.read_case_owner(db, principal, case_team_id=uuid4(), owner_user_id=owner_id)
        assert denied.value.status == 404
    with TestClient(runtime["app"]) as colleague:
        login(colleague, "ops-b")
        assert colleague.get("/test/cases/shared").json()["owner_id"] == str(owner_id)


def test_service_requires_guard_before_account_lock(runtime):
    principal = Principal(runtime["users"]["admin"], None, frozenset({"account_admin"}))
    payload = AccountStatusRequest(active=False, expected_version=1, reason="Synthetic change")
    with runtime["factory"]() as db:
        with pytest.raises(RuntimeError, match="change guard"):
            service.change_status(
                db, principal, runtime["clock"], runtime["users"]["ops-a"], payload
            )
        db.execute(select(User.id))
        with pytest.raises(RuntimeError, match="first database operation"):
            lock_account_changes(db)


def test_concurrent_administrators_cannot_disable_each_other_or_the_last_admin(runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL transaction locks")
    second = add_admin(runtime)
    start = Barrier(2)
    with TestClient(runtime["app"]) as first_client, TestClient(runtime["app"]) as second_client:
        login(first_client, "admin")
        login(second_client, "admin-2")

        def disable(client, target):
            start.wait(timeout=5)
            return status(client, target)

        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(disable, first_client, second)
            other = executor.submit(disable, second_client, runtime["users"]["admin"])
            responses = [first.result(timeout=10), other.result(timeout=10)]
    assert sorted(response.status_code for response in responses) == [200, 401]
    with runtime["factory"]() as db:
        active = db.scalars(
            select(User)
            .where(User.active.is_(True))
            .join(UserCapability)
            .where(UserCapability.capability == "account_admin")
        ).all()
        assert len(active) == 1
        assert len(db.scalars(select(AuditEvent)).all()) == 1


def test_two_self_deactivations_leave_one_admin_and_return_last_admin_conflict(runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL transaction locks")
    second = add_admin(runtime)
    start = Barrier(2)
    with TestClient(runtime["app"]) as first_client, TestClient(runtime["app"]) as second_client:
        login(first_client, "admin")
        login(second_client, "admin-2")

        def disable_self(client, target):
            start.wait(timeout=5)
            return status(client, target)

        with ThreadPoolExecutor(max_workers=2) as executor:
            futures = [
                executor.submit(disable_self, first_client, runtime["users"]["admin"]),
                executor.submit(disable_self, second_client, second),
            ]
            responses = [future.result(timeout=10) for future in futures]
    assert sorted(response.status_code for response in responses) == [200, 409]
    refused = next(response for response in responses if response.status_code == 409)
    assert refused.json()["error"]["code"] == "LAST_ACTIVE_ADMIN"


def test_status_change_winning_race_rejects_protected_write_at_next_request(client, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locking")
    target = runtime["users"]["ops-a"]
    login(client)
    headers = csrf_headers(client)
    principal = Principal(runtime["users"]["admin"], None, frozenset({"account_admin"}))
    payload = AccountStatusRequest(active=False, expected_version=1, reason="Synthetic change")
    account_query_started = Event()

    def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
        if "FROM users" in statement and "FOR UPDATE" in statement:
            account_query_started.set()

    with runtime["factory"]() as db:
        lock_account_changes(db)
        service.change_status(db, principal, runtime["clock"], target, payload)
        event.listen(runtime["engine"], "before_cursor_execute", observe)
        try:
            with ThreadPoolExecutor(max_workers=1) as executor:
                future = executor.submit(client.post, "/test/mutation", headers=headers)
                try:
                    assert account_query_started.wait(5)
                finally:
                    db.commit()
                assert future.result(timeout=5).status_code == 401
        finally:
            event.remove(runtime["engine"], "before_cursor_execute", observe)
