"""Keep large calculation amounts exact when stored by SQLite."""

import sqlalchemy as sa

from alembic import op

revision = "0008_exact_sqlite_money"
down_revision = "0007_rule_business_validation"
branch_labels = None
depends_on = None


def _sqlite_append_only_trigger() -> None:
    for operation in ("UPDATE", "DELETE"):
        op.execute(
            f"CREATE TRIGGER calculation_results_no_{operation.lower()} "
            f"BEFORE {operation} ON calculation_results "
            "BEGIN SELECT RAISE(ABORT, 'calculation_results is append-only'); END"
        )


def upgrade() -> None:
    if op.get_bind().dialect.name != "sqlite":
        return

    # SQLite NUMERIC affinity stores large values as IEEE-754 REAL, which can
    # change cents. Rebuild the table with TEXT-affinity amount columns.
    with op.batch_alter_table("calculation_results", recreate="always") as batch:
        for name in ("agreed_amount", "base_ea", "above_ea"):
            batch.alter_column(name, existing_type=sa.Numeric(20, 2), type_=sa.String(32))

    # SQLite drops table triggers during the batch table rebuild.
    _sqlite_append_only_trigger()


def downgrade() -> None:
    if op.get_bind().dialect.name != "sqlite":
        return

    with op.batch_alter_table("calculation_results", recreate="always") as batch:
        for name in ("agreed_amount", "base_ea", "above_ea"):
            batch.alter_column(name, existing_type=sa.String(32), type_=sa.Numeric(20, 2))

    _sqlite_append_only_trigger()
