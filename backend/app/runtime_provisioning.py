"""Apply the least-privilege grants required by the production runtime role."""

from pathlib import Path

from sqlalchemy import Connection, text

SQL_ROOT = Path(__file__).resolve().parents[1] / "sql"


def apply_runtime_grants(connection: Connection, role: str) -> None:
    """Grant ordinary business access, then apply append-only module policies."""
    schema = connection.scalar(text("SELECT current_schema()"))
    if not schema:
        raise RuntimeError("Runtime grants require a selected database schema.")

    quote = connection.dialect.identifier_preparer.quote
    schema_name = quote(schema)
    role_name = quote(role)
    connection.exec_driver_sql(f"GRANT USAGE ON SCHEMA {schema_name} TO {role_name}")
    connection.exec_driver_sql(
        f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {schema_name} TO {role_name}"
    )
    connection.exec_driver_sql(
        f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA {schema_name} TO {role_name}"
    )
    connection.exec_driver_sql(
        f"REVOKE ALL ON TABLE {schema_name}.alembic_version FROM {role_name}"
    )
    connection.exec_driver_sql(
        f"GRANT SELECT ON TABLE {schema_name}.alembic_version TO {role_name}"
    )

    for filename in (
        "audit-writer-grants.sql",
        "checkpoint-writer-grants.sql",
        "calculation-writer-grants.sql",
        "payment-writer-grants.sql",
        "policy-writer-grants.sql",
        "evidence-writer-grants.sql",
    ):
        script = (SQL_ROOT / filename).read_text()
        placeholder = ':"runtime_role"'
        if placeholder not in script:
            raise RuntimeError(f"Unexpected runtime-role placeholder in {filename}.")
        connection.exec_driver_sql(script.replace(placeholder, role_name))
