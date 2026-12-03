"""Allow a reasoned difference acceptance without changing immutable comparisons."""

import sqlalchemy as sa

from alembic import op

revision = "0017_difference_review"
down_revision = "0016_payroll_reminders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    _status_constraint(acceptance=True)


def _status_constraint(*, acceptance: bool) -> None:
    table = "reconciliation_investigation_entries"
    statuses = "status IN ('investigating', 'awaiting_finance', 'awaiting_payment')"
    if acceptance:
        statuses = statuses[:-1] + ", 'accepted_difference')"
    if op.get_bind().dialect.name == "sqlite":
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        for action in ("update", "delete"):
            op.execute(f"DROP TRIGGER {table}_no_{action}")
    with op.batch_alter_table(table) as batch:
        batch.drop_constraint("ck_reconciliation_investigation_status", type_="check")
        batch.create_check_constraint(
            "ck_reconciliation_investigation_status",
            statuses,
        )
    if op.get_bind().dialect.name == "sqlite":
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END"
            )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM reconciliation_investigation_entries "
            "WHERE status = 'accepted_difference'"
        )
    ):
        raise RuntimeError("Difference review history is preserved; use a forward migration.")
    _status_constraint(acceptance=False)
