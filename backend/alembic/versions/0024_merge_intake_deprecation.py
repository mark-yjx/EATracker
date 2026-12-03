"""Join retained email sources and Case deprecation without rewriting either history."""

revision = "0024_merge_intake_deprecation"
down_revision = ("0021_email_intake", "0023_import_email_format")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
