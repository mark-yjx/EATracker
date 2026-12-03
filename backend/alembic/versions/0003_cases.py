"""Create payment cases, blockers and idempotency keys.

Covers EA-22, EA-25 and EA-27. Runs after the
authentication migration, because every user and team reference is a foreign
key to the shared accounts tables, and after the audit migration, so the
project keeps one linear migration history. Case history is stored in the
shared `audit_events` table (EA-28); this migration does not create it.
"""

import sqlalchemy as sa

from alembic import op

revision = "0003_cases"
down_revision = "0002_audit_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "payment_id_sequence",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_table(
        "cases",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("payment_id", sa.String(32), nullable=False, unique=True),
        sa.Column(
            "operations_team_id", sa.Uuid(), sa.ForeignKey("operations_teams.id"), nullable=False
        ),
        sa.Column("subject", sa.String(200), nullable=False),
        sa.Column("description", sa.String(2000), nullable=False),
        sa.Column("business_reference", sa.String(100), nullable=False),
        sa.Column("approved_hours", sa.Numeric(10, 2)),
        sa.Column("agreed_rate", sa.Numeric(12, 2)),
        sa.Column("work_start_date", sa.Date()),
        sa.Column("work_end_date", sa.Date()),
        sa.Column("expected_pay_cycle", sa.String(50)),
        sa.Column("ps_code", sa.String(50)),
        sa.Column("chartfield", sa.String(100)),
        sa.Column("stage", sa.String(40), nullable=False),
        sa.Column("owner_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("source", sa.String(30), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.CheckConstraint("version >= 1", name="ck_cases_version"),
        sa.CheckConstraint(
            "approved_hours IS NULL OR approved_hours >= 0", name="ck_cases_approved_hours"
        ),
        sa.CheckConstraint("agreed_rate IS NULL OR agreed_rate >= 0", name="ck_cases_agreed_rate"),
    )
    op.create_index("ix_cases_operations_team_id", "cases", ["operations_team_id"])
    op.create_index("ix_cases_business_reference", "cases", ["business_reference"])
    op.create_index("ix_cases_stage", "cases", ["stage"])
    op.create_index("ix_cases_owner_user_id", "cases", ["owner_user_id"])
    op.create_table(
        "case_blockers",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("case_id", sa.Integer(), sa.ForeignKey("cases.id"), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("created_by_user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("resolved_at", sa.DateTime(timezone=True)),
        sa.Column("resolved_by_user_id", sa.Uuid(), sa.ForeignKey("users.id")),
        sa.Column("resolution_note", sa.Text()),
    )
    op.create_index("ix_case_blockers_case_id", "case_blockers", ["case_id"])
    op.create_table(
        "idempotency_keys",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("operation", sa.String(60), nullable=False),
        sa.Column("key", sa.String(100), nullable=False),
        sa.Column("request_hash", sa.String(64), nullable=False),
        sa.Column("resource_id", sa.Integer()),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "user_id", "operation", "key", name="uq_idempotency_keys_user_operation_key"
        ),
    )


def downgrade() -> None:
    op.drop_table("idempotency_keys")
    op.drop_table("case_blockers")
    op.drop_table("cases")
    op.drop_table("payment_id_sequence")
