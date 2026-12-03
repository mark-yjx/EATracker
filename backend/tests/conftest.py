import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.config import Config
from fastapi import Depends
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text

from alembic import command
from app.core.config import Settings
from app.core.dependencies import get_db, get_operations_principal
from app.db.session import make_engine, make_session_factory
from app.main import create_app
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.security.policies import require_case_team

PASSWORD = "Synthetic-test-password-123!"
PASSWORD_HASH = hash_password(PASSWORD)


@dataclass
class MutableClock:
    current: datetime = datetime(2026, 10, 7, 0, 0, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.current

    def advance(self, seconds: int) -> None:
        self.current += timedelta(seconds=seconds)


@pytest.fixture
def engine(tmp_path_factory):
    url = os.environ.get("TEST_DATABASE_URL")
    if url:
        # Every run gets a fresh schema; never drop or reset an existing application database.
        admin_engine = create_engine(url)
        schema = "donut_test_" + uuid4().hex
        with admin_engine.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        db_engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"})
    else:
        url = "sqlite:///" + str(tmp_path_factory.mktemp("db") / "test.sqlite")
        db_engine = make_engine(Settings(environment="test", database_url=url))
        admin_engine = None
        schema = None
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    with db_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    yield db_engine
    db_engine.dispose()
    if admin_engine is not None:
        with admin_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        admin_engine.dispose()


@pytest.fixture
def runtime(engine):
    factory = make_session_factory(engine)
    with factory() as db:
        team = OperationsTeam(name="Synthetic Operations")
        foreign = OperationsTeam(name="Other synthetic team")
        db.add_all([team, foreign])
        db.flush()
        users = {}
        for name, capabilities, active in (
            ("ops-a", ["operations"], True),
            ("ops-b", ["operations"], True),
            ("admin", ["account_admin"], True),
            ("supervisor", ["ea_rule_admin"], True),
            ("inactive", ["operations"], False),
        ):
            user = User(
                username=name,
                display_name=name,
                password_hash=PASSWORD_HASH,
                active=active,
                operations_team_id=team.id if "operations" in capabilities else None,
            )
            db.add(user)
            db.flush()
            db.add_all(UserCapability(user_id=user.id, capability=cap) for cap in capabilities)
            users[name] = user.id
        db.commit()
        team_id, foreign_id = team.id, foreign.id
    clock = MutableClock()
    checkpoint_endpoint = os.environ.get("CHECKPOINT_TEST_ENDPOINT")
    checkpoint_bucket = f"donut-ea-test-{uuid4().hex[:20]}" if checkpoint_endpoint else None
    settings = Settings(
        environment="test",
        database_url=str(engine.url),
        allowed_origins=["http://testserver"],
        checkpoint_storage_mode="moto" if checkpoint_endpoint else "disabled",
        checkpoint_endpoint_url=checkpoint_endpoint,
        checkpoint_bucket=checkpoint_bucket,
        checkpoint_region="ap-southeast-2" if checkpoint_endpoint else None,
        checkpoint_access_key_id="mock-only" if checkpoint_endpoint else None,
        checkpoint_secret_access_key="mock-only" if checkpoint_endpoint else None,
        checkpoint_session_token="mock-only" if checkpoint_endpoint else None,
    )
    if checkpoint_endpoint:
        from app.modules.audit.checkpoints import _client

        client = _client(settings)
        client.create_bucket(
            Bucket=checkpoint_bucket,
            CreateBucketConfiguration={"LocationConstraint": "ap-southeast-2"},
        )
        client.put_bucket_versioning(
            Bucket=checkpoint_bucket,
            VersioningConfiguration={"Status": "Enabled"},
        )
    app = create_app(settings, engine=engine, clock=clock)

    # Test-only Case probes exercise the dependency future Case routes will consume.
    # No fake Case endpoint is exposed by the production application.
    @app.get("/test/cases/{which}")
    def case_probe(which: str, principal=Depends(get_operations_principal), db=Depends(get_db)):
        require_case_team(principal, foreign_id if which == "foreign" else team_id)
        result = {"case_id": "synthetic", "owner_id": str(users["ops-a"]), "subject": "Demo"}
        db.commit()
        return result

    @app.post("/test/mutation")
    def mutation(principal=Depends(get_operations_principal), db=Depends(get_db)):
        db.commit()
        return {"actor_id": str(principal.user_id)}

    yield {
        "app": app,
        "factory": factory,
        "settings": settings,
        "clock": clock,
        "users": users,
        "team_id": team_id,
        "engine": engine,
    }


@pytest.fixture
def client(runtime):
    with TestClient(runtime["app"]) as value:
        yield value


def login(client, username="ops-a", password=PASSWORD, **kwargs):
    return client.post(
        "/api/auth/login",
        json={"username": username, "password": password},
        headers={"Origin": "http://testserver"},
        **kwargs,
    )


def csrf_headers(client):
    return {"Origin": "http://testserver", "X-CSRF-Token": client.cookies["donut-dev-csrf"]}


# ---------------------------------------------------------------------------
# Case API fixtures: real sign-in through /api/auth/login, no dependency overrides.
# ---------------------------------------------------------------------------


class Api:
    """A signed-in browser session.

    Sends the session cookie on every request and adds the allowed Origin and
    the session-bound CSRF proof to writes, as the frontend does.
    """

    def __init__(self, app, username: str):
        self.client = TestClient(app)
        response = login(self.client, username)
        assert response.status_code == 200, response.text
        self.user_id: str = response.json()["user"]["id"]

    def get(self, url: str, **kwargs):
        return self.client.get(url, **kwargs)

    def _write(self, method: str, url: str, headers=None, **kwargs):
        return self.client.request(
            method, url, headers={**csrf_headers(self.client), **(headers or {})}, **kwargs
        )

    def post(self, url: str, **kwargs):
        return self._write("POST", url, **kwargs)

    def patch(self, url: str, **kwargs):
        return self._write("PATCH", url, **kwargs)

    def put(self, url: str, **kwargs):
        return self._write("PUT", url, **kwargs)

    def delete(self, url: str, **kwargs):
        return self._write("DELETE", url, **kwargs)


@pytest.fixture
def sign_in(runtime):
    """Factory returning a signed-in Api for one of the synthetic accounts."""
    sessions: list[Api] = []

    def _sign_in(username: str) -> Api:
        api = Api(runtime["app"], username)
        sessions.append(api)
        return api

    yield _sign_in
    for api in sessions:
        api.client.close()


@pytest.fixture
def ops_a(sign_in) -> Api:
    return sign_in("ops-a")


@pytest.fixture
def ops_b(sign_in) -> Api:
    return sign_in("ops-b")


@pytest.fixture
def admin(sign_in) -> Api:
    return sign_in("admin")


@pytest.fixture
def supervisor_api(sign_in) -> Api:
    return sign_in("supervisor")


@pytest.fixture
def foreign_ops(runtime, sign_in) -> Api:
    """An Operations colleague in a different team, for cross-team visibility checks."""
    with runtime["factory"]() as db:
        team = db.scalar(
            select(OperationsTeam).where(OperationsTeam.name == "Other synthetic team")
        )
        user = User(
            username="ops-foreign",
            display_name="ops-foreign",
            password_hash=PASSWORD_HASH,
            operations_team_id=team.id,
        )
        db.add(user)
        db.flush()
        db.add(UserCapability(user_id=user.id, capability="operations"))
        db.commit()
    return sign_in("ops-foreign")


@pytest.fixture
def count_rows(runtime):
    """Count rows straight from the database, independent of the read APIs."""

    def _count(model) -> int:
        with runtime["factory"]() as db:
            return db.scalar(select(func.count()).select_from(model)) or 0

    return _count
