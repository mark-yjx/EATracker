"""Add immutable actual-payment source deliveries and team-scoped audit events."""

import sqlalchemy as sa

from alembic import op

revision = "0013_actual_payment_imports"
down_revision = "0012_merge_imports_ea"
branch_labels = None
depends_on = None


def _append_only(table: str) -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        function = f"reject_{table}_mutation"
        op.execute(
            f"CREATE FUNCTION {function}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN "
            f"RAISE EXCEPTION '{table} is append-only' USING ERRCODE = '42501'; END; $$"
        )
        op.execute(
            f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
            f"FOR EACH ROW EXECUTE FUNCTION {function}()"
        )
        op.execute(
            f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
            f"FOR EACH STATEMENT EXECUTE FUNCTION {function}()"
        )
    elif bind.dialect.name == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER {table}_no_{operation.lower()} BEFORE {operation} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END"
            )
    else:
        raise RuntimeError("Actual-payment migrations support PostgreSQL and SQLite only.")


def upgrade() -> None:
    bind = op.get_bind()
    op.create_table(
        "actual_payment_imports",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("source_name", sa.String(120), nullable=False),
        sa.Column("source_reference", sa.String(300), nullable=False),
        sa.Column("source_kind", sa.String(16), nullable=False),
        sa.Column("amount_basis", sa.String(32), nullable=False),
        sa.Column("currency", sa.String(12), nullable=True),
        sa.Column("period_start", sa.Date(), nullable=True),
        sa.Column("period_end", sa.Date(), nullable=True),
        sa.Column("cutoff_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("coverage_status", sa.String(16), nullable=False),
        sa.Column("idempotency_key", sa.String(100), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column(
            "created_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_payment_import_coverage",
        ),
        sa.CheckConstraint(
            "source_kind IN ('synthetic', 'supplied')", name="ck_payment_import_source_kind"
        ),
        sa.CheckConstraint(
            "amount_basis IN ('above_ea_supplement', 'total_pay', 'base_ea', 'unknown')",
            name="ck_payment_import_amount_basis",
        ),
        sa.CheckConstraint("length(request_sha256) = 64", name="ck_payment_import_hash"),
        sa.UniqueConstraint("operations_team_id", "idempotency_key", name="uq_payment_import_key"),
    )
    op.create_index(
        "ix_actual_payment_imports_operations_team_id",
        "actual_payment_imports",
        ["operations_team_id"],
    )
    op.create_table(
        "actual_payments",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("source_name", sa.String(120), nullable=False),
        sa.Column("source_reference", sa.String(300), nullable=False),
        sa.Column("external_row_id", sa.String(200), nullable=False),
        sa.Column("payment_reference", sa.String(200), nullable=True),
        sa.Column("amount", sa.String(100), nullable=True),
        sa.Column("amount_basis", sa.String(32), nullable=False),
        sa.Column("currency", sa.String(12), nullable=True),
        sa.Column("paid_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("source_payload", sa.JSON(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column(
            "first_import_id",
            sa.Uuid(),
            sa.ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "created_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("length(content_sha256) = 64", name="ck_actual_payment_content_hash"),
        sa.CheckConstraint(
            "amount_basis IN ('above_ea_supplement', 'total_pay', 'base_ea', 'unknown')",
            name="ck_actual_payment_basis",
        ),
        sa.UniqueConstraint(
            "operations_team_id",
            "source_name",
            "source_reference",
            "external_row_id",
            name="uq_actual_payment_source_row",
        ),
    )
    op.create_index(
        "ix_actual_payments_operations_team_id", "actual_payments", ["operations_team_id"]
    )
    op.create_index(
        "ix_actual_payments_payment_reference", "actual_payments", ["payment_reference"]
    )
    op.create_index("ix_actual_payments_first_import_id", "actual_payments", ["first_import_id"])
    op.create_table(
        "actual_payment_import_rows",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "import_id",
            sa.Uuid(),
            sa.ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("row_number", sa.Integer(), nullable=False),
        sa.Column("external_row_id", sa.String(200), nullable=False),
        sa.Column("outcome", sa.String(16), nullable=False),
        sa.Column("submitted_payload", sa.JSON(), nullable=False),
        sa.Column("submitted_sha256", sa.String(64), nullable=False),
        sa.Column(
            "actual_payment_id",
            sa.Uuid(),
            sa.ForeignKey("actual_payments.id", ondelete="RESTRICT"),
            nullable=True,
        ),
        sa.CheckConstraint(
            "outcome IN ('imported', 'duplicate', 'conflict')",
            name="ck_payment_import_row_outcome",
        ),
        sa.UniqueConstraint("import_id", "row_number", name="uq_payment_import_rows_number"),
    )
    op.create_index(
        "ix_actual_payment_import_rows_import_id", "actual_payment_import_rows", ["import_id"]
    )
    op.create_index(
        "ix_actual_payment_import_rows_actual_payment_id",
        "actual_payment_import_rows",
        ["actual_payment_id"],
    )
    op.create_table(
        "case_reconciliation_runs",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "case_id",
            sa.Integer(),
            sa.ForeignKey("cases.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("run_version", sa.Integer(), nullable=False),
        sa.Column("case_version", sa.Integer(), nullable=False),
        sa.Column(
            "calculation_result_id",
            sa.Integer(),
            sa.ForeignKey("calculation_results.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("calculation_version", sa.Integer(), nullable=False),
        sa.Column("rule_version", sa.String(50), nullable=True),
        sa.Column("source_kind", sa.String(16), nullable=True),
        sa.Column(
            "source_import_id",
            sa.Uuid(),
            sa.ForeignKey("actual_payment_imports.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("source_name", sa.String(120), nullable=True),
        sa.Column("source_reference", sa.String(300), nullable=True),
        sa.Column("period_start", sa.Date(), nullable=True),
        sa.Column("period_end", sa.Date(), nullable=True),
        sa.Column("cutoff_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("coverage_explanation", sa.String(1000), nullable=True),
        sa.Column("match_rule_version", sa.String(50), nullable=False),
        sa.Column("expected_basis", sa.String(30), nullable=False),
        sa.Column("expected_currency", sa.String(12), nullable=True),
        sa.Column("actual_basis", sa.String(32), nullable=True),
        sa.Column("expected_amount", sa.String(100), nullable=True),
        sa.Column("actual_amount", sa.String(100), nullable=True),
        sa.Column("actual_currency", sa.String(12), nullable=True),
        sa.Column("variance_formula", sa.String(100), nullable=False),
        sa.Column("variance", sa.String(100), nullable=True),
        sa.Column("match_status", sa.String(16), nullable=False),
        sa.Column("coverage_status", sa.String(16), nullable=False),
        sa.Column("aggregation_method", sa.String(16), nullable=True),
        sa.Column("reason", sa.String(2000), nullable=True),
        sa.Column("idempotency_key", sa.String(100), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column(
            "created_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("run_version >= 1", name="ck_reconciliation_run_version"),
        sa.CheckConstraint("case_version >= 1", name="ck_reconciliation_case_version"),
        sa.CheckConstraint(
            "expected_basis = 'above_ea_supplement'",
            name="ck_reconciliation_expected_basis",
        ),
        sa.CheckConstraint(
            "match_status IN ('matched', 'partial', 'ambiguous', "
            "'unmatched', 'unknown', 'duplicate')",
            name="ck_reconciliation_match_status",
        ),
        sa.CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_reconciliation_coverage",
        ),
        sa.CheckConstraint(
            "aggregation_method IS NULL OR aggregation_method IN ('single', 'sum')",
            name="ck_reconciliation_aggregation",
        ),
        sa.CheckConstraint("length(request_sha256) = 64", name="ck_reconciliation_request_hash"),
        sa.UniqueConstraint("case_id", "run_version", name="uq_reconciliation_case_version"),
        sa.UniqueConstraint("operations_team_id", "idempotency_key", name="uq_reconciliation_key"),
    )
    op.create_index(
        "ix_case_reconciliation_runs_operations_team_id",
        "case_reconciliation_runs",
        ["operations_team_id"],
    )
    op.create_index("ix_case_reconciliation_runs_case_id", "case_reconciliation_runs", ["case_id"])
    op.create_index(
        "ix_case_reconciliation_runs_source_import_id",
        "case_reconciliation_runs",
        ["source_import_id"],
    )
    op.create_index(
        "ix_case_reconciliation_runs_calculation_result_id",
        "case_reconciliation_runs",
        ["calculation_result_id"],
    )
    op.create_table(
        "reconciliation_payments",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "run_id",
            sa.Uuid(),
            sa.ForeignKey("case_reconciliation_runs.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "actual_payment_id",
            sa.Uuid(),
            sa.ForeignKey("actual_payments.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.UniqueConstraint("run_id", "actual_payment_id", name="uq_reconciliation_payment_row"),
    )
    op.create_index("ix_reconciliation_payments_run_id", "reconciliation_payments", ["run_id"])
    op.create_index(
        "ix_reconciliation_payments_actual_payment_id",
        "reconciliation_payments",
        ["actual_payment_id"],
    )
    op.add_column(
        "reconciliation_payments",
        sa.Column("disposition", sa.String(16), nullable=False, server_default="included"),
    )
    # SQLite cannot ALTER COLUMN to drop the migration-only backfill default.
    # PostgreSQL should not retain it for future inserts; existing rows have
    # already received the value when the column was added.
    if op.get_bind().dialect.name == "postgresql":
        op.alter_column("reconciliation_payments", "disposition", server_default=None)
    op.add_column("reconciliation_payments", sa.Column("reason", sa.String(500), nullable=True))
    with op.batch_alter_table("reconciliation_payments") as batch_op:
        batch_op.create_check_constraint(
            "ck_reconciliation_payment_disposition",
            "disposition IN ('included', 'candidate', 'excluded')",
        )
    op.create_table(
        "reconciliation_investigation_entries",
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "case_id", sa.Integer(), sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("submission_id", sa.String(100), nullable=False),
        sa.Column(
            "run_id",
            sa.Uuid(),
            sa.ForeignKey("case_reconciliation_runs.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("run_version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("note", sa.String(2000), nullable=False),
        sa.Column("finance_contact", sa.String(200), nullable=True),
        sa.Column("evidence_reference", sa.String(500), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column(
            "actor_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version >= 1", name="ck_reconciliation_investigation_version"),
        sa.CheckConstraint(
            "status IN ('investigating', 'awaiting_finance', 'awaiting_payment')",
            name="ck_reconciliation_investigation_status",
        ),
        sa.CheckConstraint(
            "length(request_sha256) = 64", name="ck_reconciliation_investigation_hash"
        ),
        sa.UniqueConstraint("case_id", "version", name="uq_reconciliation_investigation_version"),
        sa.UniqueConstraint(
            "operations_team_id", "submission_id", name="uq_reconciliation_investigation_submission"
        ),
    )
    op.create_index(
        "ix_reconciliation_investigation_entries_operations_team_id",
        "reconciliation_investigation_entries",
        ["operations_team_id"],
    )
    op.create_index(
        "ix_reconciliation_investigation_entries_case_id",
        "reconciliation_investigation_entries",
        ["case_id"],
    )
    op.create_index(
        "ix_reconciliation_investigation_entries_run_id",
        "reconciliation_investigation_entries",
        ["run_id"],
    )
    _append_only("reconciliation_investigation_entries")
    _append_only("actual_payment_imports")
    _append_only("actual_payments")
    _append_only("actual_payment_import_rows")
    _append_only("case_reconciliation_runs")
    _append_only("reconciliation_payments")

    if bind.dialect.name == "postgresql":
        op.drop_constraint("ck_audit_entity_kind", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_entity_kind",
            "audit_events",
            "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', 'reconciliation')",
        )
        op.drop_constraint("ck_audit_team_scope", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_team_scope",
            "audit_events",
            "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
            "(entity_kind = 'payment_import' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'reconciliation' AND operations_team_id IS NOT NULL) OR "
            "entity_kind = 'ea_rule'",
        )
    elif bind.dialect.name == "sqlite":
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
        with op.batch_alter_table("audit_events", recreate="always") as batch:
            batch.drop_constraint("ck_audit_entity_kind", type_="check")
            batch.drop_constraint("ck_audit_team_scope", type_="check")
            batch.create_check_constraint(
                "ck_audit_entity_kind",
                "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', 'reconciliation')",
            )
            batch.create_check_constraint(
                "ck_audit_team_scope",
                "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
                "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
                "(entity_kind = 'payment_import' AND operations_team_id IS NOT NULL) OR "
                "(entity_kind = 'reconciliation' AND operations_team_id IS NOT NULL) OR "
                "entity_kind = 'ea_rule'",
            )
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{operation.lower()} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )


def downgrade() -> None:
    bind = op.get_bind()
    tables = (
        "reconciliation_investigation_entries",
        "reconciliation_payments",
        "case_reconciliation_runs",
        "actual_payment_import_rows",
        "actual_payments",
        "actual_payment_imports",
    )
    for table in tables:
        op.drop_table(table)
    if bind.dialect.name == "postgresql":
        for table in tables:
            op.execute(f"DROP FUNCTION reject_{table}_mutation()")
    if bind.dialect.name == "postgresql":
        op.drop_constraint("ck_audit_entity_kind", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_entity_kind", "audit_events", "entity_kind IN ('case', 'account', 'ea_rule')"
        )
        op.drop_constraint("ck_audit_team_scope", "audit_events", type_="check")
        op.create_check_constraint(
            "ck_audit_team_scope",
            "audit_events",
            "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL) OR entity_kind = 'ea_rule'",
        )
    elif bind.dialect.name == "sqlite":
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
        with op.batch_alter_table("audit_events", recreate="always") as batch:
            batch.drop_constraint("ck_audit_entity_kind", type_="check")
            batch.drop_constraint("ck_audit_team_scope", type_="check")
            batch.create_check_constraint(
                "ck_audit_entity_kind", "entity_kind IN ('case', 'account', 'ea_rule')"
            )
            batch.create_check_constraint(
                "ck_audit_team_scope",
                "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
                "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
                "entity_kind = 'ea_rule'",
            )
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{operation.lower()} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
