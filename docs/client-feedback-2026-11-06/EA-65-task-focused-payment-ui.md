# EA-65 — Refactor payment details into a shorter task flow

Payment details expand comparison, allocation, completion and investigation together, exposing several required explanations even for normal payments.

- Owner: **the workflow developer** (`z0000005`)
- Reviewer: **the interface developer** (`z0000002`)
- Priority: P1
- Jira: EA-65
- Epic: EA-61
- Branch: `feat/EA-65-task-focused-payment-ui`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **Done — verified 10 November 2026**. MR !93 delivered Check allocation → Confirm allocation → Record payment → Mark as reconciled without invented routine explanations. Contextual PS editing, protected correction/reopen, stale-evidence guards and responsive loaded-content checks passed.

**Remaining:** Shared staff/client acceptance remains tracked by EA-69. Named teammate review checkboxes are preserved as recorded; this status does not invent an additional personal review.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

The implementation/AC checkboxes below record **local delivery**, not remote CI or reviewer approval. The completion audit maps each criterion to code and tests, identifies retained compatibility controls, and lists the remaining team gates.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Recompose the existing reconciliation/payment panels. Reuse their services and eligibility checks, replace redundant prompts and retire superseded controls after callers migrate.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [x] Recompose the existing reconciliation/payment panels. Reuse their services and eligibility checks, replace redundant prompts and retire superseded controls after callers migrate.
- [x] Show a compact exception summary and one next action first. Expand allocation, missing PS-code editing, difference handling or follow-up only when relevant.
- [x] Collapse matching fields, technical identifiers and full history into readable details; optional unknown fields must not become invented errors.
- [x] Replace attribution/group/comparison/completion narratives with evidence selection and structured confirmations from CF-03 / EA-64; investigations use action choices with conditional notes/contact.
- [x] Combine Save draft and Preview as Check allocation, and remove the manual comparison step after confirmed writes.
- [x] Keep current-evidence eligibility guards, clear errors and explicit lifecycle semantics. Port the demo evidence-revision refresh guard where applicable before modifying completion UI.

## Acceptance criteria

- [x] AC1: A sufficiently evidenced normal payment requires no routine exception-review action and no free-text reason.
- [x] AC2: Missing PS code is editable from its contextual action; resolved issues update the summary immediately.
- [x] AC3: The current six main command buttons from allocation to formal completion become at most four; navigation, field entry and checkboxes are counted separately.
- [x] AC4: Investigation/approval/reopen controls appear only for applicable actions and capabilities; mandatory exceptional notes remain explained.
- [x] AC5: Keyboard, small-screen and demonstration-viewport checks show readable amounts, differences and action states; stale evidence disables unsafe completion.
- [x] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- frontend/src/reconciliation/LiveReconciliation.tsx (panel composition; coordinate CF-02)
- frontend/src/reconciliation/AllocationPanel.tsx
- frontend/src/reconciliation/EvidencedCompletionPanel.tsx
- frontend/src/reconciliation/InvestigationPanel.tsx and investigation.ts
- frontend/src/reconciliation/FieldComparisonPanel.tsx
- frontend/src/cases/CasePayrollPanel.tsx and contextual PS-code editing

## Dependencies

- CF-01 / EA-62 assessment and CF-03 / EA-64 command contracts.
- CF-02 / EA-63 source selection must land before final composition integration.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Relevant component tests and real-browser happy/exception/stale-evidence flows. Record actual clicks and mandatory free-text fields, not an assumed time-saving percentage.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Historical handoff verification — 7 November 2026

This initial documentation-only milestone is retained for context. It is superseded by the implementation and completion-audit results in [the acceptance record](EA-65-acceptance.md).

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Historical core task flow — 7 November 2026

The Case opens with the shared payment assessment and four explicit tasks: Review evidence, Allocate or correct, Confirm completion, and Follow up or review. Switching tasks retains entered forms. The first team-wide payment source is no longer selected automatically: an explicit choice or exactly one evidenced allocation is required.

Review allocation saves the private draft and loads the authoritative group preview with one action. It waits for the refreshed source contract, stops if the source changes, and never confirms money automatically. Source-backed attribution is a visible choice; unsupported attribution still asks for evidence. Final-payment and completion notes are optional, while reopening has a separate required explanation. First-render evidence locks, unknown-outcome recovery and independent correction review remain.

Validation: 480 distinct frontend tests pass (including the four-test regression rerun for intentional selection/reopening changes), plus TypeScript. New checks exercise save-preview timing, source changes after save, optional completion notes, task-switch preservation and unrelated-source selection. Integrated real-browser acceptance is still pending; retain Draft until it passes and independent review is complete. This is the core payment slice; other import/cycle form changes remain tracked separately.

## Completion audit — 9 November 2026

The delivered payment slice includes !99's task presentation, the responsive Check allocation drawer, contextual PS-code editing, current-evidence locks and independent-review preservation. `1b01a3c` delivered the UI; `216667b` integrated main without a content change. The audit follow-up hides ineligible reopening controls, places the comparison retry in the secondary menu, preserves expanded evidence across refresh, and adds denied-reopening and real-browser stale-basis coverage.

- [x] All six implementation acceptance criteria checked against code and local evidence; see the criterion matrix in the acceptance record.
- [x] Frontend typecheck, 78 files / 488 unit and component tests, and production build passed.
- [x] All 16 browser scenarios passed: responsive normal/exception, real file/correction/review, expanded evidence retained on refresh and refreshed stale-basis locking. Commands and environment are in the acceptance record.
- [x] Required remote PostgreSQL / Node 22 CI confirmed on final source and main; see the 10 November integration record.
- [x] Blocking MR discussions resolved with evidence before the authorized merge.
- [ ] Additional assigned-reviewer sign-off is not asserted; preserve the named reviewer’s original activity and checkbox.
- [x] CF-02 composition locally exercised at the exact !93/!100 combined revision; see [the integration handoff](EA-65-100-integration.md) for the three-width payment journey, preserved assertions and results.
- [x] Final CF-02/CF-08 combined implementation verified, including responsive and identity checks.
- [ ] Any additional named CF-02 reviewer sign-off remains for that reviewer to record.

The dated audit’s CI/integration/merge blockers are resolved by the 10 November delivery. Unchecked personal-review entries do not claim a review that the named person did not record. They do not imply a missing local implementation of Settings & Policies, Imports-wide redesign or Payroll-wide redesign: those are outside !93's payment slice.

The prototype shared in !99 supersedes the old Figma/design wait. That wait no longer blocks this payment slice. Jira cleanup is tracked explicitly in the integration handoff until authenticated access confirms the corresponding server-side blocker has been removed.
