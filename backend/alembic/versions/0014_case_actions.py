"""Create case actions: one current next action per case, with history (EA-48).

A partial unique index allows at most one active action per case on both
PostgreSQL and SQLite. Existing cases start with no action.
"""

import sqlalchemy as sa

from alembic import op

revision = "0014_case_actions"
down_revision = "0013_case_supervisor_capability"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_actions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id"), nullable=False),
        sa.Column("description", sa.String(500), nullable=False),
        sa.Column("deadline", sa.Date()),
        sa.Column("deadline_source", sa.String(500)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("completion_note", sa.String(1000)),
        sa.Column("responsible_user_id_at_completion", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.CheckConstraint("status IN ('active', 'completed')", name="ck_case_actions_status"),
        sa.CheckConstraint(
            "(deadline IS NULL) = (deadline_source IS NULL)", name="ck_case_actions_sourced"
        ),
        sa.CheckConstraint(
            "(status = 'active' AND completed_at IS NULL AND completed_by_user_id IS NULL "
            "AND responsible_user_id_at_completion IS NULL) OR "
            "(status = 'completed' AND completed_at IS NOT NULL "
            "AND completed_by_user_id IS NOT NULL "
            "AND responsible_user_id_at_completion IS NOT NULL)",
            name="ck_case_actions_completion",
        ),
    )
    op.create_index("ix_case_actions_case_id", "case_actions", ["case_id"])
    op.create_index(
        "uq_case_actions_one_active",
        "case_actions",
        ["case_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
        sqlite_where=sa.text("status = 'active'"),
    )


def downgrade() -> None:
    op.drop_index("uq_case_actions_one_active", table_name="case_actions")
    op.drop_index("ix_case_actions_case_id", table_name="case_actions")
    op.drop_table("case_actions")
