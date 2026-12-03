# EA-62 — Refactor payment exception assessment and automatic refresh

Uncompared Cases can be labelled No attention needed; Case and payment-source queues disagree about action and lateness. Correct payments still need a manual comparison command.

- Owner: **the rules maintainer** (`z0000007`)
- Reviewer: **the access maintainer** (`z0000003`)
- Priority: P0
- Jira: EA-62
- Epic: EA-61
- Branch: `feat/EA-62-payment-exception-assessment`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **Done — verified 10 November 2026**. MR !90 delivered the shared Case/source assessment, unknown/stale evidence guards, exact differences, effective PS/late policies and scheduled invalidation. Existing-record and integrated UI/API/PostgreSQL checks passed; no automatic Paid/Reconciled transition is introduced.

**Remaining:** Shared staff/client acceptance remains tracked by EA-69. No open implementation criterion remains for this core task.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Reuse cases/attention.py, cases/late_payment.py, payments/projections.py and the current reconciliation service. Move inconsistent Case/source decisions behind one assessment contract and reuse existing comparison calculations.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [x] Reuse cases/attention.py, cases/late_payment.py, payments/projections.py and the current reconciliation service. Move inconsistent Case/source decisions behind one assessment contract and reuse existing comparison calculations.
- [x] Return one server-owned assessment contract for Case and source views: needs_action, pending_verification, no_open_exception and not_due, with multiple reason codes, money basis, evidence freshness, policy version and next action.
- [x] Cover missing payment, amount difference, missing PS code, late payment, uncertain/conflicting identity, unlinked source and unallocated balance. Keep non-payment blockers distinct and visible.
- [x] Use evidenced due dates and configured policies. Missing payment requires sufficiently complete applicable coverage; unknown/partial coverage is not zero payment. Compare only compatible currency and Above-EA amount basis.
- [x] Refresh assessments after confirmed imports, allocations, relevant calculation/evidence or policy changes; update every affected Case, deduplicate by input version and make stale/pending state visible. A GET must not create audit writes.
- [x] Normal sufficiently evidenced payments leave the exception queue without manual comparison or explanation. Preserve explicit Paid/Reconciled lifecycle and independent difference review.

## Acceptance criteria

- [x] AC1: An uncompared or stale Case is pending verification, never falsely normal.
- [x] AC2: Case and source lists agree on missing/difference/PS-code/late status; Case counts are deduplicated and unlinked-source counts use a separate unit.
- [x] AC3: A 0.01 difference remains actionable until valid handling; accepted differences do not hide another blocker.
- [x] AC4: A complete covered missing payment differs from partial/unknown data; paid-late history is not current overdue work.
- [x] AC5: Shared-source changes refresh all affected Cases; retries do not duplicate assessment events; normal results do not automatically mark Paid/Reconciled.
- [x] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- backend/app/modules/cases/attention.py
- backend/app/modules/cases/late_payment.py (evaluation adapter only; coordinate CF-05)
- backend/app/modules/payments/projections.py
- backend/app/modules/payments/service.py and workflow.py (comparison hooks; coordinate CF-03)
- assessment contracts and focused backend tests

## Dependencies

- Agree the policy-read contract with CF-05 / EA-66; the core refactor may use an adapter over current effective policies. New PS-stage configuration integrates when available; external retention and bulletins do not block the core queue/flow.
- CF-03 / EA-64 consumes the assessment refresh hooks; CF-02 / EA-63 and CF-04 / EA-65 consume the same response contract.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Focused backend tests plus real PostgreSQL concurrency/retry and stale-evidence checks. Record exact inputs, expected status and actual results.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Historical initial handoff verification

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Implementation — 7 November 2026

The reconciliation read now supplies the assessment consumed by both Case attention
and payment-source views. Uncompared/stale evidence stays pending; normal current
evidence can leave the source exception queue before explicit lifecycle completion.
Source counts distinguish unique linked Cases from unlinked sources. The existing
late-payment policy is evaluated at read time; missing PS code is informational
until an Admin mandatory-stage policy exists.

Confirmed imports, allocations, source reviews, Case financial input changes and
calculations queue a comparison refresh after their primary transaction commits.
Refresh reuses the existing reconciliation engine and advisory-lock order. It checks
freshness, records a deterministic operation identity and orders same-time deliveries
by immutable audit sequence. Supplemental deliveries and shared-source dependants
are included. A failed refresh leaves a successful money command successful and its
assessment visibly pending/stale; retrying the same confirmation repairs it without
reallocating. Rolled-back commands discard their pending refresh. Reads do not append
comparison or audit events.

The financial rules remain unchanged: exact cents, supported basis/currency, uncertain
coverage, explicit ledger attribution, immutable source history, independent difference
review, and explicit Paid/Reconciled commands. There is no background worker. PS-stage
policy is supplied by the effective policy service (66). Assessment reads evaluate its
current effective version, including scheduled activation, without mutating the payment
ledger or Case stage. The response exposes all effective policy versions so downstream
views can invalidate cached assessments. Committed evidence refresh fingerprints also
include these versions. A missing PS Code is informational while no PS-stage policy is
configured and becomes actionable only at/after its configured required stage. Historical
reconciliation evidence remains unchanged by policy publication.

Local validation uses PostgreSQL 17 in a disposable database, Python 3.12, Node 22 and
pnpm 10. Coverage includes 180 distinct backend regressions (with corrected reruns),
475 frontend tests, frontend typecheck, backend Pyright and Ruff. Dedicated new cases
exercise shared-source propagation, matching views, exact 0.01 differences, read-only
GETs, rollback, stale calculation, refresh failure/retry and concurrent refresh.
CI and independent acceptance must still pass on the published head. The baseline
browser helper also now waits for lifecycle evidence instead of skipping confirmation
when its asynchronous controls have not loaded.

## Policy integration follow-up — 9 November 2026

The payment assessment now consumes `review_policy.governance.evaluate_ps_code` and
`effective_versions` using the request's server clock. The response adds
`policy_versions` (`review`, `late_payment`, `ps_code`); PS Code absence stays
informational while no policy is configured and is actionable only at/after the configured
stage. Immediate and scheduled publication are reflected on the next assessment read;
reads do not create a reconciliation run, alter payment evidence, or move the Case.
Committed evidence refresh fingerprints include the effective policy-version set.

Focused verification on a disposable PostgreSQL 17 container: 47 assessment/policy
publication tests passed; `alembic upgrade head` and `alembic check` passed; Ruff format
and lint passed; Pyright reported 0 errors / 0 warnings. Full-suite CI, review of the
stacked MR, deployment and customer acceptance are still pending.
