"""Explicit evidenced lifecycle and immutable financial decisions."""

import sqlalchemy as sa

from alembic import op

revision = "0030_case_financial_events"
down_revision = "0029_late_payment_follow_up"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("allocation_draft_revisions", sa.Column("based_on_proposal_id", sa.Uuid()))
    op.add_column("cases", sa.Column("actual_paid_on", sa.Date()))
    op.add_column("cases", sa.Column("financial_recheck_reason", sa.String(1000)))
    op.create_table(
        "case_financial_events",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "case_id", sa.Integer(), sa.ForeignKey("cases.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("operation_id", sa.String(100), nullable=False),
        sa.Column("request_sha256", sa.String(64), nullable=False),
        sa.Column("kind", sa.String(40), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("case_version", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(1000), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.UniqueConstraint(
            "operations_team_id", "operation_id", name="uq_case_financial_operation"
        ),
    )
    op.create_index("ix_case_financial_events_case_id", "case_financial_events", ["case_id"])


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM case_financial_events")
    ) or op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM allocation_draft_revisions WHERE based_on_proposal_id IS NOT NULL"
        )
    ):
        raise RuntimeError("Cannot discard recorded financial lifecycle decisions.")
    op.drop_table("case_financial_events")
    with op.batch_alter_table("allocation_draft_revisions") as batch:
        batch.drop_column("based_on_proposal_id")
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("financial_recheck_reason")
        batch.drop_column("actual_paid_on")
