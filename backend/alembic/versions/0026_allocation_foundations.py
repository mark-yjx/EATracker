"""Add append-only allocation drafts, proposals, effective ledger and operation receipts."""

import sqlalchemy as sa

from alembic import op

revision = "0026_allocation_foundations"
down_revision = "0025_review_policy"
branch_labels = None
depends_on = None

TABLES = (
    "allocation_draft_revisions",
    "allocation_proposals",
    "allocation_proposal_lines",
    "allocation_proposal_events",
    "allocation_ledger_entries",
    "allocation_operations",
    "allocation_protections",
)


def _id():
    return sa.Column("id", sa.Uuid(), primary_key=True)


def _fk(name, target, *, integer=False):
    return sa.Column(
        name,
        sa.Integer() if integer else sa.Uuid(),
        sa.ForeignKey(target, ondelete="RESTRICT"),
        nullable=False,
    )


def _time():
    return sa.Column("created_at", sa.DateTime(timezone=True), nullable=False)


def upgrade() -> None:
    op.create_table(
        "allocation_draft_revisions",
        _id(),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        _fk("operations_team_id", "operations_teams.id"),
        _fk("owner_user_id", "users.id"),
        _fk("payment_id", "actual_payments.id"),
        sa.Column("content", sa.JSON(), nullable=False),
        sa.Column("material_editor_ids", sa.JSON(), nullable=False),
        _fk("saved_by_user_id", "users.id"),
        _time(),
        sa.UniqueConstraint("draft_id", "version", name="uq_allocation_draft_version"),
        sa.CheckConstraint("version >= 1", name="ck_allocation_draft_version"),
    )
    op.create_table(
        "allocation_proposals",
        _id(),
        _fk("operations_team_id", "operations_teams.id"),
        _fk("payment_id", "actual_payments.id"),
        _fk("draft_revision_id", "allocation_draft_revisions.id"),
        sa.Column("base_version", sa.Integer(), nullable=False),
        sa.Column("source_token", sa.String(64), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("changed_case_ids", sa.JSON(), nullable=False),
        sa.Column("material_editor_ids", sa.JSON(), nullable=False),
        _fk("submitted_by_user_id", "users.id"),
        sa.Column("requires_review", sa.Boolean(), nullable=False),
        sa.Column("reason", sa.String(2000), nullable=False),
        _time(),
        sa.CheckConstraint("base_version >= 0", name="ck_allocation_proposal_base"),
        sa.CheckConstraint("length(source_token) = 64", name="ck_allocation_proposal_source"),
        sa.CheckConstraint("currency = 'AUD'", name="ck_allocation_proposal_currency"),
    )
    op.create_table(
        "allocation_proposal_lines",
        _id(),
        _fk("proposal_id", "allocation_proposals.id"),
        _fk("case_id", "cases.id", integer=True),
        sa.Column("amount_minor", sa.BigInteger(), nullable=False),
        sa.Column("attribution", sa.String(2000), nullable=False),
        sa.UniqueConstraint("proposal_id", "case_id", name="uq_allocation_proposal_case"),
        sa.CheckConstraint(
            "amount_minor > 0 AND amount_minor <= 999999999999999999",
            name="ck_allocation_line_positive",
        ),
    )
    op.create_table(
        "allocation_proposal_events",
        _id(),
        _fk("proposal_id", "allocation_proposals.id"),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(32), nullable=False),
        _fk("actor_user_id", "users.id"),
        sa.Column("reason", sa.String(2000), nullable=False),
        _time(),
        sa.UniqueConstraint("proposal_id", "version", name="uq_allocation_proposal_event_version"),
        sa.CheckConstraint("version >= 1", name="ck_allocation_event_version"),
        sa.CheckConstraint(
            "status IN ('ready', 'pending_review', 'applied', 'returned', "
            "'rejected_issue_remains', 'rejected_original_preserved', 'withdrawn', 'needs_update')",
            name="ck_allocation_event_status",
        ),
    )
    op.create_table(
        "allocation_ledger_entries",
        _id(),
        _fk("operations_team_id", "operations_teams.id"),
        _fk("payment_id", "actual_payments.id"),
        sa.Column("version", sa.Integer(), nullable=False),
        _fk("proposal_id", "allocation_proposals.id"),
        sa.Column("source_token", sa.String(64), nullable=False),
        _fk("applied_by_user_id", "users.id"),
        _time(),
        sa.UniqueConstraint("payment_id", "version", name="uq_allocation_ledger_version"),
        sa.UniqueConstraint("proposal_id", name="uq_allocation_ledger_proposal"),
        sa.CheckConstraint("version >= 1", name="ck_allocation_ledger_version"),
        sa.CheckConstraint("length(source_token) = 64", name="ck_allocation_ledger_source"),
    )
    op.create_table(
        "allocation_operations",
        _id(),
        _fk("operations_team_id", "operations_teams.id"),
        sa.Column("operation_id", sa.String(100), nullable=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        _fk("actor_user_id", "users.id"),
        sa.Column("result", sa.JSON(), nullable=False),
        _time(),
        sa.UniqueConstraint("operations_team_id", "operation_id", name="uq_allocation_operation"),
        sa.CheckConstraint("length(request_sha256) = 64", name="ck_allocation_operation_hash"),
    )
    op.create_table(
        "allocation_protections",
        _id(),
        _fk("ledger_entry_id", "allocation_ledger_entries.id"),
        _fk("case_id", "cases.id", integer=True),
        sa.Column("conclusion_reference", sa.String(200), nullable=False),
        _fk("created_by_user_id", "users.id"),
        _time(),
        sa.UniqueConstraint("ledger_entry_id", "case_id", name="uq_allocation_protection"),
    )
    for table, columns in (
        ("allocation_draft_revisions", ["draft_id"]),
        ("allocation_proposals", ["operations_team_id", "payment_id"]),
        ("allocation_proposal_lines", ["proposal_id", "case_id"]),
        ("allocation_proposal_events", ["proposal_id"]),
        ("allocation_ledger_entries", ["payment_id"]),
    ):
        for column in columns:
            op.create_index(f"ix_{table}_{column}", table, [column])
    _audit_constraints(include_allocation=True)
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_allocation_history_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'allocation history is append-only' "
            "USING ERRCODE = '42501'; END; $$"
        )
    for table in TABLES:
        if op.get_bind().dialect.name == "postgresql":
            op.execute(f"REVOKE ALL ON {table} FROM PUBLIC")
            op.execute(
                f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
                "FOR EACH ROW EXECUTE FUNCTION reject_allocation_history_mutation()"
            )
            op.execute(
                f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
                "FOR EACH STATEMENT EXECUTE FUNCTION reject_allocation_history_mutation()"
            )
        else:
            for action in ("UPDATE", "DELETE"):
                op.execute(
                    f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                    "BEGIN SELECT RAISE(ABORT, 'allocation history is append-only'); END"
                )


