-- Apply with the migration/owner connection after migrations, passing
-- psql -v runtime_role=YOUR_EXISTING_APPLICATION_ROLE -f sql/calculation-writer-grants.sql
-- Rule revisions and lifecycle transitions are insert-only; results are
-- append-only. Runtime cannot update or delete any of these histories.
REVOKE ALL ON TABLE calculation_rule_versions, calculation_results FROM PUBLIC;
REVOKE ALL ON TABLE ea_rule_lifecycle_events FROM PUBLIC;
REVOKE ALL (id, version, ea_rate, effective_from, effective_to,
            business_validation_status, created_at, source_reference, formula_version,
            rounding_version, supersedes_rule_id)
    ON TABLE calculation_rule_versions FROM PUBLIC;
REVOKE ALL (id, rule_id, lifecycle_version, action, actor_user_id, audit_event_id,
            occurred_at, reason, validation_evidence)
    ON TABLE ea_rule_lifecycle_events FROM PUBLIC;
REVOKE ALL (id, case_id, calculation_version, case_version, approved_hours, agreed_rate,
            work_start_date, work_end_date, rule_version_id, rule_version, ea_rate,
            rule_effective_from, rule_effective_to, rule_business_validation_status,
            agreed_amount, base_ea, above_ea,
            formula_version, formula_expression, rounding_mode, rounding_scale,
            calculation_steps, validation_status, validation_issues,
            calculated_by_user_id, calculated_at)
    ON TABLE calculation_results FROM PUBLIC;
REVOKE ALL ON TABLE calculation_rule_versions, calculation_results FROM :"runtime_role";
REVOKE ALL ON TABLE ea_rule_lifecycle_events FROM :"runtime_role";
REVOKE ALL (id, version, ea_rate, effective_from, effective_to,
            business_validation_status, created_at, source_reference, formula_version,
            rounding_version, supersedes_rule_id)
    ON TABLE calculation_rule_versions FROM :"runtime_role";
REVOKE ALL (id, rule_id, lifecycle_version, action, actor_user_id, audit_event_id,
            occurred_at, reason, validation_evidence)
    ON TABLE ea_rule_lifecycle_events FROM :"runtime_role";
REVOKE ALL (id, case_id, calculation_version, case_version, approved_hours, agreed_rate,
            work_start_date, work_end_date, rule_version_id, rule_version, ea_rate,
            rule_effective_from, rule_effective_to, rule_business_validation_status,
            agreed_amount, base_ea, above_ea,
            formula_version, formula_expression, rounding_mode, rounding_scale,
            calculation_steps, validation_status, validation_issues,
            calculated_by_user_id, calculated_at)
    ON TABLE calculation_results FROM :"runtime_role";
REVOKE ALL ON SEQUENCE calculation_rule_versions_id_seq, calculation_results_id_seq,
    ea_rule_lifecycle_events_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE calculation_rule_versions_id_seq, calculation_results_id_seq,
    ea_rule_lifecycle_events_id_seq
    FROM :"runtime_role";
GRANT SELECT ON TABLE calculation_rule_versions, ea_rule_lifecycle_events TO :"runtime_role";
GRANT INSERT (version, ea_rate, effective_from, effective_to, business_validation_status,
              created_at, source_reference, formula_version, rounding_version, supersedes_rule_id)
    ON TABLE calculation_rule_versions TO :"runtime_role";
GRANT INSERT (rule_id, lifecycle_version, action, actor_user_id, audit_event_id,
              occurred_at, reason, validation_evidence)
    ON TABLE ea_rule_lifecycle_events TO :"runtime_role";
GRANT SELECT, INSERT ON TABLE calculation_results TO :"runtime_role";
GRANT USAGE ON SEQUENCE calculation_rule_versions_id_seq,
    ea_rule_lifecycle_events_id_seq TO :"runtime_role";
GRANT USAGE, SELECT ON SEQUENCE calculation_results_id_seq TO :"runtime_role";
