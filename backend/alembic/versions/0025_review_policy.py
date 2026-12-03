"""Add versioned, auditable second-person review policy settings."""

import sqlalchemy as sa

from alembic import op

revision = "0025_review_policy"
down_revision = "0024_merge_intake_deprecation"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "review_policy_revisions",
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("submission_id", sa.String(length=100), nullable=False),
        sa.Column("request_sha256", sa.String(length=64), nullable=False),
        sa.Column("amount_basis", sa.String(length=40), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("threshold", sa.Numeric(14, 2), nullable=True),
        sa.Column("boundary", sa.String(length=32), nullable=True),
        sa.Column("confirmed", sa.Boolean(), nullable=False),
        sa.Column("confirmation_reference", sa.String(length=500), nullable=True),
        sa.Column("reason", sa.String(length=1000), nullable=False),
        sa.Column("changed_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("version >= 1", name="ck_review_policy_version"),
        sa.CheckConstraint("length(trim(submission_id)) > 0", name="ck_review_policy_submission"),
        sa.CheckConstraint("length(request_sha256) = 64", name="ck_review_policy_request_hash"),
        sa.CheckConstraint(
            "(confirmed IS FALSE AND amount_basis IS NULL AND currency IS NULL "
            "AND threshold IS NULL AND boundary IS NULL AND confirmation_reference IS NULL) OR "
            "(confirmed IS TRUE AND amount_basis IN ('absolute_variance', 'actual_payment_amount') "
            "AND length(currency) = 3 AND currency = upper(currency) AND threshold > 0 "
            "AND boundary IN ('greater_than', 'greater_than_or_equal') "
            "AND length(trim(confirmation_reference)) > 0)",
            name="ck_review_policy_confirmation",
        ),
        sa.CheckConstraint("length(trim(reason)) > 0", name="ck_review_policy_reason"),
        sa.ForeignKeyConstraint(["changed_by_user_id"], ["users.id"], ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("version"),
        sa.UniqueConstraint("submission_id", name="uq_review_policy_submission"),
    )
    _audit_constraints(include_review_policy=True)
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_review_policy_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'review policy history is append-only' "
            "USING ERRCODE = '42501'; END; $$"
        )
        op.execute("REVOKE ALL ON review_policy_revisions FROM PUBLIC")
        op.execute(
            "CREATE TRIGGER review_policy_revisions_no_mutation "
            "BEFORE UPDATE OR DELETE ON review_policy_revisions "
            "FOR EACH ROW EXECUTE FUNCTION reject_review_policy_mutation()"
        )
        op.execute(
            "CREATE TRIGGER review_policy_revisions_no_truncate BEFORE TRUNCATE "
            "ON review_policy_revisions FOR EACH STATEMENT "
            "EXECUTE FUNCTION reject_review_policy_mutation()"
        )
    else:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER review_policy_revisions_no_{action.lower()} "
                f"BEFORE {action} ON review_policy_revisions "
                "BEGIN SELECT RAISE(ABORT, 'review policy history is append-only'); END"
            )


def _audit_constraints(*, include_review_policy: bool) -> None:
    if op.get_bind().dialect.name == "sqlite":
        connection = op.get_bind()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
    kinds = (
        "'case', 'account', 'ea_rule', 'payment_import', 'reconciliation', "
        "'payroll', 'email_intake'"
    )
    scopes = (
        "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll', 'email_intake') "
        "AND operations_team_id IS NOT NULL) OR (entity_kind = 'account' "
        "AND operations_team_id IS NULL) OR entity_kind = 'ea_rule'"
    )
    if include_review_policy:
        kinds += ", 'review_policy'"
        scopes = scopes.replace(
            "OR entity_kind = 'ea_rule'", "OR entity_kind IN ('ea_rule', 'review_policy')"
        )
    kind = f"entity_kind IN ({kinds})"
    if op.get_bind().dialect.name == "sqlite":
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint("ck_audit_entity_kind", kind)
        batch.create_check_constraint("ck_audit_team_scope", scopes)
    if op.get_bind().dialect.name == "sqlite":
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{action.lower()} BEFORE {action} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END"
            )
        violations = op.get_bind().exec_driver_sql("PRAGMA foreign_key_check").all()
        if violations:
            raise RuntimeError("Review policy migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")


def downgrade() -> None:
    if (
        op.get_bind()
        .exec_driver_sql("SELECT count(*) FROM audit_events WHERE entity_kind = 'review_policy'")
        .scalar_one()
    ):
        raise RuntimeError(
            "Review policy audit records must be preserved; use a forward migration."
        )
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP TRIGGER review_policy_revisions_no_truncate ON review_policy_revisions")
        op.execute("DROP TRIGGER review_policy_revisions_no_mutation ON review_policy_revisions")
        op.execute("DROP FUNCTION reject_review_policy_mutation()")
    else:
        op.execute("DROP TRIGGER review_policy_revisions_no_update")
        op.execute("DROP TRIGGER review_policy_revisions_no_delete")
    op.drop_table("review_policy_revisions")
    _audit_constraints(include_review_policy=False)
