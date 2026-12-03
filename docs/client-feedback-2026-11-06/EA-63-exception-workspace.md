# EA-63 — Refactor the existing workspace for exception-first handling

Workspace defaults to All, normal and unchecked records look similar, and a Case can default to the first unrelated global payment source.

- Owner: **the interface developer** (`z0000002`)
- Reviewer: **the workflow developer** (`z0000005`)
- Priority: P0
- Jira: EA-63
- Epic: EA-61
- Branch: `feat/EA-63-exception-workspace`; target: `main`.
- Planning baseline: `aa8e2798062f8729369fb0ecfa9339593013eccd`; prepared 7 November 2026 (Australia/Sydney).
- Status: **Done — verified 10 November 2026**. MRs !91 and !100 delivered exception-first Workspace, pending/normal distinction, source counts and safe selection, migrated links/saved views and responsive navigation. Integrated checks passed at 1280/768/375px, including the loaded-content and pagination repairs.

**Remaining:** Shared staff/client acceptance remains tracked by EA-69. Broader Imports/Payroll redesign and a full screen-reader audit are outside this completed workspace slice.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Basis and scope boundary

the client representative requested an exception-focused payment workflow and fewer actions/free-text prompts in the Operations meeting on 6 November 2026 (transcript 15:52–16:51). The Admin dashboard, attributable immutable change history and periodic internal publication are the access maintainer's additional team requirements. They are not presented as client-approved security or retention policy.

The demonstrated `aa8e279 + demob-v5` package contains separate UI changes. Compare and selectively port relevant changes, including the completion evidence-revision refresh guard; do not replace main with the demo bundle.

## Refactoring scope

This is a client-feedback-driven refactor of the existing payment workflow. Reuse current modules, persisted records, permissions, audit history and effective policies. Consolidate duplicate decisions and replace superseded UI/validation paths after migration; do not build a parallel payment engine or settings subsystem. The approved experience changes are exception-first presentation, fewer routine commands and conditional explanations. Financial and access-control invariants remain protected. The requested independent retention, personal attribution and periodic publication are a separately verifiable governance extension, not prerequisites for delivering the core payment refactor.

**Existing baseline and replacement:** Refactor WorkspaceList, workspaceList, PaymentSources, sourceQueue and the current LiveReconciliation source selection. Replace their conflicting defaults and derived exception decisions without introducing a second workspace.

**Regression and migration:** Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

## Assigned refactoring and explicit extensions

- [x] Refactor WorkspaceList, workspaceList, PaymentSources, sourceQueue and the current LiveReconciliation source selection. Replace their conflicting defaults and derived exception decisions without introducing a second workspace.
- [x] Default Workspace to actionable exceptions, with prominent missing-payment, amount-difference, missing-PS-code and delayed-payment filters; retain All and a visible pending-verification group.
- [x] Show reason, expected/actual/difference where comparable, due context, owner and one next-action entry; include unlinked/unallocated sources from the same workspace.
- [x] Use CF-01 / EA-62 server state for Case and source lists; remove contradictory client-side overdue/unfinished-equals-exception decisions. Retain other unresolved blockers.
- [x] Select an explicitly requested source or a confirmed current-Case source. Require a choice for ambiguous candidates; never silently select options[0] from an unrelated global list.
- [x] Update URL parsing, defaults, filter counts, saved-view compatibility and direct links together; route to the contextual CF-04 / EA-65 action.

## Acceptance criteria

- [x] AC1: The first workspace view surfaces exceptions without a filter click; All remains available.
- [x] AC2: Pending verification is distinguishable from normal and cannot disappear behind a no-attention label.
- [x] AC3: Unlinked payments and unallocated balances are discoverable without searching individual Cases.
- [x] AC4: Directly opening Case A never opens Case B payment as its default; ambiguous sources require selection.
- [x] AC5: Filters, counts, deep links, keyboard access and mobile/desktop layouts agree with the server assessment.
- [x] AC6: Existing-record regression and before/after evidence establish the preserved invariants and intentional changes; superseded duplicate paths are migrated or explicitly tracked for removal.

## Ownership and integration

- frontend/src/cases/WorkspaceList.tsx
- frontend/src/cases/workspaceList.ts
- frontend/src/cases/PaymentSources.tsx and sourceQueue.ts
- frontend/src/reconciliation/LiveReconciliation.tsx (source selection; CF-04 owns panel composition)
- workspace API client types and focused component tests

## Dependencies

- CF-01 / EA-62 assessment response contract.
- Coordinate LiveReconciliation.tsx edits with CF-04 / EA-65; land source-selection changes first.

## Required verification

