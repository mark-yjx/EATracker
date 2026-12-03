"""Frozen Admin previews, PS-code policy and effective-time publication."""

import sqlalchemy as sa

from alembic import op

revision = "0033_policy_publication"
down_revision = "0032_policy_history_protection"
branch_labels = None
depends_on = None

TABLES = ("ps_code_policy_revisions", "policy_previews", "policy_publications")


def upgrade() -> None:
    for table in ("review_policy_revisions", "late_payment_policies"):
        # Preserve old rows and their audit bytes. NULL retains original created_at semantics.
        op.add_column(table, sa.Column("effective_at", sa.DateTime(timezone=True), nullable=True))
    op.create_table(
        "ps_code_policy_revisions",
        sa.Column("version", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("required_from_stage", sa.String(40)),
        sa.Column("decision_reference", sa.String(500), nullable=False),
        sa.Column("reason", sa.String(1000), nullable=False),
        sa.Column(
            "changed_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("version >= 1", name="ck_ps_policy_version"),
        sa.CheckConstraint(
            "required_from_stage IS NULL OR required_from_stage IN ('Requested', 'Approved', "
            "'Submitted to HR', 'Payroll Processing', 'Paid', 'Reconciled')",
            name="ck_ps_policy_stage",
        ),
        sa.CheckConstraint("length(trim(reason)) > 0", name="ck_ps_policy_reason"),
        sa.CheckConstraint("length(trim(decision_reference)) > 0", name="ck_ps_policy_reference"),
    )
    op.create_table(
        "policy_previews",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("draft_id", sa.Uuid(), nullable=False, index=True),
        sa.Column("draft_version", sa.Integer(), nullable=False),
        sa.Column("policy_kind", sa.String(20), nullable=False),
        sa.Column("expected_version", sa.Integer(), nullable=False),
        sa.Column(
            "actor_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("before_values", sa.JSON(), nullable=False),
        sa.Column("proposed_values", sa.JSON(), nullable=False),
        sa.Column("impact", sa.JSON(), nullable=False),
        sa.Column("state_sha256", sa.String(64), nullable=False),
        sa.Column("preview_sha256", sa.String(64), nullable=False),
        sa.Column("reason", sa.String(1000), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True)),
        sa.UniqueConstraint("draft_id", "draft_version", name="uq_policy_draft_revision"),
        sa.CheckConstraint(
            "draft_version > 0 AND expected_version >= 0", name="ck_preview_versions"
        ),
        sa.CheckConstraint(
            "policy_kind IN ('review', 'late_payment', 'ps_code')", name="ck_preview_kind"
        ),
        sa.CheckConstraint("length(preview_sha256) = 64", name="ck_preview_hash"),
    )
    op.create_table(
        "policy_publications",
        sa.Column("submission_id", sa.String(100), primary_key=True),
        sa.Column(
            "preview_id",
            sa.Uuid(),
            sa.ForeignKey("policy_previews.id"),
            nullable=False,
            unique=True,
        ),
        sa.Column(
            "actor_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("policy_kind", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("effective_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("policy_kind", "version", name="uq_policy_publication_version"),
    )
    connection = op.get_bind()
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint(
            "ck_audit_entity_kind",
            "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', 'reconciliation', "
            "'payroll', 'email_intake', 'review_policy', 'allocation', 'late_policy', 'ps_policy')",
        )
        batch.create_check_constraint(
            "ck_audit_team_scope",
            "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll', "
            "'email_intake', 'allocation') AND operations_team_id IS NOT NULL) OR "
            "(entity_kind IN ('account', 'late_policy', 'ps_policy') "
            "AND operations_team_id IS NULL) OR entity_kind IN ('ea_rule', 'review_policy')",
        )
    if sqlite:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{action.lower()} BEFORE {action} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Policy publication migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")
    else:
        op.execute(
            "CREATE FUNCTION reject_policy_publication_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'policy history is append-only' "
            "USING ERRCODE = '42501'; END; $$"
        )
    for table in TABLES:
        if sqlite:
            for action in ("UPDATE", "DELETE"):
                op.execute(
                    f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                    "BEGIN SELECT RAISE(ABORT, 'policy history is append-only'); END"
                )
        else:
            op.execute(f"REVOKE ALL ON {table} FROM PUBLIC")
            op.execute(
                f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
                "FOR EACH ROW EXECUTE FUNCTION reject_policy_publication_mutation()"
            )
            op.execute(
                f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
                "FOR EACH STATEMENT EXECUTE FUNCTION reject_policy_publication_mutation()"
            )


def downgrade() -> None:
    connection = op.get_bind()
    for table in TABLES:
        if connection.scalar(sa.select(sa.func.count()).select_from(sa.table(table))):
            raise RuntimeError("Retain policy history; use a forward migration.")
    for table in ("review_policy_revisions", "late_payment_policies"):
        history = sa.table(table, sa.column("effective_at"))
        if connection.scalar(
            sa.select(sa.func.count())
            .select_from(history)
            .where(history.c.effective_at.is_not(None))
        ):
            raise RuntimeError("Retain effective policy history; use a forward migration.")
    if connection.scalar(
        sa.text("SELECT count(*) FROM audit_events WHERE entity_kind = 'ps_policy'")
    ):
        raise RuntimeError("Retain PS policy audit history; use a forward migration.")
    sqlite = connection.dialect.name == "sqlite"
    if sqlite:
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint(
            "ck_audit_entity_kind",
            "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', 'reconciliation', "
            "'payroll', 'email_intake', 'review_policy', 'allocation', 'late_policy')",
        )
        batch.create_check_constraint(
            "ck_audit_team_scope",
            "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll', "
            "'email_intake', 'allocation') AND operations_team_id IS NOT NULL) OR "
            "(entity_kind IN ('account', 'late_policy') AND operations_team_id IS NULL) OR "
            "entity_kind IN ('ea_rule', 'review_policy')",
        )
    if sqlite:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{action.lower()} BEFORE {action} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Policy downgrade would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")
    for table in reversed(TABLES):
        op.drop_table(table)
    if not sqlite:
        op.execute("DROP FUNCTION reject_policy_publication_mutation()")
    for table in ("review_policy_revisions", "late_payment_policies"):
        op.drop_column(table, "effective_at")
