"""Add append-only business history for EA-28."""

import sqlalchemy as sa

from alembic import op

revision = "0002_audit_events"
down_revision = "0001_authentication"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "audit_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("entity_kind", sa.String(16), nullable=False),
        sa.Column("entity_id", sa.String(128), nullable=False),
        sa.Column("event_type", sa.String(64), nullable=False),
        sa.Column(
            "actor_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
        ),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("before_values", sa.JSON(), nullable=False),
        sa.Column("after_values", sa.JSON(), nullable=False),
        sa.Column("reason", sa.String(2000)),
        sa.CheckConstraint("entity_kind IN ('case', 'account')", name="ck_audit_entity_kind"),
        sa.CheckConstraint(
            "(entity_kind = 'case' AND operations_team_id IS NOT NULL) OR "
            "(entity_kind = 'account' AND operations_team_id IS NULL)",
            name="ck_audit_team_scope",
        ),
    )
    op.create_index(
        "ix_audit_entity_time", "audit_events", ["entity_kind", "entity_id", "occurred_at", "id"]
    )
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        op.execute("REVOKE ALL ON audit_events FROM PUBLIC")
        op.execute(
            "CREATE FUNCTION reject_audit_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'audit history is append-only' USING ERRCODE = '42501'; "
            "END; $$"
        )
        op.execute(
            "CREATE TRIGGER audit_no_mutation BEFORE UPDATE OR DELETE ON audit_events "
            "FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation()"
        )
        op.execute(
            "CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_events "
            "FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_mutation()"
        )
    elif dialect == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{operation.lower()} BEFORE {operation} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
    else:
        raise RuntimeError("Append-only history supports PostgreSQL and SQLite only.")


def downgrade() -> None:
    # Only the migration identity can drop history. Never run on a deployed Demo
    # with retained events without an explicit data-retention/recovery decision.
    op.drop_table("audit_events")
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION reject_audit_mutation()")
