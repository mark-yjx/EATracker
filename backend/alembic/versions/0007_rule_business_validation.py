"""Record EA rule business validation status in rules and result snapshots."""

import sqlalchemy as sa

from alembic import op

revision = "0007_rule_business_validation"
down_revision = "0006_calculations"
branch_labels = None
depends_on = None

_VALID_STATUSES = "'confirmed', 'demonstrator', 'pending'"


def upgrade() -> None:
    op.add_column(
        "calculation_rule_versions",
        sa.Column(
            "business_validation_status",
            sa.String(30),
            sa.CheckConstraint(
                f"business_validation_status IN ({_VALID_STATUSES})",
                name="ck_calculation_rules_business_validation_status",
            ),
            nullable=False,
            server_default="pending",
        ),
    )
    op.add_column(
        "calculation_results",
        sa.Column(
            "rule_business_validation_status",
            sa.String(30),
            sa.CheckConstraint(
                "rule_business_validation_status IS NULL OR "
                f"rule_business_validation_status IN ({_VALID_STATUSES})",
                name="ck_calculation_rule_business_validation_status",
            ),
            nullable=True,
        ),
    )
    # Calculation history is append-only. Legacy rows predate this status, so
    # keep it NULL instead of updating protected records or inventing a status.
    if op.get_bind().dialect.name != "sqlite":
        op.alter_column(
            "calculation_rule_versions", "business_validation_status", server_default=None
        )


def downgrade() -> None:
    op.drop_column("calculation_results", "rule_business_validation_status")
    op.drop_column("calculation_rule_versions", "business_validation_status")
