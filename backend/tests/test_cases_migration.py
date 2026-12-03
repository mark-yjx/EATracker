"""Migration 0004: existing cases and references survive the reference becoming optional."""

import os
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.config import Config
from sqlalchemy import DateTime, Uuid, bindparam, create_engine, inspect, text

from alembic import command
from app.core.config import Settings
from app.db.session import make_engine

BEFORE, AFTER = "0003_cases", "0004_optional_business_reference"
NOW = datetime(2026, 10, 7, tzinfo=UTC)


@contextmanager
def database_at(tmp_path, revision):
    """A disposable database migrated to `revision`, on the same backend as the suite."""
    url = os.environ.get("TEST_DATABASE_URL")
    admin = schema = None
    if url:
        admin = create_engine(url)
        schema = "donut_test_" + uuid4().hex
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine = create_engine(url, connect_args={"options": f"-csearch_path={schema}"})
    else:
        engine = make_engine(
            Settings(environment="test", database_url=f"sqlite:///{tmp_path / 'migration.sqlite'}")
        )
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))

    def migrate(direction, target):
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            direction(config, target)

    migrate(command.upgrade, revision)
    try:
        yield engine, migrate
    finally:
        engine.dispose()
        if admin is not None:
            with admin.begin() as connection:
                connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            admin.dispose()


def _sql(statement: str):
    """Raw SQL with typed IDs and timestamps, so it runs on PostgreSQL and SQLite alike."""
    types = {"id": Uuid(), "team": Uuid(), "user": Uuid(), "now": DateTime(timezone=True)}
    names = [name for name in types if f":{name}" in statement]
    return text(statement).bindparams(*(bindparam(name, type_=types[name]) for name in names))


def _seed_existing_case(engine):
    team, user = uuid4(), uuid4()
    with engine.begin() as connection:
        connection.execute(
            _sql("INSERT INTO operations_teams (id, name) VALUES (:id, 'Synthetic team')"),
            {"id": team},
        )
        connection.execute(
            _sql(
                "INSERT INTO users (id, username, display_name, password_hash, active, "
                "operations_team_id, version) "
                "VALUES (:id, 'ops-old', 'ops-old', 'x', true, :team, 1)"
            ),
            {"id": user, "team": team},
        )
        connection.execute(
            _sql(
                "INSERT INTO cases (id, payment_id, operations_team_id, subject, description, "
                "business_reference, approved_hours, stage, owner_user_id, source, "
                "created_by_user_id, created_at, updated_at, version) "
                "VALUES (1, 'AEA-2026-000001', :team, 'Existing case', 'Created before 0004', "
                "'SOW-2026-014', 20, 'Approved', :user, 'manual_entry', :user, :now, :now, 3)"
            ),
            {"team": team, "user": user, "now": NOW},
        )
        connection.execute(
            _sql(
                "INSERT INTO case_blockers (id, case_id, description, created_by_user_id, "
                "created_at, updated_at) VALUES (1, 1, 'Waiting for HR', :user, :now, :now)"
            ),
            {"user": user, "now": NOW},
        )
    return team, user


def _case_row(engine):
    with engine.connect() as connection:
        return connection.execute(
            text(
                "SELECT payment_id, subject, description, business_reference, approved_hours, "
                "stage, version FROM cases WHERE id = 1"
            )
        ).one()


def _reference_column(engine):
    return next(
        c for c in inspect(engine).get_columns("cases") if c["name"] == "business_reference"
    )


def test_existing_cases_and_references_are_kept_when_the_reference_becomes_optional(tmp_path):
    with database_at(tmp_path, BEFORE) as (engine, migrate):
        team, user = _seed_existing_case(engine)
        before = _case_row(engine)
        assert _reference_column(engine)["nullable"] is False

        migrate(command.upgrade, AFTER)

        assert _case_row(engine) == before
        assert before.business_reference == "SOW-2026-014"
        assert _reference_column(engine)["nullable"] is True
        indexes = {index["name"] for index in inspect(engine).get_indexes("cases")}
        assert "ix_cases_business_reference" in indexes
        with engine.begin() as connection:
            # The blocker still points at its case, and a case may now have no reference.
            assert connection.scalar(text("SELECT case_id FROM case_blockers WHERE id = 1")) == 1
            connection.execute(
                _sql(
                    "INSERT INTO cases (id, payment_id, operations_team_id, subject, description, "
                    "stage, owner_user_id, source, created_by_user_id, created_at, updated_at, "
                    "version) VALUES (2, 'AEA-2026-000002', :team, 'New case', 'No reference yet', "
                    "'Requested', :user, 'manual_entry', :user, :now, :now, 1)"
                ),
                {"team": team, "user": user, "now": NOW},
            )
            assert (
                connection.scalar(text("SELECT business_reference FROM cases WHERE id = 2")) is None
            )


def test_downgrade_refuses_to_invent_a_reference_and_keeps_the_data(tmp_path):
    with database_at(tmp_path, AFTER) as (engine, migrate):
        _seed_existing_case(engine)
        with engine.begin() as connection:
            connection.execute(text("UPDATE cases SET business_reference = NULL WHERE id = 1"))
        with pytest.raises(RuntimeError, match="no business reference"):
            migrate(command.downgrade, BEFORE)
        assert _case_row(engine).subject == "Existing case"
        assert _reference_column(engine)["nullable"] is True

        # Once every case has a reference again, the downgrade keeps the rows.
        with engine.begin() as connection:
            connection.execute(text("UPDATE cases SET business_reference = 'SOW-1' WHERE id = 1"))
        migrate(command.downgrade, BEFORE)
        assert _case_row(engine).business_reference == "SOW-1"
        assert _reference_column(engine)["nullable"] is False
