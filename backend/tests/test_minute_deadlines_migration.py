"""Legacy calendar dates become local end-of-day instants without changing history."""

from datetime import UTC, date, datetime
from uuid import uuid4

import sqlalchemy as sa
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command
from app.core.deadlines import as_utc


def test_legacy_deadlines_migrate_with_sydney_dst_and_preserve_case(tmp_path):
    with database_at(tmp_path, "0018_resolution_review") as (engine, migrate):
        team, user = _seed_existing_case(engine)
        before = _case_row(engine)
        cycle_id = uuid4()
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "INSERT INTO case_actions (case_id, description, deadline, deadline_source, "
                    "status, created_by_user_id, created_at, updated_by_user_id, updated_at) "
                    "VALUES (1, 'Synthetic action', '2026-10-23', 'Schedule', 'active', "
                    ":user, :now, :user, :now)"
                ),
                {"user": user, "now": NOW},
            )
            connection.execute(
                _sql(
                    "INSERT INTO payroll_settings (operations_team_id, warning_days, "
                    "special_deadline, special_label, special_source, version) "
                    "VALUES (:team, 1, '2027-06-23', 'Synthetic exception', 'Schedule', 1)"
                ),
                {"team": team},
            )
            connection.execute(
                _sql(
                    "INSERT INTO payroll_cycles (id, operations_team_id, label, period_start, "
                    "period_end, cutoff, pay_date, source, active, version) VALUES "
                    "(:id, :team, 'Synthetic cycle', '2026-10-01', '2026-10-23', "
                    "'2026-10-23', '2026-10-23', 'Schedule', true, 1)"
                ),
                {"id": cycle_id, "team": team},
            )
            connection.execute(
                _sql("INSERT INTO case_payroll_cycles (case_id, cycle_id) VALUES (1, :id)"),
                {"id": cycle_id},
            )
        migrate(command.upgrade, "0019_minute_deadlines")
        assert _case_row(engine) == before
        metadata = sa.MetaData()
        actions = sa.Table("case_actions", metadata, autoload_with=engine)
        settings = sa.Table("payroll_settings", metadata, autoload_with=engine)
        cycles = sa.Table("payroll_cycles", metadata, autoload_with=engine)
        with engine.connect() as connection:
            assert as_utc(connection.scalar(sa.select(actions.c.deadline))) == datetime(
                2026, 10, 23, 12, 59, tzinfo=UTC
            )
            assert as_utc(connection.scalar(sa.select(settings.c.special_deadline))) == datetime(
                2027, 6, 23, 13, 59, tzinfo=UTC
            )
            assert as_utc(connection.scalar(sa.select(cycles.c.cutoff))) == datetime(
                2026, 10, 23, 12, 59, tzinfo=UTC
            )
            assert connection.scalar(sa.select(cycles.c.pay_date)) == date(2026, 10, 23)
            assert connection.scalar(sa.text("SELECT case_id FROM case_payroll_cycles")) == 1
