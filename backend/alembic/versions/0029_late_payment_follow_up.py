"""Delayed-payment follow-up (Phase 3 package 03, R31).

Adds a nullable evidenced expected payment date (with its source) to Cases and an
append-only threshold table. No row is inserted: the policy starts "not
configured" and no existing Case gets a guessed date.
"""

import sqlalchemy as sa

from alembic import op

revision = "0029_late_payment_follow_up"
down_revision = "0028_payment_intake"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("cases", sa.Column("expected_payment_date", sa.Date()))
    op.add_column("cases", sa.Column("expected_payment_date_source", sa.String(300)))
    op.create_table(
        "late_payment_policies",
        sa.Column("version", sa.Integer(), primary_key=True, autoincrement=False),
        sa.Column("follow_up_after_days", sa.Integer(), nullable=False),
        sa.Column("day_basis", sa.String(40), nullable=False),
        sa.Column("decision_reference", sa.String(300)),
        sa.Column("reason", sa.String(1000), nullable=False),
        sa.Column("changed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version >= 1", name="ck_late_payment_policy_version"),
        sa.CheckConstraint(
            "follow_up_after_days >= 0 AND follow_up_after_days <= 365",
            name="ck_late_payment_policy_days",
        ),
        sa.CheckConstraint("length(trim(reason)) > 0", name="ck_late_payment_policy_reason"),
    )


def downgrade() -> None:
    bind = op.get_bind()
    used = bind.scalar(
        sa.text(
            "SELECT (SELECT count(*) FROM late_payment_policies) + "
            "(SELECT count(*) FROM cases WHERE expected_payment_date IS NOT NULL)"
        )
    )
    if used:
        raise RuntimeError("Cannot downgrade while delayed-payment data is recorded.")
    op.drop_table("late_payment_policies")
    with op.batch_alter_table("cases") as batch:
        batch.drop_column("expected_payment_date_source")
        batch.drop_column("expected_payment_date")
