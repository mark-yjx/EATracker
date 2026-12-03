# EA-65 — Payment UI acceptance, 9 November 2026

**Delivery update — 10 November 2026:** the final combined implementation is merged into `main` `e5a00859`; CI #3263072 and deployment #6322497 passed. See verified integration and rollout record. Earlier pending CI/merge/deployment statements below are historical. Personal reviewer sign-offs are preserved as recorded. Staff/client acceptance, shared legacy-write cutover and the unfinished governance extension remain open.

Implementation follows !99's approved `ui-redesign/prototype.html` and handoff. This follow-up starts at !93 revision `43f0f69`; dependency assessment/command changes already present on that branch are retained. Implementation commit: `1b01a3c`; main integration: `216667b` (no content change). No backend, schema or monetary calculation changes are introduced by these UI follow-ups.

## Completion audit

**Development and local acceptance are complete; merge/release acceptance is not yet confirmed.** The checked boxes in the assignment brief mean implemented and locally evidenced, not that GitLab CI, CF-08 or the assigned reviewer has approved the MR.

| Criterion | Implementation and evidence | Local status |
| --- | --- | --- |
| AC1: normal payment needs no exception review or narrative | `AllocationPanel`, `EvidencedCompletionPanel`; the matching browser cases leave all narrative fields blank and reach Reconciled | Passed |
| AC2: contextual PS-code entry updates the summary | `CaseDetailsPage` reuses its existing editor and saves through the existing API; the 1280 matching browser case checks focus, persisted value and removal of the prompt | Passed |
| AC3: at most four main commands | Check allocation, Confirm allocation, Record payment, Mark as reconciled; all three matching viewport cases use this path | Passed |
| AC4: applicable investigation/review/reopen controls | `LiveReconciliation`, `InvestigationPanel`, `ProposalReviewPanel`, `EvidencedCompletionPanel`; real independent-review/self-review tests and conditional-reopening component regressions | Passed |
| AC5: keyboard, responsive and stale-evidence guards | Six normal/problem viewport cases check modal cancellation, focus trap/return and overflow; the stale-basis browser case proves a previously enabled completion becomes disabled after saved inputs change and a fresh read | Passed |
| AC6: preserved records, invariants and compatibility | Existing saved-draft/proposal fixtures, original-operation recovery, real upload/correction/reopening/reviewer flow, existing Case/source routes; before/after table and rollback below | Passed locally; cross-branch integration still requires sign-off |

The stale-basis browser check deliberately refreshes the authoritative read after another operator changes hours. It does not claim live cross-client push updates. Separate component tests cover the first render of a changed evidence revision, including a change without an incremented Case version.

### Remaining gates

- **Required remote CI:** unknown. The read-only audit could fetch !93's Git commit (`216667b` at audit start), but GitLab API requests returned MR 404 and notes/discussions 401 without an authenticated HTTPS session. These responses do not establish that the MR is missing or that checks passed.
- **Unresolved discussions and assigned review:** unknown/unconfirmed; the interface developer's independent approval is not replaced by the author's test runs.
- **CF-02/CF-08 integration:** source-list/deep-link behaviour is tested against this branch's current contracts. Final composition with the latest CF-02 work and CF-08 independent integrated acceptance remain team gates; their completion is not inferred from these tests.
- **Deployment/client acceptance:** not performed or claimed. Keep Draft until the required CI and independent review are confirmed.

Settings/governed activation/bulletins belong to !95 and its dependencies. No PS-code mandatory stage, financial threshold or retention decision is fabricated to close this payment task.

### Audit corrections

The completion audit found and corrected three implementation gaps:

1. The backend always includes a `reopen` object, so reopening now appears only when both current eligibility and the command endpoint exist. Two regressions explicitly cover denied eligibility and a missing command endpoint.
2. Re-run comparison now lives inside the More allocation actions menu. Comparison remains a supported retry/legacy operation, not a required normal-flow step.
3. A loading-to-ready transition could close an evidence disclosure that the operator had opened. Its open state now survives refresh; both the task-preservation component test and the existing real investigation browser journey verify it. Error/unavailable responses still expose the comparison state instead of enabling financial actions.

## Before and after

