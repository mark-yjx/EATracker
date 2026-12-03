# EA-69 — Regression-test the payment refactor and governance extension

The new client workflow needs independent acceptance across UI, API, PostgreSQL and external evidence; a planning MR or mocked check cannot establish delivery.

- Owner: **the integration maintainer** (`z0000006`)
- Reviewer: **the access maintainer** (`z0000003`)
- Priority: P1
- Jira: EA-69
- Epic: EA-61
- Branch: `test/EA-69-client-feedback-acceptance`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **In Progress — verified 10 November 2026**. MR !97 integrated every final source, including !101 payment-selection identity isolation. Combined local checks passed: 159 PostgreSQL/Moto, 514 frontend, 37 real-backend browser and 30 deployment tests; main strict Phase 3 A01–A30 passed 103 tests. CI, isolated CD and the shared deployment are verified.

**Remaining:** Actual six shared staff accounts, separate logins/role isolation, the project coordinator access, a named account-provisioning operator and client trial/acceptance remain unverified. Six local synthetic identities are not staff delivery. Governance assurance remains limited by 66/67/68. The !101 EA-82 label is not a verified Jira mapping; its original MR !82 P2 fix is recorded here as integrated regression evidence.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Reuse existing payment and acceptance fixtures to establish the baseline, then prove the intended changes and unchanged invariants. Report core-refactor acceptance and governance-extension acceptance separately.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [x] Reuse existing payment and acceptance fixtures to establish the baseline, then prove the intended changes and unchanged invariants. Report core-refactor acceptance and governance-extension acceptance separately.
- [x] Prepare synthetic scenarios for normal, missing, mismatched, PS-code-missing, delayed, unlinked, partially covered, stale and shared-source payments.
- [x] Verify exception defaults/counts/context, zero routine free-text explanations and the stated four-command allocation-to-completion path; record actual actions and viewport.
- [ ] Exercise role bypass, concurrency, retries, audit failure rollback, history mutation, proof substitution, stale confirmation and retention/publication failures with real PostgreSQL where required.
- [ ] Check weekly no-change reports, immutable corrections, same-version UI/API decisions, and historical policy-version retention.
- [x] Maintain requirement-to-test evidence tied to exact integrated commits. Reuse useful existing acceptance fixtures; report pre-existing open acceptance work separately.
- [ ] Prepare a hands-on client trial script and record observed feedback when a trial actually occurs. Client availability and acceptance are not pre-confirmed.
- [ ] Publish two explicit acceptance results: core payment/settings refactor and added governance assurance. The core may be accepted against current effective policies; do not claim the full Epic complete while requested governance remains incomplete.

## Acceptance criteria

These checks record automated core regression and explicit evidence gates, not completed staff/client or real governance acceptance. Broad signature/retention/publication and client-trial work remains unchecked above.

- [x] AC1: Every CF-01 through CF-07 acceptance criterion has an executable check or an explicit evidence/deployment gate.
- [x] AC2: Normal and unknown evidence states are distinguished; accepted differences do not hide other blockers; unrelated sources are never preselected.
- [x] AC3: Measured UI actions and mandatory fields meet the agreed targets on the real application.
- [x] AC4: Direct API privilege bypass and PostgreSQL mutation/concurrency cases fail safely; external proof tests accurately distinguish real and mock storage.
- [x] AC5: The evidence report separates unit/local/CI/deployed/client results and leaves unrun checks unchecked.
- [x] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- frontend/e2e/** client-feedback acceptance
- backend/tests/* cross-module PostgreSQL/security acceptance
- synthetic fixtures and reproducible acceptance scripts
- docs/client-feedback-2026-11-06/acceptance evidence after implementation

## Dependencies

- Baseline/regression fixtures start immediately. Core-flow acceptance integrates CF-01 / EA-62 through CF-04 / EA-65 with current policy adapters; settings consolidation adds CF-05 / EA-66/CF-06 / EA-67. Governance acceptance additionally requires the CF-05 / EA-66/CF-07 / EA-68 proofs and CF-06 / EA-67 verification/publication UI.
- Coordinate existing open acceptance MRs !50, !66, !74 and !77 to reuse relevant work without overwriting their scope.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Run real UI/API/PostgreSQL integration, independently inspect retention proof where deployed, and retain exact commits, commands, screenshots, failures and remaining gates.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Initial handoff verification (historical)

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Staff E2E preparation and core regression — 7 November 2026

the project coordinator's request is represented by six separate identities: `staff-e2e-supervisor-1` and `-2` have Operations plus case_supervisor; `staff-e2e-operations-1` through `-4` have Operations only. No account-admin capability is added. `python -m scripts.prepare_staff_e2e_accounts --team-name '<existing synthetic demo team>'` previews the matrix. On the selected development demo environment, the operator can add `--create` and enter each new password through hidden terminal input. Existing users, passwords, activation state and permissions are not reset; a team/capability mismatch aborts. No credentials are stored in this document.

The merged shared deployment is verified and a temporary public preview is recorded in the final-delivery report. The actual staff trial entry/owner still requires confirmation. The tool is prepared and its eight account/seed regression tests pass; this does not mean real staff accounts have been provisioned or distributed. Do not use the isolated `ci-e2e-*` browser-test identities as staff credentials.

The integrated backend run covered 1,203 tests: 1,184 passed initially, six changed-semantics assertions were repaired and all six passed on focused rerun, and 13 were skipped for their explicit environment requirements (checkpoint fixture, SQLite-specific precision, separate release gate). The assertions still enforce unknown/stale evidence, independently approved differences, whole-group rollback and unchanged Case history. The two new staff-tool tests were then run alongside the six existing demo-account tests (8/8).

the client representative's correction is an interaction-design requirement: do not make operators compose prompts. The core UI uses a clear assessment, explicit task choices, structured source attribution and save-then-preview, with mandatory explanations reserved for corrections, reopening and exceptional handling. Integrated browser evidence and current pipeline results must be appended before claiming delivery.
