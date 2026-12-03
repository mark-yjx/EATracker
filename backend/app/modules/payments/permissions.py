"""Read-only checks for the production actual-payment/reconciliation role."""

from sqlalchemy import Connection, text


def verify_payment_runtime(connection: Connection) -> None:
    """Require non-owner SELECT/INSERT access only to append-only evidence tables."""
    if connection.dialect.name != "postgresql":
        raise ValueError("Payment evidence privileges require PostgreSQL verification.")
    rows = list(
        connection.execute(
            text(
                "SELECT expected.name, t.oid IS NOT NULL AS exists, "
                "COALESCE(pg_has_role(current_user, t.relowner, 'MEMBER'), false) "
                "AS owns_table, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'SELECT'), false) "
                "AS can_read, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'INSERT'), false) "
                "AS can_append, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'UPDATE'), false) "
                "AS can_update_table, "
                "COALESCE(has_any_column_privilege(current_user, t.oid, 'UPDATE'), false) "
                "AS can_update, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'DELETE'), false) "
                "AS can_delete, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'TRUNCATE'), false) "
                "AS can_truncate, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'TRIGGER'), false) "
                "AS can_trigger "
                "FROM (VALUES ('actual_payment_imports'), ('actual_payments'), "
                "('actual_payment_import_rows'), ('case_reconciliation_runs'), "
                "('reconciliation_payments'), "
                "('reconciliation_investigation_entries'), "
                "('case_blocker_resolutions'), ('case_evidence'), ('email_intake_messages'), "
                "('email_intake_deliveries'), ('email_intake_parts'), "
                "('email_intake_previews'), ('allocation_draft_revisions'), "
                "('allocation_proposals'), ('allocation_proposal_lines'), "
                "('allocation_proposal_events'), ('allocation_ledger_entries'), "
                "('allocation_operations'), ('allocation_protections'), "
                "('case_financial_events'), ('payment_source_reviews')) AS expected(name) "
                "LEFT JOIN pg_class t ON t.oid = to_regclass(expected.name)"
            )
        ).mappings()
    )
    forbidden = (
        "owns_table",
        "can_update_table",
        "can_update",
        "can_delete",
        "can_truncate",
        "can_trigger",
    )
    if (
        any(
            not row["exists"]
            or any(row[key] for key in forbidden)
            or not row["can_read"]
            or not row["can_append"]
            for row in rows
        )
        or len(rows) != 21
    ):
        raise ValueError("Payment evidence tables require SELECT/INSERT only for the runtime role.")
