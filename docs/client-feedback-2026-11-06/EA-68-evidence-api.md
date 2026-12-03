# 68 policy evidence and bulletin contract

Owner: the case maintainer. MR: !96. Reviewer: the access maintainer. Consumer: the workflow developer (67, !95).
Built on 66 (!94, `664aea5`). Proposal v2 §6.7 stretch scope: it does not block the
core payment-flow refactor, and nothing here changes how a policy becomes effective.

## What is retained

For every review, late-payment and PS-code policy revision the worker builds a
deterministic evidence package (`donut-policy-evidence-v1`):

- kind, version, new and previous values, reason, actor ID, recorded and effective time;
- the 66 publication receipt (submission ID, preview ID and hash) when there is one,
  with **aggregate impact only** (counts and basis; no Case IDs, stages or amounts);
- the audit event ID, type, chain sequence and event hash;
- `signature: {"status": "not_available"}`. CF-05 personal signatures are not delivered.

Each package and each weekly bulletin is written to the evidence store as
`policy-evidence/{kind}/{version:010d}.json` or
`policy-bulletins/{period}/{revision:04d}.json`, with Object Lock **COMPLIANCE**
retention. A write is recorded as retained only after exact read-back of that object
version and a check that its lock mode is COMPLIANCE and its retain-until date is in
the future. A failed write, read-back or retention check leaves the job pending with
a stable error code; the next run retries it.

## Assurance labels

| Storage mode | `assurance` | Meaning |
| --- | --- | --- |
| `disabled` (default) | `not_configured` | Nothing is retained externally |
| `moto` | `mock_only` | Local Moto fixture: exercises the S3 calls, proves nothing about WORM |
| `s3` | `locked_retention_verified` | Real S3 with COMPLIANCE read-back |

The database refuses a proof whose label does not match its storage mode. The status
field `locked_retention_verified` is true only for `s3` **and** a latest independent
verification of `verified`. It is never true on the mock.

## Routes

All start with `/api/policy-evidence`. Admin or Operations may read; corrections are Admin-only.

| Method and path | Result |
| --- | --- |
| `GET /status` | Storage, evidence jobs, latest verification, bulletin state, scheduled policies, pending decisions |
| `GET /bulletins?limit=50&offset=0` | Bulletin summaries, newest period first, then highest revision |
| `GET /bulletins/{id}` | One immutable bulletin with its content |
| `POST /bulletins/{id}/corrections` | `{"reason": "..."}` → a new linked revision (201) |

`GET /status` example (local mock, one failed attempt):

```json
{
  "storage": {"mode": "moto", "assurance": "mock_only", "retention_days": 1,
              "custodian": null, "locked_retention_verified": false},
  "evidence": {"pending": 1, "retained": 3, "failing": [
    {"subject_kind": "policy_revision", "subject_ref": "late_payment:2", "attempts": 1,
     "last_error_code": "write_failed", "last_attempt_at": "2026-11-09T04:00:00.000000+00:00"}]},
  "verification": {"status": "verified", "assurance": "mock_only",
                   "verified_at": "2026-11-09T04:00:01.000000+00:00", "finding_count": 0},
  "bulletins": {"schedule_configured": true, "latest_period": "2026-W45",
                "missing_periods": [], "stale": false},
  "scheduled_policies": [{"policy_kind": "late_payment", "version": 3,
    "effective_at": "2026-11-12T13:00:00.000000+00:00", "evidence": "retained",
    "evidence_ready": false}],
  "decisions_pending": ["storage_account_and_custodian", "personal_signature_identity"]
}
```

Suggested dashboard states for 67:

- `storage.mode == "disabled"` → retention unavailable (current shared demo).
- `assurance == "mock_only"` → "mock storage, not locked retention". Do not show a verified badge.
- `evidence.failing` non-empty → retained-evidence failure with the error code and attempts.
- `verification.status`: `verified`, `pending` (not yet retained), `conflict`
  (tampering or loss detected), `unavailable` (store unreadable), `not_configured`.
- `bulletins.stale` → list `missing_periods`.
- `scheduled_policies[].evidence_ready == false` → the pending revision's evidence is not
  in verified locked retention.

Verification status values and error codes are stable strings; display text belongs to 67.

## Weekly bulletins

