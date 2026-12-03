"""Real legacy upgrades remain atomic, checked, retryable and caller-owned."""

from uuid import uuid4

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import column, event, select, table, text
from sqlalchemy.exc import DBAPIError
from test_cases_migration import NOW, _seed_existing_case, _sql
from test_import_ea_migration import _seed_calculation

from alembic import command
from app.core.config import Settings
from app.db.session import make_engine


@pytest.fixture
def sqlite_legacy(tmp_path):
    engine = make_engine(
        Settings(environment="test", database_url=f"sqlite:///{tmp_path / 'legacy.sqlite'}")
    )
    config = Config("alembic.ini")
    try:
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "0009_comment_reactions")
        config.attributes.pop("connection")
        team, user = _seed_existing_case(engine)
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "INSERT INTO calculation_rule_versions (id, version, ea_rate, "
                    "effective_from, effective_to, business_validation_status, created_at) "
                    "VALUES (1, 'EXISTING-SYNTHETIC', 45, '2026-01-01', '2026-12-31', "
                    "'demonstrator', :now)"
                ),
                {"now": NOW},
            )
            connection.execute(
                _sql(
                    "INSERT INTO audit_events (id, entity_kind, entity_id, event_type, "
                    "actor_user_id, operations_team_id, occurred_at, before_values, "
                    "after_values, reason) VALUES (:id, 'case', '1', 'case.updated', "
                    ":user, :team, :now, '{}', '{}', 'Existing audit evidence')"
                ),
                {"id": uuid4(), "user": user, "team": team, "now": NOW},
            )
        _seed_calculation(engine, user)
        yield engine, config
    finally:
        engine.dispose()


def snapshot(connection):
    schema = connection.exec_driver_sql(
        "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name"
    ).all()
    rows = {
        table_name: connection.execute(
            select("*")
            .select_from(table(table_name))
            .order_by(
                *[
                    column(name)
                    for name in (
                        ("user_id", "capability") if table_name == "user_capabilities" else ("id",)
                    )
                ]
            )
        ).all()
        for table_name in (
            "cases",
            "case_blockers",
            "calculation_rule_versions",
            "calculation_results",
            "audit_events",
            "users",
            "user_capabilities",
        )
    }
    return schema, rows, connection.exec_driver_sql("SELECT * FROM alembic_version").all()


@pytest.mark.parametrize("failure", ["table_rebuild", "invalid_reference"])
def test_failed_upgrade_restores_schema_history_triggers_and_can_retry(sqlite_legacy, failure):
    engine, config = sqlite_legacy
    triggered = False

    def fail_migration(connection, _cursor, statement, _parameters, _context, _many):
        nonlocal triggered
        if triggered:
            return
        if failure == "table_rebuild" and "RENAME TO calculation_rule_versions" in statement:
            triggered = True
            raise RuntimeError("Injected failure after dropping the referenced table")
        if (
            failure == "invalid_reference"
            and "CREATE TRIGGER ea_rule_lifecycle_events_no_delete" in statement
        ):
            triggered = True
            connection.exec_driver_sql("UPDATE case_blockers SET case_id = 999999 WHERE id = 1")

    hook = "before_cursor_execute" if failure == "table_rebuild" else "after_cursor_execute"
    with engine.begin() as connection:
        # A caught migration failure must not commit or discard the caller's work.
        connection.execute(text("UPDATE cases SET description = 'Caller-owned edit' WHERE id = 1"))
        before = snapshot(connection)
        config.attributes["connection"] = connection
        event.listen(engine, hook, fail_migration)
        try:
            with pytest.raises(RuntimeError, match="Injected failure|invalid foreign-key"):
                command.upgrade(config, "head")
        finally:
            event.remove(engine, hook, fail_migration)
        assert triggered
        assert connection.in_transaction()
        assert snapshot(connection) == before
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
        assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 0
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        with pytest.raises(DBAPIError, match="FOREIGN KEY"):
            connection.exec_driver_sql("UPDATE case_blockers SET case_id = 999999 WHERE id = 1")
    with engine.begin() as connection:
        assert (
            connection.scalar(text("SELECT description FROM cases WHERE id = 1"))
            == "Caller-owned edit"
        )
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        assert (
            connection.scalar(text("SELECT version_num FROM alembic_version"))
            == ScriptDirectory.from_config(config).get_current_head()
        )


def test_successful_upgrade_can_still_be_rolled_back_by_its_caller(sqlite_legacy):
    engine, config = sqlite_legacy
    with engine.connect() as connection:
        before = snapshot(connection)
    with pytest.raises(RuntimeError, match="Caller rollback"), engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert (
            connection.scalar(text("SELECT version_num FROM alembic_version"))
            == ScriptDirectory.from_config(config).get_current_head()
        )
        raise RuntimeError("Caller rollback")
    with engine.connect() as connection:
        assert snapshot(connection) == before
        assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 0


def test_standalone_alembic_connection_commits_a_populated_upgrade(sqlite_legacy, monkeypatch):
    engine, config = sqlite_legacy
    monkeypatch.setenv("DONUT_ENVIRONMENT", "test")
    monkeypatch.setenv("DONUT_DATABASE_URL", str(engine.url))
    with engine.connect() as connection:
        saved = connection.exec_driver_sql("SELECT * FROM calculation_results").all()
    # No injected connection: exercise the same entry point as `alembic upgrade head`.
    command.upgrade(config, "head")
    command.check(config)
    with engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT * FROM calculation_results").all() == saved
        assert (
            connection.scalar(text("SELECT version_num FROM alembic_version"))
            == ScriptDirectory.from_config(config).get_current_head()
        )
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []


def test_preexisting_invalid_references_abort_before_changing_the_schema(sqlite_legacy):
    engine, config = sqlite_legacy
    with engine.connect() as connection:
        connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
        connection.exec_driver_sql("UPDATE case_blockers SET case_id = 999999 WHERE id = 1")
        connection.commit()
        connection.exec_driver_sql("PRAGMA foreign_keys=ON")
        connection.commit()
    with engine.begin() as connection:
        before = snapshot(connection)
        config.attributes["connection"] = connection
        with pytest.raises(RuntimeError, match="invalid foreign-key"):
            command.upgrade(config, "head")
        assert snapshot(connection) == before
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
        assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 0


def test_migration_preserves_a_callers_deferred_constraints(sqlite_legacy):
    engine, config = sqlite_legacy
    with engine.begin() as connection:
        connection.exec_driver_sql("BEGIN")
        connection.exec_driver_sql("PRAGMA defer_foreign_keys=ON")
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 1
    with engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
        assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 0
