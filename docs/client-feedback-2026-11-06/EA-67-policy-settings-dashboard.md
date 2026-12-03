# EA-67 — Consolidate existing settings into the Admin dashboard

Review and delay settings sit under Accounts, PS-code rules are absent, and users cannot see a unified effective-policy or publication status.

- Owner: **the workflow developer** (`z0000005`)
- Reviewer: **the interface developer** (`z0000002`)
- Priority: P1
- Jira: EA-67
- Epic: EA-61
- Branch: `feat/EA-67-policy-settings-dashboard`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **In Progress — verified 10 November 2026**. MR !95 delivered the Settings dashboard, role-correct controls, frozen preview, confirmation, history, expiry/stale guards and retained results. Core AC1–AC3 and AC6 regression passed, including responsive integration.

**Remaining:** AC4 external-retention pending/failure UI and AC5 bulletin consumption/accessibility remain incomplete. !96 now supplies an initial API foundation, but these UI paths are not connected. Preserve the original reviewer trail.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Compose and refactor ReviewSettingsPanel and LatePaymentSettings into a coherent Admin entry. Reuse the current service contracts through adapters while CF-05 converges them; migrate the old entry points.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [x] Consolidate ReviewSettingsPanel and LatePaymentSettings through the shared live policy adapter; migrate the Accounts entry. Synthetic Phase 2 previews retain their original demonstration adapters.
- [x] Deliver one Settings & Policies entry with effective rules and read-only version history.
- [x] Only Admin can edit; authorised Operations users read effective rules/history. API capability checks remain authoritative.
- [x] Display old/new values, authoritative affected open-Case counts and effective time; confirm the exact CF-05 preview hash and original operation ID.
- [x] Distinguish scheduled and effective revisions; stale/expired previews require a new check and confirmation.
- [ ] Connect external-retention pending/failure/proof states when CF-07 publishes its real contract. Current UI explicitly reports unconnected verification and makes no retention claim.
- [ ] Read CF-07 immutable bulletin snapshots and linked corrections. !96 now supplies an initial evidence/bulletin API; dashboard consumption and real-provider acceptance remain pending.

## Acceptance criteria

- [x] AC1: Admin and read-only roles see the correct controls; direct-link access does not grant write capability.
- [x] AC2: PS-code, delay and difference-review settings display their effective version and complete semantics.
- [x] AC3: Preview matches the exact submitted change; edits invalidate the earlier confirmation and stale versions require re-review.
- [ ] AC4: Failed or pending retention is visible and never presented as successful activation.
- [ ] AC5: History and weekly bulletins remain readable, searchable and accessible; no edit/delete control is available for published history.
- [x] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; old live components delegate and retained legacy API boundaries are documented.

AC4 is pending the external-proof extension. AC5's immutable/searchable policy history is delivered; its weekly-bulletin part remains pending. Under Proposal v2 §6.6/§6.7 these do not prevent delivery of the core dashboard, but they are not completed assurances.

## Ownership and integration

- frontend/src/phase2/ReviewSettingsPanel.tsx and LatePaymentSettings.tsx
- frontend/src/phase2/contracts.ts and services.ts
- frontend/src/PrototypeApp.tsx navigation (coordinate CF-02)
- new policy dashboard/history/bulletin components and API types

## Dependencies

- CF-05 / EA-66 policy/read/impact contract; reuse current effective-policy adapters for initial consolidation. CF-07 / EA-68 gates the new bulletin/verification panels and governed activation, not the initial settings navigation.
- Schedule after CF-04 / EA-65 initial payment UI delivery for the same owner.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Role-specific component tests and real-backend browser checks for preview, confirmation, conflict, retention failure, effective history and internal bulletin access.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Historical handoff verification — 7 November 2026

This documentation-only initial milestone is superseded by the implementation record linked above.

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Completion audit — 9 November 2026

The audit starts from `d65bd47` and adds regression fixes for duplicate history pages, draft loss after a failed catalog read, and stale out-of-order catalog responses. Earlier values and drafts are retained but locked during read failure; a successful fresh read requires a new preview/acknowledgement even if the policy version number is unchanged. The implementation record maps the findings, reproduction evidence and final results.

- [x] Core AC1–AC3 and AC6 rechecked against current code and local tests.
- [x] Frontend typecheck, production build and all 77 files / 492 tests passed; final policy-focused regressions cover the same-version read guard.
- [x] All 13 distinct real-browser scenarios verified, including catalog-GET failure and recovery with no publication sent; the combined run and final focused-rerun evidence are distinguished in the implementation record.
- [ ] AC4 independent proof/retention UI and the weekly-bulletin part of AC5 remain unconnected; !96 is now a merged initial API foundation.
- [x] Required final-source and main CI passed; blocking discussions were resolved before merge.
- [x] CF-02 composition and CF-08 core integration verified in the final combined delivery.
- [ ] Additional named-reviewer approval is not asserted; retain the reviewer’s original trail.

These unchecked items prevent a claim that every original assurance or every MR acceptance gate is complete. They do not justify inventing a retention provider or replacing the existing backend policy contracts.
