-- Run as the migration owner with psql -v runtime_role=donut_runtime.
-- Proofs, verification results and bulletins are insert-only for the runtime.
-- Evidence jobs may only update their delivery status (also guarded by trigger).
REVOKE ALL ON TABLE policy_evidence_proofs, policy_evidence_verifications, policy_bulletins
    FROM PUBLIC;
REVOKE ALL ON TABLE policy_evidence_proofs, policy_evidence_verifications, policy_bulletins
    FROM :"runtime_role";
REVOKE ALL (id, job_id, object_key, object_version_id, content_sha256, lock_mode, retain_until,
    storage_mode, assurance, custodian, verified_at) ON policy_evidence_proofs FROM PUBLIC;
REVOKE ALL (id, job_id, object_key, object_version_id, content_sha256, lock_mode, retain_until,
    storage_mode, assurance, custodian, verified_at) ON policy_evidence_proofs FROM :"runtime_role";
REVOKE ALL (id, status, assurance, summary, verified_at) ON policy_evidence_verifications
    FROM PUBLIC;
REVOKE ALL (id, status, assurance, summary, verified_at) ON policy_evidence_verifications
    FROM :"runtime_role";
REVOKE ALL (id, period_key, revision, supersedes_id, period_start, period_end, content,
    content_sha256, correction_reason, created_by_user_id, created_at) ON policy_bulletins
    FROM PUBLIC;
REVOKE ALL (id, period_key, revision, supersedes_id, period_start, period_end, content,
    content_sha256, correction_reason, created_by_user_id, created_at) ON policy_bulletins
    FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE policy_evidence_proofs, policy_evidence_verifications,
    policy_bulletins TO :"runtime_role";

REVOKE ALL ON TABLE policy_evidence_jobs FROM PUBLIC;
REVOKE ALL ON TABLE policy_evidence_jobs FROM :"runtime_role";
GRANT SELECT, INSERT ON TABLE policy_evidence_jobs TO :"runtime_role";
GRANT UPDATE (status, attempts, last_error_code, last_attempt_at) ON policy_evidence_jobs
    TO :"runtime_role";
