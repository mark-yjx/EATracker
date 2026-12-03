"""Read-only checks for the production calculation runtime role."""

from sqlalchemy import Connection, text


def verify_calculation_runtime(connection: Connection) -> None:
    """Require insert-only rule history and append-only calculation results."""
    if connection.dialect.name != "postgresql":
        raise ValueError("Calculation privileges require PostgreSQL verification.")

    identity = (
        connection.execute(
            text(
                "SELECT r.rolsuper, r.rolcreaterole, "
                "EXISTS (SELECT 1 FROM pg_roles elevated "
                "WHERE (elevated.rolsuper OR elevated.rolcreaterole) "
                "AND pg_has_role(current_user, elevated.oid, 'MEMBER')) AS can_elevate, "
                "pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema, "
                "pg_has_role(current_user, d.datdba, 'MEMBER') AS owns_database "
                "FROM pg_roles r CROSS JOIN pg_namespace n CROSS JOIN pg_database d "
                "WHERE r.rolname = current_user AND n.oid = current_schema()::regnamespace "
                "AND d.datname = current_database()"
            )
        )
        .mappings()
        .one_or_none()
    )
    if identity is None or any(identity.values()):
        raise ValueError("Calculation runtime must be a non-owner, non-elevated role.")

    rows = list(
        connection.execute(
            text(
                "SELECT expected.name, t.oid IS NOT NULL AS exists, "
                "COALESCE(pg_has_role(current_user, t.relowner, 'MEMBER'), false) AS owns_table, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'SELECT'), false) AS can_read, "
                "COALESCE(has_table_privilege(current_user, t.oid, 'INSERT'), false) "
                "AS can_append, "
                "COALESCE(has_any_column_privilege(current_user, t.oid, 'INSERT'), false) "
                "AS can_append_column, "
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
                "FROM (VALUES ('calculation_rule_versions'), ('ea_rule_lifecycle_events'), "
                "('calculation_results')) "
                "AS expected(name) "
                "LEFT JOIN pg_class t ON t.oid = to_regclass(expected.name)"
            )
        ).mappings()
    )
    by_name = {row["name"]: row for row in rows}
    rules = by_name.get("calculation_rule_versions")
    lifecycle = by_name.get("ea_rule_lifecycle_events")
    results = by_name.get("calculation_results")
    forbidden = ("owns_table", "can_update", "can_delete", "can_truncate", "can_trigger")
    if (
        rules is None
        or lifecycle is None
        or results is None
        or not rules["exists"]
        or not lifecycle["exists"]
        or not results["exists"]
        or any(rules[key] for key in forbidden)
        or any(lifecycle[key] for key in forbidden)
        or any(results[key] for key in forbidden)
        or not rules["can_read"]
        or rules["can_append"]
        or not rules["can_append_column"]
        or rules["can_update_table"]
        or not lifecycle["can_read"]
        or lifecycle["can_append"]
        or not lifecycle["can_append_column"]
        or lifecycle["can_update_table"]
        or not results["can_read"]
        or not results["can_append"]
    ):
        raise ValueError("Calculation tables do not have the required runtime privileges.")

    sequences = list(
        connection.execute(
            text(
                "SELECT expected.name, s.oid IS NOT NULL AS exists, "
                "COALESCE(pg_has_role(current_user, s.relowner, 'MEMBER'), false) "
                "AS owns_sequence, "
                "COALESCE(has_sequence_privilege(current_user, s.oid, 'USAGE'), false) AS can_use, "
                "COALESCE(has_sequence_privilege(current_user, s.oid, 'SELECT'), false) "
                "AS can_read, "
                "COALESCE(has_sequence_privilege(current_user, s.oid, 'UPDATE'), false) "
                "AS can_update "
                "FROM (VALUES ('calculation_rule_versions_id_seq'), "
                "('ea_rule_lifecycle_events_id_seq'), ('calculation_results_id_seq')) "
                "AS expected(name) "
                "LEFT JOIN LATERAL (SELECT to_regclass(expected.name) AS oid) resolved ON true "
                "LEFT JOIN pg_class s ON s.oid = resolved.oid"
            )
        ).mappings()
    )
    sequences_by_name = {row["name"]: row for row in sequences}
    rule_sequence = sequences_by_name.get("calculation_rule_versions_id_seq")
    lifecycle_sequence = sequences_by_name.get("ea_rule_lifecycle_events_id_seq")
    result_sequence = sequences_by_name.get("calculation_results_id_seq")
    if (
        rule_sequence is None
        or lifecycle_sequence is None
        or result_sequence is None
        or not rule_sequence["exists"]
        or not lifecycle_sequence["exists"]
        or not result_sequence["exists"]
        or rule_sequence["owns_sequence"]
        or not rule_sequence["can_use"]
        or rule_sequence["can_update"]
        or lifecycle_sequence["owns_sequence"]
        or not lifecycle_sequence["can_use"]
        or lifecycle_sequence["can_update"]
        or result_sequence["owns_sequence"]
        or not result_sequence["can_use"]
        or not result_sequence["can_read"]
        or result_sequence["can_update"]
    ):
        raise ValueError("Calculation sequence privileges are not safe.")
