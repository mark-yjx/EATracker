"""Add supervisor-managed immutable EA rule lifecycle (EA-7)."""

import sqlalchemy as sa

from alembic import op

revision = "0011_ea_rule_lifecycle"
down_revision = "0010_ea_audit_chain"
branch_labels = None
depends_on = None


def _append_only(table: str) -> None:
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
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
        op.execute(f"REVOKE ALL ON {table} FROM PUBLIC")
    elif dialect == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER {table}_no_{operation.lower()} BEFORE {operation} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END"
            )
    else:
        raise RuntimeError("EA rule lifecycle supports PostgreSQL and SQLite only.")


def upgrade() -> None:
    dialect = op.get_bind().dialect.name
    rule_columns = (
        sa.Column("source_reference", sa.String(500), nullable=True),
        sa.Column("formula_version", sa.String(50), nullable=False, server_default="above-ea-v1"),
        sa.Column(
            "rounding_version", sa.String(50), nullable=False, server_default="half-up-cents-v1"
        ),
        sa.Column(
            "supersedes_rule_id",
            sa.Integer(),
            sa.ForeignKey(
                "calculation_rule_versions.id",
                ondelete="RESTRICT",
                name="fk_calculation_rule_versions_supersedes",
            ),
            nullable=True,
        ),
    )
    if dialect == "sqlite":
        # Preserve the existing append-only guards around SQLite's table rebuild.
        op.execute("DROP TRIGGER calculation_rule_versions_no_update")
        op.execute("DROP TRIGGER calculation_rule_versions_no_delete")
        with op.batch_alter_table("calculation_rule_versions", recreate="always") as batch:
            for column in rule_columns:
                batch.add_column(column)
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER calculation_rule_versions_no_{operation.lower()} "
                f"BEFORE {operation} ON calculation_rule_versions BEGIN "
                "SELECT RAISE(ABORT, 'calculation_rule_versions is append-only'); END"
            )
    else:
        for column in rule_columns:
            op.add_column("calculation_rule_versions", column)
    op.create_table(
        "ea_rule_lifecycle_events",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "rule_id",
            sa.Integer(),
            sa.ForeignKey("calculation_rule_versions.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("lifecycle_version", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column(
            "actor_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "audit_event_id",
            sa.Uuid(),
            sa.ForeignKey("audit_events.id", ondelete="RESTRICT"),
            nullable=False,
            unique=True,
        ),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reason", sa.String(2000), nullable=False),
        sa.Column("validation_evidence", sa.JSON(), nullable=True),
        sa.UniqueConstraint("rule_id", "lifecycle_version", name="uq_ea_rule_lifecycle_version"),
        sa.CheckConstraint("lifecycle_version >= 1", name="ck_ea_rule_lifecycle_version"),
        sa.CheckConstraint(
            "action IN ('created', 'validated', 'published', 'retired')",
            name="ck_ea_rule_lifecycle_action",
        ),
    )
    op.create_index("ix_ea_rule_lifecycle_events_rule_id", "ea_rule_lifecycle_events", ["rule_id"])
    _append_only("ea_rule_lifecycle_events")


def downgrade() -> None:
    dialect = op.get_bind().dialect.name
    op.drop_table("ea_rule_lifecycle_events")
    if dialect == "postgresql":
        op.drop_column("calculation_rule_versions", "supersedes_rule_id")
        op.drop_column("calculation_rule_versions", "rounding_version")
        op.drop_column("calculation_rule_versions", "formula_version")
        op.drop_column("calculation_rule_versions", "source_reference")
        op.execute("DROP FUNCTION reject_ea_rule_lifecycle_events_mutation()")
    else:
        # Dropping this extension while immutable calculation history references
        # the table is supported only where SQLite can drop the standalone field.
        op.execute("ALTER TABLE calculation_rule_versions DROP COLUMN supersedes_rule_id")
        op.execute("ALTER TABLE calculation_rule_versions DROP COLUMN rounding_version")
        op.execute("ALTER TABLE calculation_rule_versions DROP COLUMN formula_version")
        op.execute("ALTER TABLE calculation_rule_versions DROP COLUMN source_reference")
