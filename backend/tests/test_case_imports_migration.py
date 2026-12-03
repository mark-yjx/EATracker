"""Migration 0010: import tables on a database that already holds Cases.

The tables are new, so no existing record carries a Payment Reference and
nothing can be merged by case-folding. The test checks that existing Cases are
untouched and that the database itself enforces one reference per team.
"""

from uuid import uuid4

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.exc import IntegrityError
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command

BEFORE, AFTER = "0009_comment_reactions", "0010_case_imports"
TABLES = {"case_import_batches", "case_import_rows", "case_import_references"}

INSERT_REFERENCE = (
    "INSERT INTO case_import_references (id, operations_team_id, payment_reference, "
    "canonical_version, content_sha256, snapshot, case_id, created_at) "
    "VALUES (:n, :team, :reference, 1, 'h', '{}', :case_id, :now)"
)


def test_import_tables_are_added_without_touching_existing_cases(tmp_path):
    with database_at(tmp_path, BEFORE) as (engine, migrate):
        team, user = _seed_existing_case(engine)
        before = _case_row(engine)

        migrate(command.upgrade, AFTER)

        assert _case_row(engine) == before
        assert TABLES <= set(inspect(engine).get_table_names())
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "INSERT INTO cases (id, payment_id, operations_team_id, subject, "
                    "description, stage, owner_user_id, source, created_by_user_id, "
                    "created_at, updated_at, version) VALUES (2, 'AEA-2026-000002', :team, "
                    "'Imported', 'From a file', 'Requested', :user, 'manual_entry', :user, "
                    ":now, :now, 1)"
                ),
                {"team": team, "user": user, "now": NOW},
            )
            connection.execute(
                _sql(INSERT_REFERENCE.replace(":n,", "1,").replace(":case_id", "1")),
                {"team": team, "reference": "PAY-0101", "now": NOW},
            )

        # A second Case for the same canonical reference in the same team is refused.
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                _sql(INSERT_REFERENCE.replace(":n,", "2,").replace(":case_id", "2")),
                {"team": team, "reference": "PAY-0101", "now": NOW},
            )

        # Another team may use the same reference.
        other = uuid4()
        with engine.begin() as connection:
            connection.execute(
                _sql("INSERT INTO operations_teams (id, name) VALUES (:id, 'Other team')"),
                {"id": other},
            )
            connection.execute(
                _sql(INSERT_REFERENCE.replace(":n,", "3,").replace(":case_id", "2")),
                {"team": other, "reference": "PAY-0101", "now": NOW},
            )

        migrate(command.downgrade, BEFORE)
        assert not TABLES & set(inspect(engine).get_table_names())
        assert _case_row(engine) == before
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT count(*) FROM cases")) == 2