| Existing path | Delivered path | Preserved protection |
| --- | --- | --- |
| Save draft → Preview → Confirm → Compare → Record payment → Complete | Check allocation → Confirm allocation → Record payment → Mark as reconciled | Save still persists a private version before authoritative preview. Confirmation remains explicit and atomic. Comparisons refresh on confirmed writes. |
| Routine attribution, group, comparison and completion narratives | A source-backed attribution choice and evidence selection; optional notes | Source attribution is offered/defaulted only when the backend establishes the link. Unsupported attribution and corrections retain required explanations. |
| Comparison fields expanded together | Problems visible; passed checks and retained accepted amounts available in details | Unknown fields remain unknown, accepted differences retain their exact amounts, and stale verification remains visible. |
| Inline preview with surrounding editing controls | Modal Check allocation drawer; full-screen phone sheet | Full source/group impact, every affected Case, one acknowledgement, server eligibility and version guards. Escape/cancel never allocates money. |
| Missing PS code requires finding the detail editor | Add PS code opens and focuses the existing field editor | Existing Case save/version/permission rules; summary refreshes after save. No mandatory-stage policy is invented. |
| All follow-up controls presented even with no exception | Clear assessment becomes a check row; follow-up history remains readable | Current pending review/exception workflows and independent reviewer checks remain. |

The normal path has **4 main command clicks and 0 required narrative fields**, verified through real HTTP at all three widths. Source selection, line entry, evidence/acknowledgement checkboxes, task navigation and the explicit preview-cancellation regression are counted separately. Save/load/refresh/retry remain secondary compatibility actions; they are not additional required steps.

## Design and integration

- 1280: task navigation beside the active payment task; 768: task buttons above it; 375: task buttons interleaved with the active content as an accordion. Forms stay mounted across task changes.
- Drawer difference uses server-supplied expected/allocated/variance values, a 40 px money figure and the next task. Matching amounts use the shared `CheckRow` component; unknown differences never become zero.
- Long source references and versions move under Technical details. Notes and supplementary actions use progressive disclosure. Context help supports hover, keyboard focus, tap and Escape.
- Modal focus is trapped and restored to the initiating control, including after asynchronous save temporarily disables it. Phone primary actions and help/confirmation targets have at least 44 px height.
- The existing full group-impact table is intentionally retained for multi-Case correction review, rather than substituting the prototype's smaller illustrative list. It becomes labelled cards on phones.
- CF-02 owns the global shell, Case tabs and bottom navigation; this task changes only payment composition and the existing PS-code edit callback. Its real source-list/deep-link path is exercised by the financial acceptance test. !95 settings work is unchanged.

## Verification

Environment: Windows, installed Chrome, pnpm 10.34.3, Node 24.16.0, Python 3.13.15. The application runs against a disposable migrated SQLite database containing only synthetic seed/import data. Browser business responses are not intercepted. This is **not PostgreSQL/Node 22 CI parity**.

- `corepack pnpm typecheck`: passed.
- `corepack pnpm exec vitest run --reporter=dot`: **78 files, 488 tests passed** in the completion audit (486 at initial delivery).
- `corepack pnpm build`: passed; the existing large-bundle warning remains.
- Real-browser scope: `task-focused-payment.spec.ts`, `phase3-acceptance-financial.spec.ts`, `reconciliation-live.spec.ts`, `resolution-review.spec.ts`, `sprint1-demo.spec.ts`. Initial delivery: **15 passed**. Final completion-audit combined run: **16 passed**, including the new real stale-basis scenario and the corrected evidence-disclosure regression.
- Six new responsive cases cover matching and difference states at 1280, 768 and 375; explicit source choice, zero narrative entry, save/preview/confirm, cancellation, focus trap/return, PS-code edit, Paid/Reconciled transitions and blocked ordinary-stage bypass. Difference cases retain the difference and cannot complete without review.
- Existing financial coverage includes real file upload, retained evidence, reopening, protected allocation correction and an independent Supervisor. Existing component regressions retain exact cents, currency/basis, partial/shared allocations, archived affected Cases, stale source/evidence first-frame locks and recovery using the original operation ID.
- The additional real-browser stale-basis check starts with Paid and an enabled completion command, changes saved approved hours through the real API, refreshes the read, verifies the blocker and disabled completion, and confirms the Case remains Paid.

Final local result: **no remaining failures in the executed scope**. Typecheck and production build passed after the audit fixes. The complete 488-test suite passed; the final disclosure correction also passed all 9 `LiveReconciliation` tests and the combined 16-browser run. This is not a report that the entire remote pipeline or every Phase 3 release test has run locally.

The test commands use the repository's standard test/build scripts. The local browser launcher selects installed Chrome and starts Vite preview against the synthetic backend; CI should run its standard PostgreSQL browser/release jobs. Full CI, reviewer approval, deployment and client acceptance are not claimed here.

