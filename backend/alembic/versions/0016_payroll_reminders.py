"""Sourced team payroll calendars and configurable Sydney calendar-day reminders."""

import sqlalchemy as sa

from alembic import op

revision = "0016_payroll_reminders"
down_revision = "0015_merge_payments_actions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name == "sqlite":
        # sqlite3 legacy transaction mode does not BEGIN for DDL. Make the
        # replacement atomic before deferring incoming audit-chain references.
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
    op.create_table(
        "payroll_settings",
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), primary_key=True
        ),
        sa.Column("warning_days", sa.Integer(), nullable=True),
        sa.Column("special_deadline", sa.Date(), nullable=True),
        sa.Column("special_label", sa.String(120), nullable=True),
        sa.Column("special_source", sa.String(500), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "warning_days IS NULL OR (warning_days >= 0 AND warning_days <= 365)",
            name="ck_payroll_warning_days",
        ),
        sa.CheckConstraint("version >= 1", name="ck_payroll_settings_version"),
        sa.CheckConstraint(
            "(special_deadline IS NULL AND special_label IS NULL AND special_source IS NULL) OR "
            "(special_deadline IS NOT NULL AND special_label IS NOT NULL "
            "AND special_source IS NOT NULL)",
            name="ck_payroll_special_source",
        ),
    )
    op.create_table(
        "payroll_cycles",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("cutoff", sa.Date(), nullable=False),
        sa.Column("pay_date", sa.Date(), nullable=False),
        sa.Column("source", sa.String(500), nullable=False),
        sa.Column("active", sa.Boolean(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.CheckConstraint("period_end >= period_start", name="ck_payroll_cycle_period"),
        sa.CheckConstraint("pay_date >= cutoff", name="ck_payroll_cycle_paydate"),
        sa.CheckConstraint("version >= 1", name="ck_payroll_cycle_version"),
    )
    op.create_index(
        "ix_payroll_cycles_operations_team_id", "payroll_cycles", ["operations_team_id"]
    )
    op.create_table(
        "case_payroll_cycles",
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id"), primary_key=True),
        sa.Column("cycle_id", sa.Uuid(), sa.ForeignKey("payroll_cycles.id"), nullable=True),
    )
    op.create_index("ix_case_payroll_cycles_cycle_id", "case_payroll_cycles", ["cycle_id"])
    _audit_constraints(include_payroll=True)


def _audit_constraints(*, include_payroll: bool) -> None:
    if op.get_bind().dialect.name == "sqlite":
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
    kind = (
        "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', "
        "'reconciliation', 'payroll')"
    )
    scope = (
        "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll') "
        "AND operations_team_id IS NOT NULL) OR (entity_kind = 'account' "
        "AND operations_team_id IS NULL) OR entity_kind = 'ea_rule'"
    )
    if not include_payroll:
        kind = kind.replace(", 'payroll'", "")
        scope = scope.replace(", 'payroll'", "")
    if op.get_bind().dialect.name == "sqlite":
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint("ck_audit_entity_kind", kind)
        batch.create_check_constraint("ck_audit_team_scope", scope)
    if op.get_bind().dialect.name == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{operation.lower()} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END"
            )
        violations = op.get_bind().exec_driver_sql("PRAGMA foreign_key_check").all()
        if violations:
            raise RuntimeError("Payroll migration would break existing foreign keys.")
        # All references now point at the fully copied replacement table.
        op.execute("PRAGMA defer_foreign_keys=OFF")


def downgrade() -> None:
    # Reverting an unused feature is safe; never erase configuration or history.
    for table in ("payroll_settings", "payroll_cycles", "case_payroll_cycles"):
        if op.get_bind().scalar(sa.select(sa.func.count()).select_from(sa.table(table))):
            raise RuntimeError("Payroll reminder history is preserved; use a forward migration.")
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM audit_events WHERE entity_kind = 'payroll'")
    ):
        raise RuntimeError("Payroll reminder history is preserved; use a forward migration.")
    _audit_constraints(include_payroll=False)
    op.drop_table("case_payroll_cycles")
    op.drop_table("payroll_cycles")
    op.drop_table("payroll_settings")
