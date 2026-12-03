"""Protect existing delayed-payment policy history without changing its rules.

EA-66, Proposal v2 foundation. Existing rows are retained exactly; their
previous lack of chained audit events is not hidden by fabricating old events.
"""

import sqlalchemy as sa

from alembic import op

revision = "0032_policy_history_protection"
down_revision = "0031_payment_source_reviews"
branch_labels = None
depends_on = None


def _audit_constraints(include_late: bool) -> None:
    connection = op.get_bind()
    sqlite = connection.dialect.name == "sqlite"
    kinds = (
        "'case', 'account', 'ea_rule', 'payment_import', 'reconciliation', "
        "'payroll', 'email_intake', 'review_policy', 'allocation'"
    )
    scope = (
        "(entity_kind IN ('case', 'payment_import', 'reconciliation', 'payroll', "
        "'email_intake', 'allocation') AND operations_team_id IS NOT NULL) OR "
        "(entity_kind = 'account' AND operations_team_id IS NULL) OR "
        "entity_kind IN ('ea_rule', 'review_policy')"
    )
    if include_late:
        kinds += ", 'late_policy'"
        scope += " OR (entity_kind = 'late_policy' AND operations_team_id IS NULL)"
    if sqlite:
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
        op.execute("PRAGMA defer_foreign_keys=ON")
        op.execute("DROP TRIGGER audit_no_update")
        op.execute("DROP TRIGGER audit_no_delete")
    with op.batch_alter_table("audit_events") as batch:
        batch.drop_constraint("ck_audit_entity_kind", type_="check")
        batch.drop_constraint("ck_audit_team_scope", type_="check")
        batch.create_check_constraint("ck_audit_entity_kind", f"entity_kind IN ({kinds})")
        batch.create_check_constraint("ck_audit_team_scope", scope)
    if sqlite:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER audit_no_{action.lower()} BEFORE {action} ON audit_events "
                "BEGIN SELECT RAISE(ABORT, 'audit history is append-only'); END"
            )
        if connection.exec_driver_sql("PRAGMA foreign_key_check").all():
            raise RuntimeError("Policy migration would break existing foreign keys.")
        op.execute("PRAGMA defer_foreign_keys=OFF")


def upgrade() -> None:
    _audit_constraints(True)
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "CREATE FUNCTION reject_late_policy_mutation() RETURNS trigger "
            "LANGUAGE plpgsql AS $$ BEGIN "
            "RAISE EXCEPTION 'late payment policy history is append-only' "
            "USING ERRCODE = '42501'; END; $$"
        )
        op.execute("REVOKE ALL ON late_payment_policies FROM PUBLIC")
        op.execute(
            "CREATE TRIGGER late_payment_policies_no_mutation BEFORE UPDATE OR DELETE "
            "ON late_payment_policies FOR EACH ROW "
            "EXECUTE FUNCTION reject_late_policy_mutation()"
        )
        op.execute(
            "CREATE TRIGGER late_payment_policies_no_truncate BEFORE TRUNCATE "
            "ON late_payment_policies FOR EACH STATEMENT "
            "EXECUTE FUNCTION reject_late_policy_mutation()"
        )
    else:
        for action in ("UPDATE", "DELETE"):
            op.execute(
                f"CREATE TRIGGER late_payment_policies_no_{action.lower()} BEFORE {action} "
                "ON late_payment_policies BEGIN SELECT RAISE(ABORT, "
                "'late payment policy history is append-only'); END"
            )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM late_payment_policies")):
        raise RuntimeError("Policy history must retain its protection; use a forward migration.")
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM audit_events WHERE entity_kind = 'late_policy'")
    ):
        raise RuntimeError("Policy audit history must be preserved; use a forward migration.")
    if op.get_bind().dialect.name == "postgresql":
        op.execute("DROP TRIGGER late_payment_policies_no_mutation ON late_payment_policies")
        op.execute("DROP TRIGGER late_payment_policies_no_truncate ON late_payment_policies")
        op.execute("DROP FUNCTION reject_late_policy_mutation()")
    else:
        op.execute("DROP TRIGGER late_payment_policies_no_update")
        op.execute("DROP TRIGGER late_payment_policies_no_delete")
    _audit_constraints(False)
