"""Store private immutable Case files and bind them to resolution snapshots."""

import sqlalchemy as sa

from alembic import op

revision = "0020_case_evidence"
down_revision = "0019_minute_deadlines"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_evidence",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "case_id", sa.Integer(), sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column(
            "operations_team_id",
            sa.Uuid(),
            sa.ForeignKey("operations_teams.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("filename", sa.String(200), nullable=False),
        sa.Column("media_type", sa.String(80), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column(
            "uploaded_by_user_id",
            sa.Uuid(),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.UniqueConstraint("case_id", "sha256", name="uq_case_evidence_content"),
        sa.CheckConstraint("version = 1", name="ck_case_evidence_version"),
        sa.CheckConstraint(
            "size_bytes > 0 AND size_bytes <= 10485760", name="ck_case_evidence_size"
        ),
        sa.CheckConstraint("length(sha256) = 64", name="ck_case_evidence_hash"),
        sa.CheckConstraint(
            "media_type IN ('application/pdf', 'image/png', 'image/jpeg')",
            name="ck_case_evidence_type",
        ),
    )
    op.create_index("ix_case_evidence_case_id", "case_evidence", ["case_id"])
    op.create_index("ix_case_evidence_operations_team_id", "case_evidence", ["operations_team_id"])
    for table in ("case_blocker_resolutions", "reconciliation_investigation_entries"):
        op.add_column(
            table,
            sa.Column("evidence_ids", sa.JSON(), nullable=False, server_default=sa.text("'[]'")),
        )
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_case_evidence_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'case_evidence is append-only' USING ERRCODE = '42501'; END; $$"
        )
        op.execute(
            "CREATE TRIGGER case_evidence_no_mutation BEFORE UPDATE OR DELETE ON case_evidence "
            "FOR EACH ROW EXECUTE FUNCTION reject_case_evidence_mutation()"
        )
        op.execute(
            "CREATE TRIGGER case_evidence_no_truncate BEFORE TRUNCATE ON case_evidence "
            "FOR EACH STATEMENT EXECUTE FUNCTION reject_case_evidence_mutation()"
        )
    else:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER case_evidence_no_{action.lower()} "
                f"BEFORE {action} ON case_evidence "
                "BEGIN SELECT RAISE(ABORT, 'case_evidence is append-only'); END"
            )


def downgrade() -> None:
    raise RuntimeError(
        "Case evidence and resolution attachments must be preserved; use a forward migration."
    )
