"""Read-only runtime check for the policy-evidence tables."""

from sqlalchemy import Connection, text

INSERT_ONLY = ("policy_evidence_proofs", "policy_evidence_verifications", "policy_bulletins")
JOB_UPDATABLE = {"status", "attempts", "last_error_code", "last_attempt_at"}


def verify_evidence_runtime(connection: Connection) -> None:
    if connection.dialect.name != "postgresql":
        raise ValueError("Policy evidence privileges require PostgreSQL verification.")
    rows = (
        connection.execute(
            text(
                "SELECT expected.name, t.oid IS NOT NULL AS exists, "
                "r.rolsuper OR r.rolcreaterole OR EXISTS (SELECT 1 FROM pg_roles elevated "
                "WHERE (elevated.rolsuper OR elevated.rolcreaterole) "
                "AND pg_has_role(current_user, elevated.oid, 'MEMBER')) AS can_elevate, "
                "pg_has_role(current_user, t.relowner, 'MEMBER') AS owns_table, "
                "has_table_privilege(current_user, t.oid, 'SELECT') AS can_read, "
                "has_table_privilege(current_user, t.oid, 'INSERT') AS can_append, "
                "has_any_column_privilege(current_user, t.oid, 'UPDATE') AS can_update, "
                "has_table_privilege(current_user, t.oid, 'DELETE') AS can_delete, "
                "has_table_privilege(current_user, t.oid, 'TRUNCATE') AS can_truncate, "
                "has_table_privilege(current_user, t.oid, 'TRIGGER') AS can_trigger "
                "FROM (VALUES ('policy_evidence_jobs'), ('policy_evidence_proofs'), "
                "('policy_evidence_verifications'), ('policy_bulletins')) AS expected(name) "
                "CROSS JOIN pg_roles r LEFT JOIN pg_class t ON t.oid = to_regclass(expected.name) "
                "WHERE r.rolname = current_user"
            )
        )
        .mappings()
        .all()
    )
    columns = set(
        connection.scalars(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = 'policy_evidence_jobs' "
                "AND has_column_privilege(current_user, "
                "quote_ident(table_name), column_name, 'UPDATE')"
            )
        )
    )
    forbidden = ("can_elevate", "owns_table", "can_delete", "can_truncate", "can_trigger")
    for row in rows:
        updatable = row["name"] == "policy_evidence_jobs"
        if (
            not row["exists"]
            or not row["can_read"]
            or not row["can_append"]
            or any(row[key] for key in forbidden)
            or (row["can_update"] and not updatable)
        ):
            raise ValueError("Policy evidence requires a non-owner role with append-only access.")
    if len(rows) != 4 or not columns <= JOB_UPDATABLE:
        raise ValueError("Policy evidence jobs may update delivery status only.")
