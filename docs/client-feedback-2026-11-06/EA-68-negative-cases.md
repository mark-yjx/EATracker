# 68 negative cases for acceptance (EA-69)

For the integration maintainer. Each case has an automated test in `backend/tests/test_policy_evidence.py`
(local Moto fixture; set `CHECKPOINT_TEST_ENDPOINT`). Every storage result is
`mock_only`: none of these demonstrates real locked retention.

| # | Case | Expected | Test |
| --- | --- | --- | --- |
| 1 | Storage disabled | `assurance: not_configured`, verification `not_configured`, nothing retained | `test_disabled_storage_never_claims_retention` |
| 2 | Mock store, verification passes | `mock_only`; `locked_retention_verified` stays false | `test_proof_identifies_content_version_and_compliance_retention` |
| 3 | Relabel a mock proof as locked | Database rejects it | `test_the_database_cannot_label_a_mock_proof_as_locked_retention` |
| 4 | Retained key overwritten / delete marker added | Verification `conflict`: `retained_versions_changed`, `retained_object_delete_marker` | `test_overwritten_or_deleted_retained_objects_are_detected` |
| 5 | Policy history rewritten in the database | `conflict`: `local_history_changed` | `test_changed_local_history_is_detected_by_an_independent_run` |
| 6 | Local evidence records deleted | `conflict`: `local_history_missing` | `test_removed_local_evidence_record_is_detected` |
| 7 | Write fails / read-back differs / retention not COMPLIANCE | Job pending, error code and attempts in `/status`; next run retains it | `test_failed_write_or_read_back_is_visible_and_retried` |
| 8 | Bucket without Object Lock | Refused: `object_lock_not_enabled` | `test_a_bucket_without_object_lock_is_refused` |
| 9 | Store unreachable during verification | `unavailable`, `inventory_unavailable` | `test_unreadable_store_makes_verification_unavailable` |
| 10 | Retry the same write with different bytes | `content_mismatch`; the original stays | `test_retry_after_success_is_idempotent` |
| 11 | Scheduled policy on mock storage | `evidence_ready: false` even after it is retained | `test_scheduled_policy_is_not_ready_without_locked_retention` |
| 12 | Worker runs twice / misses weeks / quiet week | One bulletin per week; missed weeks `generated_late`; quiet week `no_change` | `test_one_bulletin_per_completed_week_including_missed_and_empty` |
| 13 | Sunday 23:59 vs Monday 00:00 Sydney | The week boundary is Monday 00:00 Sydney | `test_week_boundary_is_monday_midnight_in_sydney` |
| 14 | Edit, delete or truncate a published bulletin | Database rejects it | `test_published_bulletins_cannot_be_edited_or_removed` |
| 15 | Correct a bulletin: non-Admin, blank reason, older revision | 403, 422, `409 BULLETIN_SUPERSEDED`; the original is unchanged | `test_correction_is_a_new_linked_bulletin` |
| 16 | Case data in a bulletin | No Case IDs or employee names | `test_bulletins_exclude_case_data` |
| 17 | Supervisor-only user reads status or bulletins | 403 | `test_bulletin_and_status_reads_need_policy_read_access` |
| 18 | Unsafe database grant (update job body, delete bulletin, relabel proof) | Preflight `--scope evidence` fails | `test_postgresql_preflight_uses_real_login_and_rejects_bad_grants` |

Not testable yet: real S3 Object Lock, the activation gate (proposal under review),
signature evidence, and a scheduled worker.
