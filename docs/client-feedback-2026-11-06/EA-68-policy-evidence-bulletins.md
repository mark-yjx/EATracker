# EA-68 — Extend existing audit evidence with verified retention and bulletins

Existing checkpoints verify versioned object content but do not establish locked retention. The initial policy-evidence and bulletin foundation is merged, while real independent retention and the full governance assurance remain pending.

- Owner: **the case maintainer** (`z0000004`)
- Reviewer: **the access maintainer** (`z0000003`)
- Priority: P1
- Jira: EA-68
- Epic: EA-61
- Branch: `feat/EA-68-policy-evidence-bulletins`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **In Progress — verified 10 November 2026**. MR !96 delivered a default-disabled evidence-worker/S3 adapter foundation, verification API and immutable weekly/no-change bulletin storage. PostgreSQL and Moto failure/retry checks passed; migration 0034 is deployed.

**Remaining:** Real independent Object Lock verification, personal signatures/key custody, deployed worker schedule, 67 dashboard consumption and the proposed activation gate remain unimplemented or unaccepted. Mock tests do not prove real WORM; no storage, retention duration or cadence decision is approved here.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Extend the existing audit chain, checkpoint worker and verification command. Independent locked retention, personal-proof verification and periodic internal bulletins are the requested governance extension; they are not evidence that the existing storage already meets these guarantees.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [ ] Extend the existing audit chain, checkpoint worker and verification command. Independent locked retention, personal-proof verification and periodic internal bulletins are the requested governance extension; they are not evidence that the existing storage already meets these guarantees.
- [x] Extend the existing checkpoint worker with separately controlled evidence storage. Retain the complete policy-change evidence package and checkpoint with object version, lock mode, retain-until and read-back proof. *A separate `policy_evidence` worker beside the checkpoint worker; its own bucket, which must differ from the checkpoint bucket.*
- [x] For a selected S3 backend, verify Object Lock Compliance retention rather than treating Versioning or a local mock as WORM proof. Provide provider-neutral interfaces and explicit deployment configuration. *Mock-only evidence: no real S3 store was available.*
- [ ] Verify chain continuity, independent checkpoint inventory, deleted/truncated/replaced history and signature evidence from CF-05 / EA-66; retain the verifier public material and key identifiers.
- [x] Record every change promptly; create an internal weekly immutable bulletin with effective version, old/new values, actor, reason, effective time, aggregate impact and verification result. Emit a no-change bulletin for an empty period.
- [ ] Use idempotent period keys and recoverable jobs; amendments are new linked bulletins. Expose failure/staleness to the dashboard and keep pending policies inactive.
- [x] Document storage/key custodians, retention duration and publication schedule. Weekly internal publication is the proposed cadence, pending an explicit deployment decision. Do not provision a paid service, publish employee payment details or send Teams/email messages as part of this planning MR.

## Acceptance criteria

Checked foundation criteria below mean implemented and verified with PostgreSQL/Moto. They do not certify a deployed real-store retention guarantee, signature proof, scheduled worker or dashboard consumption.

- [x] AC1: A successful proof identifies retained content, object version and verified retention; mock/disabled storage cannot claim independent WORM protection.
- [x] AC2: Changing or removing a retained event/history segment is detected by an independent verification run.
- [ ] AC3: Write/read-back/retention failures are retryable and visible; they cannot activate a pending policy.
- [x] AC4: A weekly period produces one bulletin even after retries; zero-change periods and missed runs are accounted for.
- [x] AC5: Published snapshots cannot be silently regenerated or edited; corrections link the earlier bulletin and sensitive Case data stays excluded.
- [ ] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- backend/app/modules/audit/checkpoints.py, worker.py and verify_checkpoints.py
- new internal policy-bulletin models/service/read API and worker
- backend/alembic/versions/* new bulletin migration (coordinate CF-05 head)
- deploy configuration templates and operator runbook; no secrets

## Dependencies

- CF-05 / EA-66 immutable event, signature and publication-gate contracts.
- CF-06 / EA-67 consumes bulletin/readiness states; CF-08 / EA-69 independently checks retention and publication failure cases.
- Real storage/account custody, retention period and schedule are deployment decisions, not assumed client-approved values.
- This extension remains required for the requested governance assurances; unfinished extension work must be reported separately and must not block delivery of the core payment-flow refactor under existing effective policies.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Worker idempotency/failure tests, independent chain and signature verification, real selected-store retention checks when configured. Clearly label mock-only and blocked deployment evidence.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Open items — 9 November 2026

- **Signature evidence** (assigned item 4): chain continuity, independent inventory and deleted/truncated/replaced history are verified; personal signatures depend on CF-05 and are reported as `not_available`.
- **Keep pending policies inactive** (item 6, AC3): failures are retryable and visible, and each scheduled revision reports `evidence_ready`. 66's effective-row selection does not consult evidence, so a scheduled policy can still take effect without retained evidence. Needs an agreed change in 66.
- **AC6:** no existing payment, policy or audit path was changed; full backend suites are the regression evidence. No superseded path exists to migrate.
- Real S3 Object Lock, storage custody, retention period and schedule remain deployment decisions.

## Historical initial handoff verification

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Reference material

- [NIST non-repudiation terminology](https://csrc.nist.gov/glossary/term/non_repudiation)
- [S3 Object Lock retention and version semantics](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)
