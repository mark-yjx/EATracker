"""Optional escalation contact for team payroll reminders."""

import sqlalchemy as sa

from alembic import op

revision = "0035_payroll_escalation_contact"
down_revision = "0034_policy_evidence_bulletins"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("payroll_settings", sa.Column("escalation_contact", sa.String(200)))


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM payroll_settings WHERE escalation_contact IS NOT NULL")
    ):
        raise RuntimeError(
            "Retain configured payroll escalation contacts with a forward migration."
        )
    op.drop_column("payroll_settings", "escalation_contact")
