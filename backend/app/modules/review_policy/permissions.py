"""Read-only runtime checks shared by the existing policy histories."""

from sqlalchemy import Connection, text


def verify_policy_runtime(connection: Connection) -> None:
    if connection.dialect.name != "postgresql":
        raise ValueError("Policy history privileges require PostgreSQL verification.")
    rows = (
        connection.execute(
            text(
                "SELECT expected.name, t.oid IS NOT NULL AS exists, "
                "r.rolsuper OR r.rolcreaterole OR EXISTS (SELECT 1 FROM pg_roles elevated "
                "WHERE (elevated.rolsuper OR elevated.rolcreaterole) "
                "AND pg_has_role(current_user, elevated.oid, 'MEMBER')) AS can_elevate, "
                "pg_has_role(current_user, t.relowner, 'MEMBER') AS owns_table, "
                "pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema, "
                "pg_has_role(current_user, d.datdba, 'MEMBER') AS owns_database, "
                "has_table_privilege(current_user, t.oid, 'SELECT') AS can_read, "
                "has_table_privilege(current_user, t.oid, 'INSERT') AS can_append, "
                "has_any_column_privilege(current_user, t.oid, 'UPDATE') AS can_update, "
                "has_table_privilege(current_user, t.oid, 'DELETE') AS can_delete, "
                "has_table_privilege(current_user, t.oid, 'TRUNCATE') AS can_truncate, "
                "has_table_privilege(current_user, t.oid, 'TRIGGER') AS can_trigger "
                "FROM (VALUES ('review_policy_revisions'), ('late_payment_policies'), "
                "('ps_code_policy_revisions'), ('policy_previews'), ('policy_publications')) "
                "AS expected(name) CROSS JOIN pg_roles r CROSS JOIN pg_database d "
                "LEFT JOIN pg_class t ON t.oid = to_regclass(expected.name) "
                "LEFT JOIN pg_namespace n ON n.oid = t.relnamespace "
                "WHERE r.rolname = current_user AND d.datname = current_database()"
            )
        )
        .mappings()
        .all()
    )
    forbidden = (
        "can_elevate",
        "owns_table",
        "owns_schema",
        "owns_database",
        "can_update",
        "can_delete",
        "can_truncate",
        "can_trigger",
    )
    if len(rows) != 5 or any(
        not row["exists"]
        or not row["can_read"]
        or not row["can_append"]
        or any(row[key] for key in forbidden)
        for row in rows
    ):
        raise ValueError("Policy histories require a non-owner role with SELECT/INSERT only.")
