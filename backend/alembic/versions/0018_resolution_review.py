"""Preserve resolution evidence and require independent reviews for exceptions.

Existing blocker resolutions and Operations acceptance entries remain historical;
no synthetic evidence or supervisor approvals are created by this migration.
"""

import sqlalchemy as sa

from alembic import op

revision = "0018_resolution_review"
down_revision = "0017_difference_review"
branch_labels = None
depends_on = None


def _append_only(table: str) -> None:
    if op.get_bind().dialect.name == "postgresql":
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
    else:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER {table}_no_{action.lower()} BEFORE {action} ON {table} "
                f"BEGIN SELECT RAISE(ABORT, '{table} is append-only'); END"
            )


def upgrade() -> None:
    op.add_column(
        "case_blockers", sa.Column("kind", sa.String(24), nullable=False, server_default="ordinary")
    )
    op.create_table(
        "case_blocker_resolutions",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("blocker_id", sa.Integer(), sa.ForeignKey("case_blockers.id"), nullable=False),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("submission_id", sa.String(100), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("note", sa.Text(), nullable=False),
        sa.Column("note_format", sa.String(16), nullable=False),
        sa.Column("evidence_reference", sa.String(500), nullable=False),
        sa.Column("blocker_description", sa.Text(), nullable=False),
        sa.Column("review_of_id", sa.Uuid(), sa.ForeignKey("case_blocker_resolutions.id")),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("case_version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "operations_team_id", "submission_id", name="uq_blocker_resolution_submission"
        ),
        sa.CheckConstraint(
            "status IN ('resolved', 'pending_review', 'approved', 'changes_requested')",
            name="ck_blocker_resolution_status",
        ),
    )
    op.create_index(
        "ix_case_blocker_resolutions_blocker_id", "case_blocker_resolutions", ["blocker_id"]
    )
    _append_only("case_blocker_resolutions")
    table = "reconciliation_investigation_entries"
    sqlite = op.get_bind().dialect.name == "sqlite"
    if sqlite:
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        for action in ("update", "delete"):
            op.execute(f"DROP TRIGGER {table}_no_{action}")
    with op.batch_alter_table(table) as batch:
        batch.add_column(
            sa.Column("note_format", sa.String(16), nullable=False, server_default="plain")
        )
        batch.add_column(sa.Column("review_of_id", sa.Uuid(), nullable=True))
        batch.create_foreign_key(
            "fk_investigation_review_request", table, ["review_of_id"], ["id"], ondelete="RESTRICT"
        )
        batch.alter_column(
            "note", existing_type=sa.String(2000), type_=sa.Text(), existing_nullable=False
        )
        batch.drop_constraint("ck_reconciliation_investigation_status", type_="check")
        batch.create_check_constraint(
            "ck_reconciliation_investigation_status",
            "status IN ('investigating', 'awaiting_finance', 'awaiting_payment', "
            "'accepted_difference', 'pending_review', 'changes_requested')",
        )
    if sqlite:
        _append_only(table)


def downgrade() -> None:
    raise RuntimeError(
        "Resolution and supervisor review history must be preserved; use a forward migration."
    )
