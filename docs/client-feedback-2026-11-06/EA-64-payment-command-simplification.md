# EA-64 — Refactor payment commands to remove redundant input

Routine allocation, comparison and completion require repeated free-text reasons in both UI and backend contracts; import context is repeatedly entered.

- Owner: **the case maintainer** (`z0000004`)
- Reviewer: **the rules maintainer** (`z0000007`)
- Priority: P1
- Jira: EA-64
- Epic: EA-61
- Branch: `feat/EA-64-payment-command-simplification`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **In Progress — verified 10 November 2026**. MR !92 delivered optional routine notes, structured attribution, save-then-preview, retained-ledger correction checks and compatible receipts. Core AC1–AC4 and associated regression checks passed.

**Remaining:** Reusable confirmed import-context expansion (AC5) and payroll-cycle input/reason changes remain unimplemented. Complete their migration/regression evidence before closing the whole task.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Refactor the current allocation draft/preview/confirm, comparison, completion and payroll-cycle contracts. Keep the existing transaction/state machine; consolidate orchestration and redundant reason inputs.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [ ] Refactor the current allocation draft/preview/confirm, comparison, completion and payroll-cycle contracts. Keep the existing transaction/state machine; consolidate orchestration and redundant reason inputs.
- [x] Introduce structured reason/action codes and evidence links for routine operations; optional comments replace redundant narrative. Keep exceptional correction, reopening, rejection and other-reason explanations conditional and explicit.
- [x] Allow one UI action to durably save then preview a draft. Keep authoritative preview, explicit confirmation, exact money/balance, version guards, idempotency and group atomicity.
- [x] Call CF-01 / EA-62 automatic assessment after relevant successful writes; no manual comparison reason is required for routine refresh.
- [x] Preserve evidenced payment confirmation and completion conditions. Reuse existing evidence references; never fabricate a human-review assertion or attachment ID.
- [ ] Extend existing payment-file detection and previous-source prefill with reusable confirmed context. Missing amount basis, currency or coverage remains explicit; do not default an incomplete source to complete.
- [ ] Remove the initial payroll-cycle narrative requirement; changing an existing cycle uses a reason code and conditional comment.

## Acceptance criteria

AC1–AC4 are verified for the merged core commands. AC5 and the broader import/payroll portion of AC6 remain open; the completed core regression does not close those later slices.

- [x] AC1: Routine allocation/comparison/completion has no required free-text explanation when structured evidence suffices; frontend and backend validation agree.
- [x] AC2: A draft-plus-preview command never reserves or moves money; only explicit confirmation does.
- [x] AC3: Concurrent edits, retries, unknown outcomes and shared-payment corrections retain current guards and independent-review rules.
- [x] AC4: Changing existing allocation or reopening requires the relevant structured reason and conditional explanation.
- [ ] AC5: Known import metadata is reused, while unknown/partial coverage and unmatched identity remain visible.
- [ ] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- backend/app/modules/allocations/contracts.py
- backend/app/modules/payments/workflow.py and schemas.py (coordinate CF-01)
- backend/app/modules/cases/financial.py
- backend/app/modules/payroll/schemas.py and service.py
- backend/app/modules/payment_intake/** and related import contracts

## Dependencies

- CF-01 / EA-62 assessment refresh interface.
- CF-04 / EA-65 consumes command contracts; CF-02 / EA-63 owns workspace entry points.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Focused API/schema tests plus real PostgreSQL retry, conflict and atomic shared-allocation tests. Verify compatibility with existing saved evidence and history.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Historical initial handoff verification

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Implemented core command slice — 7 November 2026

Stacked on EA-62 and the verified Demo baseline. Routine allocation accepts an explicit action code and a source-identifier choice; the server derives attributable text only when typed source identity and the existing attribution checks corroborate the selected Case. Unsupported attribution still requires supporting evidence. Changes/removal of existing amounts or attribution require an explanation. Saved drafts, authoritative preview and explicit group confirmation remain separate durable operations; the shorter UI orchestration belongs to EA-65.

Routine comparison, final-payment recording and reconciliation completion accept an optional note. Factual server descriptions retain the action and selected evidence without inventing a human review statement. Final-payment evidence, completion eligibility, independent correction review, reopen reasons, operation receipts and old-client payload compatibility remain enforced. No data migration or new financial engine is introduced.

Validation: 46 distinct PostgreSQL command/workflow/lifecycle tests pass, including five new routine-choice tests and a corrected three-test rerun for intentional automatic-refresh semantics. Backend Pyright and frontend TypeScript pass. The new current assessments still block completion for partial coverage, unallocated evidence and changed money. Import-context expansion and payroll-cycle input changes remain a later slice; this MR does not claim those checklist items complete.
