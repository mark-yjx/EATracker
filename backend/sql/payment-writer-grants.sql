-- Apply with the migration/owner connection after migrations, passing
-- psql -v runtime_role=YOUR_EXISTING_APPLICATION_ROLE -f sql/payment-writer-grants.sql
-- Actual payment source and reconciliation evidence is append-only.
REVOKE ALL ON TABLE actual_payment_imports, actual_payments,
    actual_payment_import_rows, case_reconciliation_runs, reconciliation_payments,
    reconciliation_investigation_entries, case_blocker_resolutions, case_evidence,
    email_intake_messages, email_intake_deliveries, email_intake_parts, email_intake_previews,
    allocation_draft_revisions, allocation_proposals, allocation_proposal_lines,
    allocation_proposal_events, allocation_ledger_entries, allocation_operations,
    allocation_protections, case_financial_events, payment_source_reviews FROM PUBLIC;
REVOKE ALL ON TABLE actual_payment_imports, actual_payments,
    actual_payment_import_rows, case_reconciliation_runs, reconciliation_payments,
    reconciliation_investigation_entries, case_blocker_resolutions, case_evidence,
    email_intake_messages, email_intake_deliveries, email_intake_parts, email_intake_previews,
    allocation_draft_revisions, allocation_proposals, allocation_proposal_lines,
    allocation_proposal_events, allocation_ledger_entries, allocation_operations,
    allocation_protections, case_financial_events, payment_source_reviews
    FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE actual_payment_imports, actual_payments,
    actual_payment_import_rows, case_reconciliation_runs, reconciliation_payments,
    reconciliation_investigation_entries, case_blocker_resolutions, case_evidence,
    email_intake_messages, email_intake_deliveries, email_intake_parts, email_intake_previews,
    allocation_draft_revisions, allocation_proposals, allocation_proposal_lines,
    allocation_proposal_events, allocation_ledger_entries, allocation_operations,
    allocation_protections, case_financial_events, payment_source_reviews
    TO :"runtime_role";
