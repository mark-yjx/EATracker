from concurrent.futures import ThreadPoolExecutor
from dataclasses import FrozenInstanceError
from threading import Event
from uuid import uuid4

import pytest
from alembic.config import Config
from conftest import PASSWORD, csrf_headers, login
from fastapi.testclient import TestClient
from sqlalchemy import delete, event, select, text, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from alembic import command
from app.core.config import Settings
from app.main import create_app
from app.modules.accounts.models import User, UserCapability
from app.modules.auth.adapters.postgres_session_store import PostgresSessionStore
from app.modules.auth.models import AuthSession
from app.modules.auth.service import digest
from app.security.principal import Principal


def test_successful_login_and_trusted_identity(client, runtime):
    response = login(client)
    assert response.status_code == 200
    identity = response.json()
    assert identity["user"]["id"] == str(runtime["users"]["ops-a"])
    assert identity["operations_team_id"] == str(runtime["team_id"])
    assert identity["capabilities"] == ["operations"]
    assert client.get("/api/me").json() == identity
    assert "HttpOnly" in response.headers.get_list("set-cookie")[0]
    assert "SameSite=lax" in response.headers.get_list("set-cookie")[0]
    assert "no-store" in response.headers["cache-control"]


@pytest.mark.parametrize(
    "username,password",
    [
        ("ops-a", "wrong-password"),
        ("missing", PASSWORD),
        ("inactive", PASSWORD),
    ],
)
def test_failed_login_is_generic_and_creates_no_session(client, runtime, username, password):
    response = login(client, username, password)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "INVALID_CREDENTIALS"
    assert not response.headers.get("set-cookie")
    with runtime["factory"]() as db:
        assert db.scalars(select(AuthSession)).all() == []


def test_unauthenticated_and_forged_credentials_are_rejected(client):
    for cookie in (None, "forged", "x" * 129):
        client.cookies.clear()
        if cookie:
            client.cookies.set("donut-dev-session", cookie)
        assert client.get("/api/me").status_code == 401
        response = client.get("/test/cases/shared")
        assert response.status_code == 401
        assert "owner_id" not in response.text


def test_case_visibility_shared_but_owner_unchanged(client, runtime):
    assert login(client, "ops-a").status_code == 200
    first = client.get("/test/cases/shared").json()
    with TestClient(runtime["app"]) as colleague:
        assert login(colleague, "ops-b").status_code == 200
        assert colleague.get("/test/cases/shared").json() == first
    assert first["owner_id"] == str(runtime["users"]["ops-a"])


def test_admin_does_not_implicitly_receive_operations_access(client):
    assert login(client, "admin").json()["capabilities"] == ["account_admin"]
    assert client.get("/api/me").status_code == 200
    assert client.get("/test/cases/shared").status_code == 403


def test_foreign_team_case_returns_404(client):
    login(client)
    assert client.get("/test/cases/foreign").status_code == 404


def test_client_identity_and_roles_cannot_grant_access(client, runtime):
    response = client.post(
        "/api/auth/login",
        headers={"Origin": "http://testserver"},
        json={
            "username": "ops-a",
            "password": PASSWORD,
            "roles": ["account_admin"],
            "user_id": str(uuid4()),
        },
    )
    assert response.status_code == 422
    login(client, "admin")
    response = client.get(
        "/test/cases/shared",
        headers={
            "X-User-ID": str(runtime["users"]["ops-a"]),
            "X-Role": "operations",
        },
    )
    assert response.status_code == 403


def test_logout_revokes_current_session_and_clears_cookies(client, runtime):
    login(client)
    token = client.cookies["donut-dev-session"]
    csrf = csrf_headers(client)
    response = client.post("/api/auth/logout", headers=csrf)
    assert response.status_code == 204 and not response.content
    assert "donut-dev-session" not in client.cookies
    assert "donut-dev-csrf" not in client.cookies
    client.cookies.set("donut-dev-session", token)
    assert client.get("/api/me").status_code == 401
    with runtime["factory"]() as db:
        assert db.scalar(select(AuthSession)).revoked_at is not None


def test_independent_sessions_survive_other_session_logout(client, runtime):
    login(client)
    with TestClient(runtime["app"]) as second:
        login(second)
        assert client.cookies["donut-dev-session"] != second.cookies["donut-dev-session"]
        client.post("/api/auth/logout", headers=csrf_headers(client))
        assert second.get("/api/me").status_code == 200


