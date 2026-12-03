"""Upgrade from either published branch or both, retaining existing business rows."""

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from test_case_actions_migration import INSERT
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command

# Raises if migration branches do not converge; later revisions may follow the merge.
HEAD = ScriptDirectory.from_config(Config("alembic.ini")).get_current_head()


def test_single_migration_head():
    assert ScriptDirectory.from_config(Config("alembic.ini")).get_heads() == [HEAD]


@pytest.mark.parametrize(
    "existing",
    ["0012_merge_imports_ea", "0013_actual_payment_imports", "0014_case_actions", "both"],
)
def test_upgrade_from_either_branch_preserves_existing_case_and_action(tmp_path, existing):
    revision = "0013_actual_payment_imports" if existing == "both" else existing
    with database_at(tmp_path, revision) as (engine, migrate):
        _team, user = _seed_existing_case(engine)
        if existing == "both":
            migrate(command.upgrade, "0014_case_actions")
        before = _case_row(engine)
        has_action = "case_actions" in inspect(engine).get_table_names()
        if has_action:
            with engine.begin() as connection:
                connection.execute(
                    _sql(INSERT), {"d": "Follow up with finance", "user": user, "now": NOW}
                )
        migrate(command.upgrade, "head")
        assert _case_row(engine) == before
        assert {"actual_payments", "case_actions"} <= set(inspect(engine).get_table_names())
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalars().all() == [HEAD]
            assert connection.scalar(text("SELECT count(*) FROM case_actions")) == int(has_action)
            if has_action:
                assert (
                    connection.scalar(text("SELECT description FROM case_actions"))
                    == "Follow up with finance"
                )
