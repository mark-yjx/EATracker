from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect
from test_cases_migration import _case_row, _seed_existing_case, database_at

from alembic import command
from app.modules.allocations.models import HISTORY_TABLES


def test_upgrade_preserves_existing_case_and_has_one_head(tmp_path):
    with database_at(tmp_path, "0025_review_policy") as (engine, migrate):
        _seed_existing_case(engine)
        before = _case_row(engine)
        migrate(command.upgrade, "head")
        assert _case_row(engine) == before
        assert set(HISTORY_TABLES) <= set(inspect(engine).get_table_names())
        # Later packages extend the chain; there is still exactly one head.
        assert len(ScriptDirectory.from_config(Config("alembic.ini")).get_heads()) == 1


def test_empty_allocation_tables_can_downgrade_without_removing_prior_case(tmp_path):
    with database_at(tmp_path, "head") as (engine, migrate):
        _seed_existing_case(engine)
        before = _case_row(engine)
        migrate(command.downgrade, "0025_review_policy")
        assert _case_row(engine) == before
        assert not set(HISTORY_TABLES) & set(inspect(engine).get_table_names())
