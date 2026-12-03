-- Run as the migration owner with psql -v runtime_role=donut_runtime.
-- Clear column grants as well as table grants; neither history may be rewritten.
REVOKE ALL ON TABLE review_policy_revisions, late_payment_policies FROM PUBLIC;
REVOKE ALL ON TABLE review_policy_revisions, late_payment_policies FROM :"runtime_role";
REVOKE ALL (version, submission_id, request_sha256, amount_basis, currency, threshold,
    boundary, confirmed, confirmation_reference, reason, changed_by_user_id, created_at, effective_at)
    ON review_policy_revisions FROM PUBLIC;
REVOKE ALL (version, submission_id, request_sha256, amount_basis, currency, threshold,
    boundary, confirmed, confirmation_reference, reason, changed_by_user_id, created_at, effective_at)
    ON review_policy_revisions FROM :"runtime_role";
REVOKE ALL (version, follow_up_after_days, day_basis, decision_reference, reason,
    changed_by_user_id, created_at, effective_at) ON late_payment_policies FROM PUBLIC;
REVOKE ALL (version, follow_up_after_days, day_basis, decision_reference, reason,
    changed_by_user_id, created_at, effective_at) ON late_payment_policies FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE review_policy_revisions, late_payment_policies
    TO :"runtime_role";

REVOKE ALL ON TABLE ps_code_policy_revisions, policy_previews, policy_publications FROM PUBLIC;
REVOKE ALL ON TABLE ps_code_policy_revisions, policy_previews, policy_publications FROM :"runtime_role";
REVOKE ALL (version, required_from_stage, decision_reference, reason, changed_by_user_id,
    created_at, effective_at) ON ps_code_policy_revisions FROM PUBLIC;
REVOKE ALL (version, required_from_stage, decision_reference, reason, changed_by_user_id,
    created_at, effective_at) ON ps_code_policy_revisions FROM :"runtime_role";
REVOKE ALL (id, draft_id, draft_version, policy_kind, expected_version, actor_user_id,
    before_values, proposed_values, impact, state_sha256, preview_sha256, reason,
    created_at, expires_at, effective_at) ON policy_previews FROM PUBLIC;
REVOKE ALL (id, draft_id, draft_version, policy_kind, expected_version, actor_user_id,
    before_values, proposed_values, impact, state_sha256, preview_sha256, reason,
    created_at, expires_at, effective_at) ON policy_previews FROM :"runtime_role";
REVOKE ALL (submission_id, preview_id, actor_user_id, request_sha256, policy_kind, version,
    effective_at, created_at) ON policy_publications FROM PUBLIC;
REVOKE ALL (submission_id, preview_id, actor_user_id, request_sha256, policy_kind, version,
    effective_at, created_at) ON policy_publications FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE ps_code_policy_revisions, policy_previews, policy_publications
    TO :"runtime_role";