Exact audit commands (working directory `frontend`):

```text
corepack pnpm typecheck
corepack pnpm exec vitest run --reporter=dot
corepack pnpm build
.\node_modules\.bin\playwright.cmd test --config ../../playwright-payment65.config.cjs task-focused-payment.spec.ts phase3-acceptance-financial.spec.ts reconciliation-live.spec.ts resolution-review.spec.ts sprint1-demo.spec.ts
```

The last command uses a workspace-local launcher, not a committed production dependency: `channel: chrome`, one worker, `baseURL: http://127.0.0.1:4173`, Vite preview and a separately started, seeded synthetic backend on port 8000. The ordinary synthetic Operations credentials are supplied through the existing test seed/environment. For CI, use the repository's regular browser configuration for the non-Phase-3 specs and `playwright.phase3.config.ts` for `phase3-acceptance-financial.spec.ts`, with its explicit disposable-environment guard. Do not point these tests at a client deployment.

Retained drawer screenshots: 1280 matching, 1280 problem, 768 matching, 768 problem, 375 matching, 375 problem.

## Pipeline regression follow-up — 9 November 2026

The reported browser-integration failure and five Phase 3 failures per viewport were reproduced against PostgreSQL 17.5. The calendar/handover scenario still expected amounts to be expanded by default. It now waits for the loaded comparison and explicitly opens `Amounts, source evidence and history` before checking the retained one-cent difference. The allocation helper previously treated the early-rendered tools menu as proof that the authoritative workspace had loaded; it could skip the required stale-basis review and then attempt to edit a correctly locked draft. It now waits for the allocation form before the existing explicit basis-review decision.

No production financial code, independent-review rule, amount assertion or stale-source lock was changed. No retries or sleeps were added.

- TypeScript check: passed.
- Focused rerun of the five reported release scenarios on both viewports: **10 passed**.
- Complete Phase 3 release suite: **18 desktop Sydney + 18 mobile Shanghai passed**. The calendar/handover integration scenario also passed in the same run: **37 passed, no skips or failures**.
- Local command: `playwright test --config ../../playwright-mr93-ci.config.cjs`, with `PHASE3_USER=ci-e2e-ops`, the synthetic seed password, one worker and no retries. The workspace-only launcher selects installed Chrome and runs the repository's complete `phase3-acceptance*.spec.ts` set plus `client-feedback.spec.ts` against a separately seeded Phase 3 API and isolated PostgreSQL database.
- Environment: Windows, PostgreSQL 17.5, Python 3.13.15, Node 24.16.0. This supersedes the earlier SQLite-only limitation for this executed scope; it does not establish Linux/Node 22 remote CI success. Remote pipeline status and independent approval remain pending.

## Compatibility and rollback

Combined UI follow-up: [!93 / !100 integration handoff for the integration maintainer's EA-69 acceptance](EA-65-100-integration.md) records the exact tested combined implementation, preserved conflict assertions and three-width screenshots. the interface developer's merge already contains `934f234`; the handoff does not replace his branch or claim independent acceptance. The old design wait is superseded by the prototype shared in !99.

Existing adapters, endpoints, saved private drafts, operation IDs, fixed proposals, Case deep links and source-selection parameters are retained. Secondary actions remain available in the menu for existing callers and recovery; browser helpers now open those controls visibly and confirm through the actual modal. There is one allocation implementation, not a parallel engine.

This follow-up has no migrations or persisted-format changes. Reverting its frontend commit restores the previous presentation while retaining saved server records and the CF-01/CF-03 dependency contracts. Keep !93 **Draft** until the remote required checks and independent review complete. The exact implementation revision is the commit containing this record (and any subsequent documented integration-only merge).

### Retained secondary controls

| Control | Why it remains | Migration/removal boundary |
| --- | --- | --- |
| Save / Load private draft | Explicit durable persistence and restoration without confirming money | Supported secondary feature, not a duplicate routine path |
| Preview saved draft / Refresh source | Inspect an existing draft or recover from stale evidence without changing allocations | Supported secondary/recovery feature |
| Re-run comparison | Retry failed verification and preserve older deep-link/API callers | Keep in the menu; remove only if the contract owner explicitly retires retries and all callers migrate |
| Legacy response without an assessment | Existing adapter compatibility using the same panels and eligibility rules | Recheck with CF-01/CF-02 when all deployed readers guarantee the assessment contract |

No frontend duplicate payment engine or schema migration is introduced. Historical notes in the assignment brief refer to the original 7 November milestone and are superseded by this audit.
