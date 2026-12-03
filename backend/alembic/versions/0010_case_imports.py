"""Create Case import batches, rows and Payment References (EA-40).

Preview stores batches and rows; confirmation (EA-41) links rows to the
Cases it creates and records one Payment Reference per created Case. The
unique constraint on team + canonical Payment Reference backs duplicate
prevention across users, batches and file formats.

The tables are new, so no existing record carries a Payment Reference and no
case-folding collision can arise from existing data.
"""

import sqlalchemy as sa

from alembic import op

revision = "0010_case_imports"
down_revision = "0009_comment_reactions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "case_import_batches",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("file_name", sa.String(255), nullable=False),
        sa.Column("file_format", sa.String(8), nullable=False),
        sa.Column("file_sha256", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("preview_version", sa.Integer(), nullable=False),
        sa.Column("canonical_version", sa.Integer(), nullable=False),
        sa.Column("row_count", sa.Integer(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("confirmed_by_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("confirmed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('previewed', 'confirmed')", name="ck_case_import_status"),
        sa.CheckConstraint("preview_version >= 1", name="ck_case_import_preview_version"),
        sa.CheckConstraint("file_format IN ('csv', 'xlsx')", name="ck_case_import_file_format"),
        sa.CheckConstraint("canonical_version >= 1", name="ck_case_import_canonical_version"),
    )
    op.create_index(
        "ix_case_import_batches_operations_team_id", "case_import_batches", ["operations_team_id"]
    )
    op.create_table(
        "case_import_rows",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("batch_id", sa.Uuid(), sa.ForeignKey("case_import_batches.id"), nullable=False),
        sa.Column("row_number", sa.Integer(), nullable=False),
        sa.Column("location", sa.String(64), nullable=False),
        sa.Column("cell_refs", sa.JSON(), nullable=False),
        sa.Column("payment_reference", sa.String(100)),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("canonical", sa.JSON()),
        sa.Column("canonical_version", sa.Integer()),
        sa.Column("content_sha256", sa.String(64)),
        sa.Column("original", sa.JSON(), nullable=False),
        sa.Column("original_kinds", sa.JSON(), nullable=False),
        sa.Column("values", sa.JSON(), nullable=False),
        sa.Column("normalizations", sa.JSON(), nullable=False),
        sa.Column("errors", sa.JSON(), nullable=False),
        sa.Column("conflict_group_id", sa.Uuid()),
        sa.Column("match_row_id", sa.Uuid()),
        sa.Column("match_case_id", sa.Integer(), sa.ForeignKey("cases.id")),
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id")),
        sa.UniqueConstraint("batch_id", "row_number", name="uq_case_import_rows_batch_row"),
        sa.CheckConstraint(
            "status IN ('ready', 'choice_required', 'duplicate', 'conflict', 'invalid')",
            name="ck_case_import_row_status",
        ),
        sa.CheckConstraint(
            "(canonical IS NULL AND canonical_version IS NULL AND content_sha256 IS NULL)"
            " OR (canonical IS NOT NULL AND canonical_version IS NOT NULL"
            " AND content_sha256 IS NOT NULL)",
            name="ck_case_import_row_canonical",
        ),
    )
    op.create_index("ix_case_import_rows_batch_id", "case_import_rows", ["batch_id"])
    op.create_table(
        "case_import_references",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("payment_reference", sa.String(100), nullable=False),
        sa.Column("canonical_version", sa.Integer(), nullable=False),
        sa.Column("content_sha256", sa.String(64), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id"), nullable=False, unique=True),
        sa.Column("import_row_id", sa.Uuid(), sa.ForeignKey("case_import_rows.id")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "operations_team_id",
            "payment_reference",
            name="uq_case_import_references_team_reference",
        ),
    )


def downgrade() -> None:
    op.drop_table("case_import_references")
    op.drop_table("case_import_rows")
    op.drop_table("case_import_batches")
