"""Reviewable actual-payment previews (Phase 3 package 03, R02, R14).

Adds two tables for previews only. Confirmed evidence continues to live in the
existing append-only actual-payment tables; nothing existing is changed.
"""

import sqlalchemy as sa

from alembic import op

revision = "0028_payment_intake"
down_revision = "0027_payment_reference_identity"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "payment_intake_batches",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("source_name", sa.String(120), nullable=False),
        sa.Column("source_context", sa.String(300), nullable=False),
        sa.Column("source_kind", sa.String(16), nullable=False),
        sa.Column("amount_basis", sa.String(32), nullable=False),
        sa.Column("currency", sa.String(12)),
        sa.Column("period_start", sa.Date()),
        sa.Column("period_end", sa.Date()),
        sa.Column("cutoff_at", sa.DateTime(timezone=True)),
        sa.Column("coverage_status", sa.String(16), nullable=False),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("file_format", sa.String(8), nullable=False),
        sa.Column("source_sha256", sa.String(64), nullable=False),
        sa.Column("email_message_id", sa.Uuid(), sa.ForeignKey("email_intake_messages.id")),
        sa.Column("review_note", sa.String(2000)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("confirmed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("confirmed_at", sa.DateTime(timezone=True)),
        sa.Column("confirmation_sha256", sa.String(64)),
        sa.Column("import_id", sa.Uuid(), sa.ForeignKey("actual_payment_imports.id")),
        sa.CheckConstraint("status IN ('previewed', 'confirmed')", name="ck_payment_intake_status"),
        sa.CheckConstraint(
            "file_format IN ('csv', 'xlsx', 'email')", name="ck_payment_intake_format"
        ),
        sa.CheckConstraint(
            "coverage_status IN ('complete', 'partial', 'unknown')",
            name="ck_payment_intake_coverage",
        ),
        sa.CheckConstraint("length(source_sha256) = 64", name="ck_payment_intake_hash"),
    )
    op.create_index(
        "ix_payment_intake_batches_operations_team_id",
        "payment_intake_batches",
        ["operations_team_id"],
    )
    op.create_table(
        "payment_intake_rows",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "batch_id",
            sa.Uuid(),
            sa.ForeignKey("payment_intake_batches.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("row_number", sa.Integer(), nullable=False),
        sa.Column("location", sa.String(100), nullable=False),
        sa.Column("original", sa.JSON(), nullable=False),
        sa.Column("values", sa.JSON(), nullable=False),
        sa.Column("normalizations", sa.JSON(), nullable=False),
        sa.Column("errors", sa.JSON(), nullable=False),
        sa.Column("issues", sa.JSON(), nullable=False),
        sa.Column("provenance", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("external_row_id", sa.String(200)),
        sa.Column("reliable_identity", sa.Boolean(), nullable=False),
        sa.Column("content_sha256", sa.String(64)),
        sa.Column("match_payment_id", sa.Uuid(), sa.ForeignKey("actual_payments.id")),
        sa.Column("similar_payment_ids", sa.JSON(), nullable=False),
        sa.Column("similar_row_numbers", sa.JSON(), nullable=False),
        sa.Column("case_matches", sa.JSON(), nullable=False),
        sa.Column("decision", sa.String(24)),
        sa.Column("actual_payment_id", sa.Uuid(), sa.ForeignKey("actual_payments.id")),
        sa.UniqueConstraint("batch_id", "row_number", name="uq_payment_intake_row_number"),
        sa.CheckConstraint(
            "status IN ('new', 'repeat', 'source_conflict', 'possible_duplicate', 'invalid')",
            name="ck_payment_intake_row_status",
        ),
    )
    op.create_index("ix_payment_intake_rows_batch_id", "payment_intake_rows", ["batch_id"])


def downgrade() -> None:
    # Previews only; confirmed evidence stays in actual_payment_* tables. Refuse while
    # a confirmed preview exists so its link to the evidence is not lost silently.
    confirmed = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM payment_intake_batches WHERE status = 'confirmed'")
    )
    if confirmed:
        raise RuntimeError("Cannot downgrade while confirmed payment previews exist.")
    op.drop_index("ix_payment_intake_rows_batch_id", table_name="payment_intake_rows")
    op.drop_table("payment_intake_rows")
    op.drop_index(
        "ix_payment_intake_batches_operations_team_id", table_name="payment_intake_batches"
    )
    op.drop_table("payment_intake_batches")
