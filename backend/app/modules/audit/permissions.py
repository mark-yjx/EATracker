from sqlalchemy import Connection, text


def verify_history_writer(connection: Connection) -> None:
    """Check the connected PostgreSQL application role, without changing permissions.

    Run with the real runtime connection after grants are provisioned, not with
    the migration/owner connection. Deployment integration must call this check.
    """
    if connection.dialect.name != "postgresql":
        raise ValueError("History writer privileges require PostgreSQL verification.")
    result = (
        connection.execute(
            text(
                "SELECT r.rolsuper, r.rolcreaterole, "
                "EXISTS (SELECT 1 FROM pg_roles elevated "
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
                "FROM pg_roles r CROSS JOIN pg_class t "
                "JOIN pg_namespace n ON n.oid = t.relnamespace CROSS JOIN pg_database d "
                "WHERE r.rolname = current_user AND t.oid = to_regclass('audit_events') "
                "AND d.datname = current_database()"
            )
        )
        .mappings()
        .one_or_none()
    )
    if (
        result is None
        or any(
            result[key]
            for key in (
                "rolsuper",
                "rolcreaterole",
                "can_elevate",
                "owns_table",
                "owns_schema",
                "owns_database",
                "can_update",
                "can_delete",
                "can_truncate",
                "can_trigger",
            )
        )
        or not (result["can_read"] and result["can_append"])
    ):
        raise ValueError("History writer must be a non-owner role with only SELECT/INSERT.")

    chain = (
        connection.execute(
            text(
                "SELECT t.relname, has_table_privilege(current_user, t.oid, 'SELECT') AS can_read, "
                "has_table_privilege(current_user, t.oid, 'INSERT') AS can_insert, "
                "has_any_column_privilege(current_user, t.oid, 'UPDATE') AS can_update, "
                "has_table_privilege(current_user, t.oid, 'DELETE') AS can_delete, "
                "has_table_privilege(current_user, t.oid, 'TRUNCATE') AS can_truncate, "
                "has_table_privilege(current_user, t.oid, 'TRIGGER') AS can_trigger, "
                "pg_has_role(current_user, t.relowner, 'MEMBER') AS owns_table "
                "FROM pg_class t WHERE t.oid = to_regclass('audit_chain_entries')"
            )
        )
        .mappings()
        .one_or_none()
    )
    if (
        chain is None
        or chain["owns_table"]
        or chain["can_update"]
        or chain["can_delete"]
        or chain["can_truncate"]
        or chain["can_trigger"]
        or not (chain["can_read"] and chain["can_insert"])
    ):
        raise ValueError("Audit-chain writer must have only SELECT/INSERT on chain entries.")

    metadata = (
        connection.execute(
            text(
                "SELECT "
                "has_table_privilege(current_user, to_regclass('audit_chain_metadata'), 'SELECT') "
                "AS can_read, "
                "has_table_privilege(current_user, to_regclass('audit_chain_metadata'), 'INSERT') "
                "AS can_insert, "
                "has_table_privilege(current_user, to_regclass('audit_chain_metadata'), 'UPDATE') "
                "AS can_update, "
                "has_table_privilege(current_user, to_regclass('audit_chain_metadata'), 'DELETE') "
                "AS can_delete, "
                "has_table_privilege(current_user, to_regclass('audit_chain_metadata'), "
                "'TRUNCATE') "
                "AS can_truncate, pg_has_role(current_user, t.relowner, 'MEMBER') AS owns_table "
                "FROM pg_class t WHERE t.oid = to_regclass('audit_chain_metadata')"
            )
        )
        .mappings()
        .one()
    )
    if (
        metadata["owns_table"]
        or not metadata["can_read"]
        or any(metadata[key] for key in ("can_insert", "can_update", "can_delete", "can_truncate"))
    ):
        raise ValueError("Audit-chain metadata must be read-only to the runtime role.")

    outbox = (
        connection.execute(
            text(
                "SELECT has_table_privilege(current_user, t.oid, 'SELECT') AS can_read, "
                "has_table_privilege(current_user, t.oid, 'INSERT') AS can_insert, "
                "has_table_privilege(current_user, t.oid, 'DELETE') AS can_delete, "
                "has_table_privilege(current_user, t.oid, 'TRUNCATE') AS can_truncate, "
                "has_table_privilege(current_user, t.oid, 'UPDATE') AS table_update, "
                "pg_has_role(current_user, t.relowner, 'MEMBER') AS owns_table, "
                "has_column_privilege(current_user, t.oid, 'status', 'UPDATE') AS status_update, "
                "has_column_privilege(current_user, t.oid, 'attempts', 'UPDATE') "
                "AS attempts_update, "
                "has_column_privilege(current_user, t.oid, 'delivered_at', 'UPDATE') "
                "AS delivered_update, "
                "has_column_privilege(current_user, t.oid, 'object_key', 'UPDATE') AS key_update, "
                "has_column_privilege(current_user, t.oid, 'object_version_id', 'UPDATE') "
                "AS version_update, "
                "has_column_privilege(current_user, t.oid, 'last_error_code', 'UPDATE') "
                "AS error_update, "
                "has_column_privilege(current_user, t.oid, 'id', 'UPDATE') AS id_update, "
                "has_column_privilege(current_user, t.oid, 'chain_sequence', 'UPDATE') "
                "AS sequence_update, "
                "has_column_privilege(current_user, t.oid, 'created_at', 'UPDATE') "
                "AS created_update FROM pg_class t "
                "WHERE t.oid = to_regclass('audit_checkpoint_outbox')"
            )
        )
        .mappings()
        .one()
    )
    required_updates = (
        "status_update",
        "attempts_update",
        "delivered_update",
        "key_update",
        "version_update",
        "error_update",
    )
    if (
        not outbox["can_read"]
        or not outbox["can_insert"]
        or outbox["can_delete"]
        or outbox["can_truncate"]
        or outbox["table_update"]
        or outbox["owns_table"]
        or not all(outbox[key] for key in required_updates)
        or any(outbox[key] for key in ("id_update", "sequence_update", "created_update"))
    ):
        raise ValueError("Checkpoint outbox privileges do not match the delivery policy.")
