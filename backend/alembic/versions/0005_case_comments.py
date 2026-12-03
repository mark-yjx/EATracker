"""Create case comments and their retained versions (EA-12).

Runs after the cases migrations, because a comment belongs to a case, and
after 0004_optional_business_reference so the project keeps one linear
migration history. The version table is append-only: the database rejects
UPDATE and DELETE on it, in the same way as `audit_events`.
"""

import sqlalchemy as sa

from alembic import op

revision = "0005_case_comments"
down_revision = "0004_optional_business_reference"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_comments",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id"), nullable=False),
        sa.Column("author_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("withdrawn_at", sa.DateTime(timezone=True)),
        sa.Column(
            "replaces_comment_id", sa.Integer(), sa.ForeignKey("case_comments.id"), unique=True
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.CheckConstraint("version >= 1", name="ck_case_comments_version"),
    )
    op.create_index("ix_case_comments_case_id", "case_comments", ["case_id"])
    op.create_table(
        "case_comment_versions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("comment_id", sa.Integer(), sa.ForeignKey("case_comments.id"), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("body", sa.Text()),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "comment_id", "version", name="uq_case_comment_versions_comment_version"
        ),
        sa.CheckConstraint(
            "kind IN ('created', 'edited', 'withdrawn')", name="ck_case_comment_versions_kind"
        ),
        sa.CheckConstraint(
            "(kind = 'withdrawn') = (body IS NULL)", name="ck_case_comment_versions_body"
        ),
    )
    op.create_index("ix_case_comment_versions_comment_id", "case_comment_versions", ["comment_id"])
    dialect = op.get_bind().dialect.name
    if dialect == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_comment_version_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'comment versions are append-only' USING ERRCODE = '42501'; "
            "END; $$"
        )
        op.execute(
            "CREATE TRIGGER case_comment_versions_no_mutation "
            "BEFORE UPDATE OR DELETE ON case_comment_versions "
            "FOR EACH ROW EXECUTE FUNCTION reject_comment_version_mutation()"
        )
        op.execute(
            "CREATE TRIGGER case_comment_versions_no_truncate "
            "BEFORE TRUNCATE ON case_comment_versions "
            "FOR EACH STATEMENT EXECUTE FUNCTION reject_comment_version_mutation()"
        )
    elif dialect == "sqlite":
        for operation in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER case_comment_versions_no_{operation.lower()} "
                f"BEFORE {operation} ON case_comment_versions "
                "BEGIN SELECT RAISE(ABORT, 'comment versions are append-only'); END"
            )
    else:
        raise RuntimeError("Append-only comment versions support PostgreSQL and SQLite only.")


def downgrade() -> None:
    # Dropping the tables discards retained comment versions. Do not run this on a
    # deployed Demo that holds comments without an explicit data-retention decision.
    op.drop_table("case_comment_versions")
    op.drop_table("case_comments")
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP FUNCTION reject_comment_version_mutation()")
