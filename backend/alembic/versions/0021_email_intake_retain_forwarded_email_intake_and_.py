"""Retain forwarded email intake and import provenance

Revision ID: 0021_email_intake
Revises: 0020_case_evidence
"""

import sqlalchemy as sa

from alembic import op

revision = "0021_email_intake"
down_revision = "0020_case_evidence"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "email_intake_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("operations_team_id", sa.Uuid(), nullable=False),
        sa.Column("received_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("recipient", sa.String(length=254), nullable=False),
        sa.Column("message_id", sa.String(length=500), nullable=False),
        sa.Column("sender", sa.String(length=500), nullable=False),
        sa.Column("subject", sa.String(length=500), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("raw_content", sa.LargeBinary(), nullable=False),
        sa.Column("issues", sa.JSON(), nullable=False),
        sa.CheckConstraint("length(sha256) = 64", name="ck_email_intake_hash"),
        sa.CheckConstraint(
            "size_bytes > 0 AND size_bytes <= 15728640", name="ck_email_intake_size"
        ),
        sa.ForeignKeyConstraint(
            ["operations_team_id"], ["operations_teams.id"], ondelete="RESTRICT"
        ),
        sa.ForeignKeyConstraint(["received_by_user_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("operations_team_id", "sha256", name="uq_email_intake_content"),
    )
    op.create_index(
        op.f("ix_email_intake_messages_operations_team_id"),
        "email_intake_messages",
        ["operations_team_id"],
        unique=False,
    )
    op.create_table(
        "email_intake_deliveries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("operations_team_id", sa.Uuid(), nullable=False),
        sa.Column("delivery_key", sa.String(length=128), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("received_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["message_id"], ["email_intake_messages.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(
            ["operations_team_id"], ["operations_teams.id"], ondelete="RESTRICT"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("operations_team_id", "delivery_key", name="uq_email_intake_delivery"),
    )
    op.create_index(
        op.f("ix_email_intake_deliveries_message_id"),
        "email_intake_deliveries",
        ["message_id"],
        unique=False,
    )
    op.create_table(
        "email_intake_parts",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("filename", sa.String(length=200), nullable=False),
        sa.Column("media_type", sa.String(length=127), nullable=False),
        sa.Column("sha256", sa.String(length=64), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("review_kind", sa.String(length=32), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("issues", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "review_kind IN ('csv', 'xlsx', 'text', 'pdf_text', 'manual_review')",
            name="ck_email_intake_part_kind",
        ),
        sa.CheckConstraint("length(sha256) = 64", name="ck_email_intake_part_hash"),
        sa.ForeignKeyConstraint(["message_id"], ["email_intake_messages.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("message_id", "position", name="uq_email_intake_part_position"),
    )
    op.create_index(
        op.f("ix_email_intake_parts_message_id"), "email_intake_parts", ["message_id"], unique=False
    )
    op.create_table(
        "email_intake_previews",
        sa.Column("import_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("part_id", sa.Uuid(), nullable=True),
        sa.Column("source_kind", sa.String(length=32), nullable=False),
        sa.Column("reviewed_content", sa.LargeBinary(), nullable=True),
        sa.Column("review_note", sa.String(length=2000), nullable=True),
        sa.CheckConstraint(
            "(source_kind = 'attachment' AND part_id IS NOT NULL "
            "AND reviewed_content IS NULL AND review_note IS NULL) OR "
            "(source_kind = 'reviewed_csv' AND reviewed_content IS NOT NULL "
            "AND review_note IS NOT NULL)",
            name="ck_email_intake_preview_source",
        ),
        sa.ForeignKeyConstraint(["import_id"], ["case_import_batches.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["message_id"], ["email_intake_messages.id"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["part_id"], ["email_intake_parts.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("import_id"),
    )
    op.create_index(
        op.f("ix_email_intake_previews_message_id"),
        "email_intake_previews",
        ["message_id"],
        unique=False,
    )
    _audit_constraints()
    tables = (
        "email_intake_messages",
        "email_intake_deliveries",
        "email_intake_parts",
        "email_intake_previews",
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_email_intake_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'email intake is append-only' USING ERRCODE = '42501'; END; $$"
        )
        for table in tables:
            op.execute(f"REVOKE ALL ON {table} FROM PUBLIC")
            op.execute(
                f"CREATE TRIGGER {table}_no_mutation BEFORE UPDATE OR DELETE ON {table} "
                "FOR EACH ROW EXECUTE FUNCTION reject_email_intake_mutation()"
            )
            op.execute(
                f"CREATE TRIGGER {table}_no_truncate BEFORE TRUNCATE ON {table} "
                "FOR EACH STATEMENT EXECUTE FUNCTION reject_email_intake_mutation()"
            )
    else:
        for table in tables:
            for action in ("UPDATE", "DELETE"):
                op.execute(
                    f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                    "BEGIN SELECT RAISE(ABORT, 'email intake is append-only'); END"
                )


def _audit_constraints() -> None:
    if op.get_bind().dialect.name == "sqlite":
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
    kind = (
        "entity_kind IN ('case', 'account', 'ea_rule', 'payment_import', "
        "'reconciliation', 'payroll', 'email_intake')"
    )
    scope = (
        "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll', 'email_intake') "
        "AND operations_team_id IS NOT NULL) OR (entity_kind = 'account' "
        "AND operations_team_id IS NULL) OR entity_kind = 'ea_rule'"
    )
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
            raise RuntimeError("Email intake migration would break existing foreign keys.")
        # All references now point at the fully copied replacement table.
        op.execute("PRAGMA defer_foreign_keys=OFF")


def downgrade() -> None:
    raise RuntimeError(
        "Email sources and audit history must be preserved; use a forward migration."
    )
