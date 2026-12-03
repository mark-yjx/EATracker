"""Use UTC instants for action and payroll deadlines, preserving legacy local days.

A legacy date becomes 23:59 Australia/Sydney on that date (including its actual
DST offset). Existing audit history remains unchanged and shows the original
calendar-date entry. Pay dates and period boundaries remain calendar dates.
"""

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

import sqlalchemy as sa

from alembic import op

revision = "0019_minute_deadlines"
down_revision = "0018_resolution_review"
branch_labels = None
depends_on = None

COLUMNS = (
    ("case_actions", "id", "deadline"),
    ("payroll_settings", "operations_team_id", "special_deadline"),
    ("payroll_cycles", "id", "cutoff"),
)


def upgrade() -> None:
    connection = op.get_bind()
    postgres = connection.dialect.name == "postgresql"
    old_values = {}
    if not postgres:
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
        for table, key, column in COLUMNS:
            target = sa.table(table, sa.column(key), sa.column(column))
            old_values[table] = connection.execute(
                sa.select(target.c[key], target.c[column]).where(target.c[column].is_not(None))
            ).all()
    # Comparing a DATE directly with an instant would wrongly reject a same-day
    # pay date. PostgreSQL enforces the Sydney date; API validation covers SQLite.
    with op.batch_alter_table("payroll_cycles") as batch:
        batch.drop_constraint("ck_payroll_cycle_paydate", type_="check")
    for table, key, column in COLUMNS:
        if postgres:
            op.alter_column(
                table,
                column,
                existing_type=sa.Date(),
                type_=sa.DateTime(timezone=True),
                postgresql_using=f"({column} + TIME '23:59') AT TIME ZONE 'Australia/Sydney'",
            )
        else:
            with op.batch_alter_table(table) as batch:
                batch.alter_column(
                    column, existing_type=sa.Date(), type_=sa.DateTime(timezone=True)
                )
            for identifier, old_date in old_values[table]:
                local = datetime.combine(
                    date.fromisoformat(str(old_date)), time(23, 59), ZoneInfo("Australia/Sydney")
                )
                utc = local.astimezone(UTC).replace(tzinfo=None)
                target = sa.table(table, sa.column(key), sa.column(column))
                connection.execute(
                    target.update().where(target.c[key] == identifier).values({column: utc})
                )
    if postgres:
        op.create_check_constraint(
            "ck_payroll_cycle_paydate",
            "payroll_cycles",
            "pay_date >= (cutoff AT TIME ZONE 'Australia/Sydney')::date",
        )
    else:
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Minute deadline migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")


def downgrade() -> None:
    raise RuntimeError(
        "Minute-precise deadline history must be preserved; use a forward migration."
    )
