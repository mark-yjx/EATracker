-- Apply after migrations with the migration/owner connection.
-- The application may append chain entries and outbox rows; only the delivery
-- worker may update delivery metadata. It cannot edit/delete chain history.
REVOKE ALL ON TABLE audit_chain_entries, audit_chain_metadata, audit_checkpoint_outbox FROM PUBLIC;
REVOKE ALL ON TABLE audit_chain_entries, audit_chain_metadata, audit_checkpoint_outbox FROM :"runtime_role";
REVOKE ALL (sequence, chain_id, audit_event_id, previous_hash, event_hash, canonical_payload, created_at)
    ON TABLE audit_chain_entries FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE audit_chain_entries TO :"runtime_role";
GRANT SELECT ON TABLE audit_chain_metadata TO :"runtime_role";
GRANT SELECT, INSERT ON TABLE audit_checkpoint_outbox TO :"runtime_role";
GRANT UPDATE (status, attempts, delivered_at, object_key, object_version_id, last_error_code)
    ON TABLE audit_checkpoint_outbox TO :"runtime_role";