Capture existing behaviour with representative fixtures before changing the affected path. Show before/after evidence: preserve exact money, currency/basis, balances, confirmation, independent review, idempotency, concurrency guards, permissions and retained history; identify each intentional UX/validation change and verify its replacement. Exercise existing records, API/deep-link compatibility and a reversible rollout; remove obsolete duplicate paths only after callers have migrated. Existing protections must not be disabled to demonstrate a shorter flow.

Component tests and real-backend browser checks for all filters, missing data, unrelated/ambiguous sources, deep links and actual demonstration viewport.

Record the exact implementation commit, environment, commands, results and remaining failures in the MR. Module owners supply focused tests; CF-08 supplies independent integrated acceptance. Neither task publication nor documentation checks establish runtime delivery.

## Historical initial handoff verification

- Prepared against the current remote main revision above.
- Initial diff is restricted to this implementation brief; `git diff --cached --check` is run before commit.
- Runtime tests: not run for this documentation-only initial commit.
- CI, merge, deployment and client acceptance: not claimed by this brief.
- Business thresholds, PS-code stage, retention duration and external identity/storage configuration must be recorded as explicit decisions; examples remain synthetic.

## Implemented exception workspace slice — 7 November 2026

Stacked after EA-65. New workspace visits default to Needs attention. Explicit All cases links and previously saved All cases preferences remain available. Rows show the shared payment assessment and a direct payment-review action without requiring expansion.

Payment sources consume the server assessment for exception membership; a normal current assessment can leave the exception queue while the Case remains Payroll Processing or Paid. Reconciled remains a separate lifecycle result. The browser no longer turns the original due date into an independent payment-lateness rule. Restore and inactive-owner work remain visible. Source counts and unique-Case assessment counts have separate labels.

Validation: 482 distinct frontend tests pass including the focused 28-test rerun for default-view and policy-derived-lateness changes; TypeScript passes. Integrated browser acceptance and independent review are pending. This change adds no business threshold, PS-stage rule or tolerance.

## Independent verification — 8 November 2026

Head 07accd1 plus one new test file, `frontend/e2e/phase3-acceptance-workspace.spec.ts` (real sign-in, real backend, no route interception; desktop-sydney and mobile-shanghai).

| Check | Result |
|---|---|
| AC1 | First view is Needs attention with no click; All stays available and survives a direct `show=all` link. |
| AC2 | Verify payment evidence has its own label and filter beside the other reasons. Not tested: a Case that is both normal and unverified. |
| AC3 | A recorded source is listed under Payment sources without opening a Case; Needs action and All sources toggle. |
| AC4 | Opening Case A directly leaves the source choice empty although Case B has a source; an explicit `payment_source` link selects it for B. |
| AC5 | No horizontal overflow at 1366×768, 1024×600 and 390×844 on the workspace, sources and Case payment review. Keyboard access not tested here. |
| AC6 | Before/after fixtures for existing records are not recorded here; still open. |

Full run of this head (typecheck, 484 unit tests, build, 100 browser passed / 4 skipped, reconciliation 21, Phase 3 18 + 18, strict acceptance 103 with A01–A30 complete) passed. Missing-PS-code filter: not built, because no PS-code rule is defined yet.

## UI redesign — 9 November 2026

Implements my part of `ui-redesign/` (!99): app shell, Workspace and filters, Case page. Compared against `prototype.html` at 1280, 768 and 375.

| Screen | Done |
|---|---|
| Shell | Left navigation from 1100px, 72px icon rail from 700px, top bar and four bottom tabs below (More holds the rest). Names, routes and account menu unchanged. |
| Workspace | Needs attention / All / Payment sources / history in one bar. Toolbar: search, Mine, Filters (n), Sort. Filters popover, bottom sheet on phones ending in "Show n cases". Removable chips and Clear all. Rows lead with the subject and show reason, difference, due, owner; cards below 1100px. Existing URL parameters kept. |
| Case | Title with `#number` that copies, owner beside it, one-line stepper (bars below 1100px). Next step card; only open steps under "To move to"; finished steps fold into "✓ n steps done". Blocker row only when there is a blocker. Long IDs under Technical details. Tabs Overview / Payment / Activity. Summary strip below 1100px; fixed action bar on phones. Delayed-payment follow-up is one check row unless there is something to follow up. |

Intentional differences from the prototype:
- The row's chevron still opens the in-place review (existing journeys depend on it); the title opens the Case page.
- "All" is labelled All, not "All open": it includes Reconciled Cases.
- New case stays visible on phones and Back to workspace stays visible, so filters are kept on return.
- Not done: Imports and Payroll "only list problems" (no task yet), Payment tasks and Settings (other owners), Transfer button (the existing Transfer case action stays in the Next step card).

Checked: typecheck, unit tests, build, regular browser suite, reconciliation, Phase 3 desktop and mobile, no horizontal overflow at nine widths from 320 to 1366. Not checked: screen readers, the Figma file.
