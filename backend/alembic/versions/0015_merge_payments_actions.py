"""Join actual payments and sourced case actions without changing existing data."""

revision = "0015_merge_payments_actions"
down_revision = ("0013_actual_payment_imports", "0014_case_actions")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
