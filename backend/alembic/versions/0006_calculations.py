"""Add immutable EA rule versions and calculation result history."""

import sqlalchemy as sa

from alembic import op

revision = "0006_calculations"
down_revision = "0005_case_comments"
branch_labels = None
depends_on = None


def _append_only(table: str) -> None:
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        function = f"reject_{table}_mutation"
        op.execute(
            f"CREATE FUNCTION {function}() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            f"RAISE EXCEPTION '{table} is append-only' USING ERRCODE = '42501'; "
            "END; $$"
        )
        op.execute(
            f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
            f"FOR EACH ROW EXECUTE FUNCTION {function}()"
        )
        op.execute(
            f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
            f"FOR EACH STATEMENT EXECUTE FUNCTION {function}()"
        )
    elif dialect == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER {table}_no_{operation.lower()} BEFORE {operation} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END"
            )
    else:
        raise RuntimeError("Calculation history supports PostgreSQL and SQLite only.")


def upgrade() -> None:
    op.create_table(
        "calculation_rule_versions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("version", sa.String(50), nullable=False, unique=True),
        sa.Column("ea_rate", sa.Numeric(12, 4), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("effective_to", sa.Date(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("ea_rate > 0", name="ck_calculation_rules_positive_rate"),
        sa.CheckConstraint(
            "effective_to >= effective_from", name="ck_calculation_rules_effective_dates"
        ),
    )
    op.create_index(
        "ix_calculation_rules_effective_dates",
        "calculation_rule_versions",
        ["effective_from", "effective_to"],
    )
    op.create_table(
        "calculation_results",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "case_id", sa.Integer(), sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("calculation_version", sa.Integer(), nullable=False),
        sa.Column("case_version", sa.Integer(), nullable=False),
        sa.Column("approved_hours", sa.Numeric(10, 2)),
        sa.Column("agreed_rate", sa.Numeric(12, 2)),
        sa.Column("work_start_date", sa.Date()),
        sa.Column("work_end_date", sa.Date()),
        sa.Column(
            "rule_version_id",
            sa.Integer(),
            sa.ForeignKey("calculation_rule_versions.id", ondelete="RESTRICT"),
        ),
        sa.Column("rule_version", sa.String(50)),
        sa.Column("ea_rate", sa.Numeric(12, 4)),
        sa.Column("rule_effective_from", sa.Date()),
        sa.Column("rule_effective_to", sa.Date()),
        sa.Column("agreed_amount", sa.Numeric(20, 2)),
        sa.Column("base_ea", sa.Numeric(20, 2)),
        sa.Column("above_ea", sa.Numeric(20, 2)),
        sa.Column("formula_version", sa.String(50), nullable=False),
        sa.Column("formula_expression", sa.String(500), nullable=False),
        sa.Column("rounding_mode", sa.String(30), nullable=False),
        sa.Column("rounding_scale", sa.Integer(), nullable=False),
        sa.Column("calculation_steps", sa.JSON(), nullable=False),
        sa.Column("validation_status", sa.String(30), nullable=False),
        sa.Column("validation_issues", sa.JSON(), nullable=False),
        sa.Column(
            "calculated_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("calculated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "case_id", "calculation_version", name="uq_calculation_results_case_version"
        ),
        sa.CheckConstraint("calculation_version >= 1", name="ck_calculation_version"),
        sa.CheckConstraint("case_version >= 1", name="ck_calculation_case_version"),
        sa.CheckConstraint("rounding_scale = 2", name="ck_calculation_rounding_scale"),
        sa.CheckConstraint(
            "(rule_version_id IS NULL AND rule_version IS NULL AND ea_rate IS NULL "
            "AND rule_effective_from IS NULL AND rule_effective_to IS NULL) OR "
            "(rule_version_id IS NOT NULL AND rule_version IS NOT NULL AND ea_rate IS NOT NULL "
            "AND rule_effective_from IS NOT NULL AND rule_effective_to IS NOT NULL)",
            name="ck_calculation_rule_snapshot_complete",
        ),
        sa.CheckConstraint(
            "(agreed_amount IS NULL AND base_ea IS NULL AND above_ea IS NULL) OR "
            "(agreed_amount IS NOT NULL AND base_ea IS NOT NULL AND above_ea IS NOT NULL)",
            name="ck_calculation_amounts_complete",
        ),
        sa.CheckConstraint(
            "validation_status != 'valid' OR agreed_amount IS NOT NULL",
            name="ck_calculation_valid_has_amounts",
        ),
        sa.CheckConstraint(
            "validation_status IN ('valid', 'review_required', 'invalid')",
            name="ck_calculation_validation_status",
        ),
    )
    op.create_index("ix_calculation_results_case_id", "calculation_results", ["case_id"])
    op.create_index(
        "ix_calculation_results_case_time",
        "calculation_results",
        ["case_id", "calculated_at", "id"],
    )
    _append_only("calculation_rule_versions")
    _append_only("calculation_results")


def downgrade() -> None:
    dialect = op.get_bind().dialect.name
    op.drop_table("calculation_results")
    op.drop_table("calculation_rule_versions")
    if dialect == "postgresql":
        op.execute("DROP FUNCTION reject_calculation_results_mutation()")
        op.execute("DROP FUNCTION reject_calculation_rule_versions_mutation()")