A period is the ISO week in Australia/Sydney, Monday 00:00 to the next Monday 00:00.
After a period ends, the worker creates exactly one original bulletin for it. Unique
`(period_key, revision)` plus a per-period lock make retries and concurrent runs
idempotent. Every completed week since `DONUT_BULLETIN_START_DATE` gets a bulletin.
A week without changes gets `status: "no_change"`. A bulletin created more than one
day after its period ended has `generated_late: true`, so missed runs stay visible.

Each change lists: kind, version, previous version, old and new values, actor ID and
display name, reason, recorded and effective time, aggregate impact, and that
revision's evidence state when the bulletin was generated. The bulletin also records
whether the audit chain verified.

Bulletins are insert-only: database triggers reject UPDATE and DELETE (and TRUNCATE on
PostgreSQL). A correction is a new revision of the same period with
`supersedes_id`, the earlier revision's content hash and a required reason. Only the
latest revision can be corrected (`409 BULLETIN_SUPERSEDED` otherwise). Bulletins are
internal; nothing is emailed, posted or sent to Teams.

## Independent verification

`verify` compares local history with the store and records the result:

| Finding | Detects |
| --- | --- |
| `local_history_changed` | A policy revision or bulletin rebuilt from the database no longer matches what was retained |
| `local_history_missing` | A retained object has no local record (deleted or truncated history) |
| `local_record_missing` | A local evidence job whose policy revision or bulletin is gone |
| `retained_versions_changed` | Another version was written at a retained key |
| `retained_object_delete_marker` | A delete marker was placed on a retained key |
| `content_mismatch`, `object_missing`, `retention_not_compliance`, `retention_expired` | Read-back of the retained version failed |
| `audit_chain_broken` | The existing audit chain verification failed |

Personal-signature verification is reported as `signature_evidence: "not_available"`.

## Operating it

```bash
# Record, retain, publish due bulletins, then verify. Exit 1 on conflict/unavailable.
uv run python -m app.modules.policy_evidence.worker
# Verification only (for an independent scheduled check).
uv run python -m app.modules.policy_evidence.worker --verify-only
```

Provisioning: apply migration `0034`, then `sql/evidence-writer-grants.sql` (included in
runtime provisioning). `python -m app.preflight_permissions --scope evidence` checks
that proofs, verifications and bulletins are SELECT/INSERT only, and that jobs can
update only their delivery status.

Settings (all `DONUT_` prefixed): `EVIDENCE_STORAGE_MODE`, `EVIDENCE_BUCKET`,
`EVIDENCE_REGION`, `EVIDENCE_ACCESS_KEY_ID`, `EVIDENCE_SECRET_ACCESS_KEY`,
`EVIDENCE_SESSION_TOKEN`, `EVIDENCE_RETENTION_DAYS`, `EVIDENCE_CUSTODIAN`,
`BULLETIN_START_DATE`. A non-disabled mode requires a retention period and a bucket
different from the audit-checkpoint bucket. The S3 identity needs `s3:PutObject`,
`s3:PutObjectRetention`, `s3:GetObject`, `s3:GetObjectVersion`,
`s3:GetObjectRetention`, `s3:ListBucketVersions` and
`s3:GetBucketObjectLockConfiguration`. It must not be able to bypass retention.

## Decisions not made here

These are listed by `decisions_pending` until configured; no value is assumed:

1. Storage account, custody and who controls the bucket separately from the app.
2. Retention period (`EVIDENCE_RETENTION_DAYS`). The local fixture uses 1 day for tests only.
3. Publication schedule: start date and run time. Weekly in Sydney is the proposed cadence.
4. Personal signature identity (CF-05).

## Not delivered

- Pending policies are **reported** (`evidence_ready`) but not **held back**: 66's
  effective-row selection does not consult evidence. Gating activation on retained
  evidence needs an agreed change in 66; until then AC3's "cannot activate" is open.
  Proposed contract: [EA-68-activation-gate-proposal.md](EA-68-activation-gate-proposal.md).
- Signature evidence (depends on CF-05).
- Real S3 Object Lock runs: only the local Moto fixture was exercised. No paid service
  was provisioned.
- Scheduling the worker in `deploy/`. The audit-checkpoint worker has no deployed
  schedule either.
