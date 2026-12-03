-- Apply with the migration/owner connection after migrations, passing
-- psql -v runtime_role=YOUR_EXISTING_APPLICATION_ROLE -f sql/audit-writer-grants.sql
-- The runtime role must not own tables or inherit the migration role. Keep its
-- existing business-table privileges; this file changes only history privileges.
REVOKE ALL ON TABLE audit_events FROM PUBLIC;
REVOKE ALL (id, entity_kind, entity_id, event_type, actor_user_id, operations_team_id,
            occurred_at, before_values, after_values, reason)
    ON TABLE audit_events FROM PUBLIC;
REVOKE ALL ON TABLE audit_events FROM :"runtime_role";
REVOKE ALL (id, entity_kind, entity_id, event_type, actor_user_id, operations_team_id,
            occurred_at, before_values, after_values, reason)
    ON TABLE audit_events FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE audit_events TO :"runtime_role";