@pytest.mark.parametrize("origin", [None, "http://evil.example", "null"])
def test_login_requires_allowed_origin(client, origin):
    response = client.post(
        "/api/auth/login",
        json={"username": "ops-a", "password": PASSWORD},
        headers={"Origin": origin} if origin else {},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ORIGIN_DENIED"


def test_logout_requires_origin_and_session_bound_csrf(client, runtime):
    login(client)
    assert (
        client.post("/api/auth/logout", headers={"Origin": "http://testserver"}).status_code == 403
    )
    headers = csrf_headers(client)
    headers["Origin"] = "http://evil.example"
    assert client.post("/api/auth/logout", headers=headers).status_code == 403
    with TestClient(runtime["app"]) as second:
        login(second)
        other_proof = second.cookies["donut-dev-csrf"]
    client.cookies.set("donut-dev-csrf", other_proof, domain="testserver.local", path="/")
    assert (
        client.post(
            "/api/auth/logout",
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": other_proof,
            },
        ).status_code
        == 403
    )
    assert client.get("/api/me").status_code == 200


def test_idle_expiry_and_polling_does_not_extend_session(client, runtime):
    assert login(client).json()["session_timing"] == {
        "warning_seconds": 60,
        "idle_remaining_seconds": 1800,
        "absolute_remaining_seconds": 28800,
    }
    runtime["clock"].advance(1799)
    assert client.get("/api/me").json()["session_timing"] == {
        "warning_seconds": 60,
        "idle_remaining_seconds": 1,
        "absolute_remaining_seconds": 27001,
    }
    runtime["clock"].advance(1)
    assert client.get("/api/me").status_code == 401


def test_explicit_user_activity_extends_idle_but_not_absolute_expiry(client, runtime):
    login(client)
    for renewal in range(1, 17):
        runtime["clock"].advance(1700)
        assert client.get("/api/me", headers={"X-User-Activity": "1"}).json()["session_timing"] == {
            "warning_seconds": 60,
            "idle_remaining_seconds": 1800,
            "absolute_remaining_seconds": 28800 - 1700 * renewal,
        }
    runtime["clock"].advance(1600)
    assert client.get("/api/me", headers={"X-User-Activity": "1"}).status_code == 401


def test_current_account_state_and_permissions_are_checked_every_request(client, runtime):
    login(client)
    with runtime["factory"]() as db:
        db.execute(
            delete(UserCapability).where(UserCapability.user_id == runtime["users"]["ops-a"])
        )
        db.commit()
    assert client.get("/api/me").json()["capabilities"] == []
    assert client.get("/test/cases/shared").status_code == 403
    with runtime["factory"]() as db:
        db.execute(update(User).where(User.id == runtime["users"]["ops-a"]).values(active=False))
        db.commit()
    assert client.get("/api/me").status_code == 401


def test_revoke_all_and_account_change_share_one_transaction(client, runtime):
    login(client)
    with TestClient(runtime["app"]) as second:
        login(second)
        with runtime["factory"]() as db:
            PostgresSessionStore(db).revoke_for_user(runtime["users"]["ops-a"], runtime["clock"]())
            db.rollback()
        assert client.get("/api/me").status_code == 200
        assert second.get("/api/me").status_code == 200
        with runtime["factory"]() as db:
            user = db.get(User, runtime["users"]["ops-a"], with_for_update=True)
            user.active = False
            PostgresSessionStore(db).revoke_for_user(user.id, runtime["clock"]())
            db.commit()
        assert client.get("/api/me").status_code == 401
        assert second.get("/api/me").status_code == 401
        with runtime["factory"]() as db:
            db.get(User, runtime["users"]["ops-a"]).active = True
            db.commit()
        assert client.get("/api/me").status_code == 401
        assert login(client).status_code == 200


def test_passwords_and_session_secrets_not_stored_or_logged(client, runtime, caplog):
    response = login(client)
    token, csrf = client.cookies["donut-dev-session"], client.cookies["donut-dev-csrf"]
    with runtime["factory"]() as db:
        user = db.get(User, runtime["users"]["ops-a"])
        session = db.scalar(select(AuthSession))
        assert user.password_hash.startswith("$argon2id$")
        assert PASSWORD not in user.password_hash
        assert session.token_digest == digest(token)
        assert session.csrf_digest == digest(csrf)
        assert token not in str(session.__dict__) and csrf not in str(session.__dict__)
    for secret in (PASSWORD, token, csrf):
        assert secret not in caplog.text
        assert secret not in response.text


def test_validation_never_reflects_password(client):
    secret = "sensitive-" * 200
    response = login(client, password=secret)
    assert response.status_code == 422
    assert secret not in response.text
    assert "input" not in response.json()["error"]
    assert response.json()["request_id"] == response.headers["x-request-id"]


