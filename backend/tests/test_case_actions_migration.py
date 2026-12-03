"""Migration 0014: case actions on a database that already holds cases."""

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command

BEFORE, AFTER = "0013_case_supervisor_capability", "0014_case_actions"
INSERT = (
    "INSERT INTO case_actions (case_id, description, status, created_by_user_id, created_at, "
    "updated_by_user_id, updated_at) VALUES (1, :d, 'active', :user, :now, :user, :now)"
)


def test_existing_cases_start_without_actions_and_only_one_can_be_active(tmp_path):
    with database_at(tmp_path, BEFORE) as (engine, migrate):
        _team, user = _seed_existing_case(engine)
        before = _case_row(engine)

        migrate(command.upgrade, AFTER)

        assert _case_row(engine) == before
        assert "case_actions" in inspect(engine).get_table_names()
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT count(*) FROM case_actions")) == 0
        with engine.begin() as connection:
            connection.execute(_sql(INSERT), {"d": "First", "user": user, "now": NOW})
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(_sql(INSERT), {"d": "Second", "user": user, "now": NOW})
        # A deadline without its source is refused by the database too.
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text("UPDATE case_actions SET deadline = '2026-10-09' WHERE case_id = 1")
            )
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "UPDATE case_actions SET status = 'completed', completed_at = :now, "
                    "completed_by_user_id = :user, responsible_user_id_at_completion = :user"
                ),
                {"user": user, "now": NOW},
            )
            connection.execute(_sql(INSERT), {"d": "Next", "user": user, "now": NOW})

        migrate(command.downgrade, BEFORE)
        assert "case_actions" not in inspect(engine).get_table_names()
        assert _case_row(engine) == before
