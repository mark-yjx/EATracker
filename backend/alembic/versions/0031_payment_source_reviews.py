"""Immutable source correction proposals and independent review decisions."""

import sqlalchemy as sa

from alembic import op

revision = "0031_payment_source_reviews"
down_revision = "0030_case_financial_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "payment_source_reviews",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("proposal_id", sa.Uuid(), nullable=False),
        sa.Column("payment_id", sa.Uuid(), sa.ForeignKey("actual_payments.id"), nullable=False),
        sa.Column(
            "row_id", sa.Uuid(), sa.ForeignKey("actual_payment_import_rows.id"), nullable=False
        ),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("source_token", sa.String(64), nullable=False),
        sa.Column("allocation_version", sa.Integer(), nullable=False),
        sa.Column("superseded_hashes", sa.JSON(), nullable=False),
        sa.Column("material_editor_ids", sa.JSON(), nullable=False),
        sa.Column("submitted_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("reason", sa.String(2000), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("payment_id", "version", name="uq_payment_source_review_version"),
        sa.CheckConstraint("version >= 1", name="ck_payment_source_review_version"),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_payment_source_review_status"
        ),
    )
    for name in ("proposal_id", "payment_id"):
        op.create_index(f"ix_payment_source_reviews_{name}", "payment_source_reviews", [name])
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE TRIGGER payment_source_reviews_immutable BEFORE UPDATE OR DELETE "
            "ON payment_source_reviews FOR EACH ROW "
            "EXECUTE FUNCTION reject_allocation_history_mutation()"
        )
        op.execute(
            "CREATE TRIGGER payment_source_reviews_no_truncate BEFORE TRUNCATE "
            "ON payment_source_reviews FOR EACH STATEMENT "
            "EXECUTE FUNCTION reject_allocation_history_mutation()"
        )
    else:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER payment_source_reviews_no_{action.lower()} BEFORE {action} "
                "ON payment_source_reviews BEGIN "
                "SELECT RAISE(ABORT, 'immutable source review'); END"
            )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM payment_source_reviews")):
        raise RuntimeError("Cannot discard recorded source decisions.")
    op.drop_table("payment_source_reviews")