def test_production_cookie_security_and_origin_constraints(runtime, monkeypatch):
    # Cookie policy is independent of database-role provisioning. Production
    # startup with real PostgreSQL roles is exercised in test_runtime_permissions.
    monkeypatch.setattr("app.main.check_runtime_connection", lambda _connection: ({}, 0))
    settings = Settings(
        environment="production",
        database_url="postgresql+psycopg://example/db",
        allowed_origins=["https://demo.example"],
        checkpoint_storage_mode="s3",
        checkpoint_bucket="synthetic-checkpoints",
        checkpoint_region="ap-southeast-2",
        checkpoint_access_key_id="synthetic-only",
        checkpoint_secret_access_key="synthetic-only",
        checkpoint_session_token="synthetic-only",
    )
    app = create_app(settings, engine=runtime["engine"], clock=runtime["clock"])
    with TestClient(app, base_url="https://demo.example") as secure:
        response = secure.post(
            "/api/auth/login",
            headers={"Origin": "https://demo.example"},
            json={"username": "ops-a", "password": PASSWORD},
        )
        assert response.status_code == 200
        headers = response.headers.get_list("set-cookie")
        assert "__Host-donut-session" in headers[0] and "HttpOnly" in headers[0]
        assert all(
            "Secure" in header and "Path=/" in header and "Domain=" not in header
            for header in headers
        )
        assert "HttpOnly" not in headers[1]
        assert secure.get("/api/me").status_code == 200
    with pytest.raises(ValueError):
        Settings(environment="production", allowed_origins=["http://localhost:8000"])


def test_readiness_requires_current_migration_and_does_not_reveal_database(client, runtime):
    assert client.get("/health/live").status_code == 200
    assert client.get("/health/ready").status_code == 200
    with runtime["engine"].begin() as connection:
        previous_version = connection.scalar(text("SELECT version_num FROM alembic_version"))
        connection.execute(text("UPDATE alembic_version SET version_num = 'stale'"))
    try:
        response = client.get("/health/ready")
        assert response.status_code == 503
        assert "postgresql" not in response.text
    finally:
        with runtime["engine"].begin() as connection:
            connection.execute(
                text("UPDATE alembic_version SET version_num = :version"),
                {"version": previous_version},
            )


def test_migration_matches_model_metadata(runtime):
    config = Config("alembic.ini")
    with runtime["engine"].begin() as connection:
        config.attributes["connection"] = connection
        command.check(config)


def test_principal_is_immutable_and_contains_no_credentials():
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    with pytest.raises(FrozenInstanceError):
        principal.user_id = uuid4()
    assert not hasattr(principal, "token")


def test_authenticated_mutation_requires_csrf_and_uses_server_actor(client, runtime):
    login(client)
    assert client.post("/test/mutation").status_code == 403
    headers = csrf_headers(client)
    headers["X-User-ID"] = str(runtime["users"]["admin"])
    response = client.post("/test/mutation", headers=headers)
    assert response.status_code == 200
    assert response.json()["actor_id"] == str(runtime["users"]["ops-a"])


def test_database_constraints_prevent_invalid_capability(runtime):
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=runtime["users"]["ops-a"], capability="superuser"))
        with pytest.raises(IntegrityError):
            db.commit()


def test_failed_login_commit_never_returns_cookie_or_persists_session(client, runtime, monkeypatch):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    response = login(client)
    assert response.status_code == 503
    assert not response.headers.get("set-cookie")
    with runtime["factory"]() as db:
        assert db.scalars(select(AuthSession)).all() == []


def test_deactivation_winning_race_blocks_protected_mutation(client, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locking")
    login(client)
    headers = csrf_headers(client)
    account_query_started = Event()

    def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
        if "FROM users" in statement and "FOR UPDATE" in statement:
            account_query_started.set()

    with runtime["factory"]() as owner:
        user = owner.get(User, runtime["users"]["ops-a"], with_for_update=True)
        user.active = False
        owner.flush()
        PostgresSessionStore(owner).revoke_for_user(user.id, runtime["clock"]())
        event.listen(runtime["engine"], "before_cursor_execute", observe)
        try:
            with ThreadPoolExecutor(max_workers=1) as executor:
                future = executor.submit(client.post, "/test/mutation", headers=headers)
                try:
                    assert account_query_started.wait(5), (
                        "Protected request did not reach account lock"
                    )
                finally:
                    owner.commit()
                assert future.result(timeout=5).status_code == 401
        finally:
            event.remove(runtime["engine"], "before_cursor_execute", observe)
