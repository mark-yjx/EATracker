"""Add reactions to case comments (EA-12 follow-up).

A reaction is one colleague's light response to one comment, such as +1 or eyes.
Each person can give each reaction to a comment once. Reactions are not part of
the comment's retained versions and do not change the case.
"""

import sqlalchemy as sa

from alembic import op

revision = "0009_comment_reactions"
down_revision = "0008_exact_sqlite_money"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_comment_reactions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("comment_id", sa.Integer(), sa.ForeignKey("case_comments.id"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("reaction", sa.String(16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "comment_id", "user_id", "reaction", name="uq_case_comment_reactions_once"
        ),
        sa.CheckConstraint(
            "reaction IN ('+1', '-1', 'laugh', 'hooray', 'confused', 'heart', 'rocket', 'eyes')",
            name="ck_case_comment_reactions_reaction",
        ),
    )
    op.create_index(
        "ix_case_comment_reactions_comment_id", "case_comment_reactions", ["comment_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_case_comment_reactions_comment_id", table_name="case_comment_reactions")
    op.drop_table("case_comment_reactions")