def _audit_constraints(*, include_allocation: bool) -> None:
    connection = op.get_bind()
    sqlite = connection.dialect.name == "sqlite"
    kinds = (
        "'case', 'account', 'ea_rule', 'payment_import', 'reconciliation', "
        "'payroll', 'email_intake', 'review_policy'"
    )
    team_kinds = "'case', 'payment_import', 'reconciliation', 'payroll', 'email_intake'"
    if include_allocation:
        kinds += ", 'allocation'"
        team_kinds += ", 'allocation'"
    if sqlite:
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint("ck_audit_entity_kind", f"entity_kind IN ({kinds})")
        batch.create_check_constraint(
            "ck_audit_team_scope",
            f"(entity_kind IN ({team_kinds}) AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
            "entity_kind IN ('ea_rule', 'review_policy')",
        )
    if sqlite:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{action.lower()} BEFORE {action} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END"
            )
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Allocation migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")


def downgrade() -> None:
    for table in TABLES:
        if op.get_bind().scalar(sa.select(sa.func.count()).select_from(sa.table(table))):
            raise RuntimeError("Allocation history must be preserved; use a forward migration.")
    if (
        op.get_bind()
        .execute(sa.text("SELECT count(*) FROM audit_events WHERE entity_kind = 'allocation'"))
        .scalar_one()
    ):
        raise RuntimeError("Allocation audit history must be preserved; use a forward migration.")
    for table in reversed(TABLES):
        op.drop_table(table)
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION reject_allocation_history_mutation()")
    _audit_constraints(include_allocation=False)
