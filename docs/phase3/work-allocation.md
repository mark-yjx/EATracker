# Phase 3 work allocation

The 30 October client review exposed gaps between uploaded payment evidence, reconciliation and the visible case workflow. The six packages below preserve the existing team workstreams while delivering [R01–R34 and A01–A30](requirements.md). They extend the previous shared-permissions/email, payment-policy/reporting, case/import, detail/configuration, Workspace/intake and acceptance ownership respectively.

Preparation baseline: `5bdc75049f56eed591caa49da823d2487431d1ac`. All six Draft MRs target `main` on independent branches. Package 01 is the first implementation; packages 02–06 initially carry task briefs only and do not claim their listed features are complete. No new Jira task is asserted; the repository task briefs are the current assignment record.

## Owners and dependency order

| Package | Owner / reviewer | Scope | Branch | Required packages |
|---|---|---|---|---|
| [01](tasks/01.md) · !78 | the access maintainer (`z0000003`) / the case maintainer (`z0000004`) | Shared permissions, allocation storage contracts, email field extraction and integration | `feat/phase3-01-intake-foundations` | None |
| [02](tasks/02.md) · !79 | the rules maintainer (`z0000007`) / the case maintainer (`z0000004`) | Payment matching, allocation/review business services, review configuration and Insights backend | `feat/phase3-02-reconciliation` | 01 |
| [03](tasks/03.md) · !80 | the case maintainer (`z0000004`) / the rules maintainer (`z0000007`) | Case lifecycle, Archive/Restore, payment-evidence imports, identity and late-payment work | `feat/phase3-03-case-lifecycle-imports` | 01 |
| [04](tasks/04.md) · !81 | the workflow developer (`z0000005`) / the interface developer (`z0000002`) | Case detail differences, allocation/review panels, configuration and date UI | `feat/phase3-04-reconciliation-ui` | 01, 02, 03 |
| [05](tasks/05.md) · !82 | the interface developer (`z0000002`) / the workflow developer (`z0000005`) | Workspace/payment-source queues, email/import entry points and archive/history UI | `feat/phase3-05-workspace-intake-ui` | 01, 02, 03, 04 |
| [06](tasks/06.md) · !83 | the integration maintainer (`z0000006`) / the rules maintainer (`z0000007`) | Synthetic data, PostgreSQL concurrency/integrity and end-to-end acceptance | `test/phase3-06-acceptance` | 01, 02, 03, 04, 05 |

02 and 03 can develop their separate modules in parallel after consuming the shared 01 contract. Their collaboration is through payment-impact/completion and normalized-import contracts, not competing edits to the allocation store. 04 and 05 can prepare typed UI/fixtures early; live acceptance waits for the real 02/03 APIs. 06 prepares scenario fixtures immediately and runs the integrated suite once the feature branches are available. A passing foundation test is not the integrated acceptance result.

The target of every MR remains `main`; dependencies are not expressed by targeting another member's branch. Synchronize the delivered 01 commit before implementing dependent work, then rebase on the merged main baseline when available. Do not merge or deploy automatically as part of task preparation.

## Shared-file and migration ownership

- **01 alone owns allocation storage and migration `0026`.** 02/03 consume `backend/app/modules/allocations/` and do not recreate the same tables, invent another `0026`, bypass the ledger or treat draft/proposal rows as effective balances.
- The allocation contract retains draft revisions, fixed proposals/lines, proposal events, effective ledger entries and operation identities. Its transaction entry points are `save_draft_in_transaction`, `submit_proposal_in_transaction`, `apply_proposal_in_transaction`, `record_review_outcome_in_transaction`, `load_operation` and `read_snapshot`. Use the final typed signatures in the delivered module rather than copying this overview into a second implementation.
- 01 owns common permission/audit contracts, application registration and migration integration. Any later revision number and Alembic predecessor must be coordinated against the delivered migration head. A dependency on 01 is not permission to modify its applied migration.
- 02 owns payment business orchestration and existing `payments` comparison/review files. 03 places new payment-evidence parsing/preview/import orchestration in a separate `payment_intake` module and owns case/import/payroll files. If the legacy payment-import handler must be extracted, 02 performs the shared-file extraction and 03 owns the resulting intake module; do not independently patch the same legacy service in both branches.
- 04 owns the shared detail/reconciliation/phase2 configuration contracts and date formatter. 05 owns Workspace, import pages, retained-record lists and top-level route navigation. Shared UI contracts are changed by their named owner, with consumers updated in the same agreed handoff.
- A member may propose a patch to another owner's file, but the owner coordinates the final shared-file edit. Ownership is an integration rule, not a reason to omit a required behavior.
- Every package owns its module-level regression tests. 06 owns cross-module acceptance scenarios and test evidence, including database-backed concurrent API/browser tests; it does not replace other owners' unit tests.

## Interface handoffs

The delivered package 01 interfaces, transaction/lock rules and intake response envelopes are documented in [Allocation and intake foundations](foundations.md). Read that contract before wiring the 02/03 services or 05 UI.

| Producer | Contract consumed by others | Consumers |
|---|---|---|
| 01 | Append-only allocation drafts/proposals/events/effective ledger; semantic source token, exact balance, actor/editor provenance, deterministic transactional locking and idempotent operation recovery | 02 financial business API; 03 evidence/lifecycle coordination; 06 integrity tests |
| 01 | `GET /api/email-intake/{message_id}/extraction`: classified candidates, raw/suggested/alternative values, provenance and issues; `POST /api/email-intake/{message_id}/candidate-previews`: explicit expected-request selection/corrections/review note; returns `{batch: ImportBatchOut, extraction_version, candidate_ids, issues}` for the existing Case import preview | 05 intake UI; 03 actual-payment intake adapter; 06 fixtures |
| 03 | Normalized actual-payment preview/confirmation, reliable source/row identity, conflict/duplicate classification, employee/project/period data and external-reference-to-case mapping | 01 extracted actual-payment candidates; 02 matching/comparison; 05 preview |
| 02 | Payment source snapshot/progress; allocation draft/confirm/proposal/review actions; recovery by operation identity; comparable results/findings and dependency impact; configurable review evaluation | 03 case completion/reopen gate; 04 detail panels; 05 queues; 06 acceptance |
| 03 | Evidenced Paid, explicit complete/reopen outcomes, Archive/Restore capabilities, current owner/next-action/late-payment state and retained archive findings | 02 grouped financial effects; 04 detail controls; 05 queues/history |
| 04 | Typed reconciliation/configuration/date controls and shared detail display contracts | 05 navigation/queue-to-detail integration; 06 browser scenarios |

01's expected-request candidate preview must not create an actual-payment record or mark a Case Paid. 03 implements the actual-payment preview/confirmation adapter, and 02 invokes the allocation store within the relevant business transaction. Reviewer approval must authorize the fixed version seen, not a silently changed request.

## Requirement ownership matrix

The lead is accountable for the complete requirement; contributors own the named portions in their task brief. 06 verifies every row through the acceptance matrix. Lists of contributors do not transfer shared-file ownership.

| Requirement | Lead | Contributors | Accountable outcome |
|---|---|---|---|
| R01 | 01 | 04, 05, 06 | Complete intake-to-resolution demonstration |
| R02 | 01 | 03, 05 | Classification of expected, actual and supporting material |
| R03 | 01 | 05 | Configurable receiving address and format intake |
| R04 | 01 | 03, 05 | Evidence-backed extraction and confirmation preview |
| R05 | 03 | 01, 02 | External/internal identifiers and case mapping |
| R06 | 02 | 01, 03, 05 | Explained candidates and identity conflicts |
| R07 | 02 | 03, 04 | Field comparability and non-zero variance |
| R08 | 02 | 01, 03 | Versioned expected/actual comparison basis |
| R09 | 02 | 01, 04, 05 | Allocation business API and complete user workflow |
| R10 | 01 | 02, 04 | Exact balances, partial allocation and visible overpayment |
| R11 | 02 | 01, 04, 05 | Durable drafts, preview and refreshed confirmation |
| R12 | 01 | 02, 03, 06 | Atomic shared-payment operations and retry identity |
| R13 | 01 | 02, 04 | Fixed proposals and overlapping-claim prevention |
| R14 | 03 | 01, 02, 05 | Exact repeats, conflicting evidence and possible duplicates |
| R15 | 02 | 01, 03 | Effective source/allocation correction versions |
| R16 | 01 | 02, 03 | Team business access and independent admin capability |
| R17 | 02 | 01, 03, 04 | Protected financial corrections and Supervisor review |
| R18 | 01 | 02, 04 | Editor/submitter provenance and no self-approval |
| R19 | 02 | 03, 04 | Separate approval, issue handling and completion |
| R20 | 03 | 02, 04 | Evidenced Paid and partial-payment semantics |
| R21 | 03 | 02, 04 | Explicit, current Paid-to-Reconciled completion |
| R22 | 03 | 02, 04 | Evidence-driven reopen and payment-state rollback |
| R23 | 02 | 01, 03 | Material dependency impact and narrow invalidation |
| R24 | 02 | 01, 03, 04 | Whole-group review and atomic correction effects |
| R25 | 05 | 02, 03, 04 | Per-case outcomes with complete source progress |
| R26 | 02 | 03, 04 | Distinct review outcomes and conditional restoration |
| R27 | 03 | 01, 04, 05 | Archive for all existing-scope business users; Supervisor Restore |
| R28 | 05 | 02, 03 | Archived-case financial work remains actionable |
| R29 | 03 | 02, 05 | Restore deadlines, owner eligibility and current facts |
| R30 | 02 | 01, 04 | Configurable review with explicit pending client policy |
| R31 | 03 | 02, 04, 05 | Late-payment follow-up independent of cutoff risk |
| R32 | 04 | 02, 05 | Work-list/detail diff and independent status semantics |
| R33 | 04 | 01, 03, 05 | Australian dates, explicit timezone and import interpretation |
| R34 | 01 | 02, 03, 04, 05, 06 | Retained evidence, actors, financial versions and audit effects |

## Acceptance ownership matrix

Each scenario has an implementation lead and named integration contributors. Package 06 owns the independent cross-module verification evidence for every scenario, with the implementation lead responsible for fixes. Local, CI, browser and deployed evidence must be reported separately.

| Scenario | Implementation lead | Integration contributors | Verification owner | Scenario focus |
|---|---|---|---|---|
| A01 | 01 | 03, 05 | 06 | Mixed-format intake and provenance |
| A02 | 01 | 05 | 06 | Configurable test mailbox |
| A03 | 03 | 01, 02 | 06 | Identifier distinction and ambiguous candidates |
| A04 | 02 | 04, 05 | 06 | Equal money with unresolved identity |
| A05 | 02 | 03, 04 | 06 | Non-comparable inputs |
| A06 | 02 | 04 | 06 | Cent difference and accepted variance |
| A07 | 02 | 01, 04 | 06 | Partial and above-expected allocations |
| A08 | 02 | 01, 03, 04 | 06 | Instalments and explicit split |
| A09 | 01 | 02, 04 | 06 | Concurrent shared-source confirmation |
| A10 | 01 | 02, 04 | 06 | Unknown outcome and idempotent retry |
| A11 | 03 | 01, 05 | 06 | Repeat uploads and legitimate equal payments |
| A12 | 02 | 01, 03 | 06 | Source correction and affected cases |
| A13 | 01 | 02, 04 | 06 | Overlapping proposals and changed approval basis |
| A14 | 01 | 02, 03 | 06 | Team permissions and admin separation |
| A15 | 02 | 01, 04 | 06 | Protected one-cent correction and proxy-submit self-review |
| A16 | 02 | 01, 03, 04 | 06 | Atomic A/B correction with unchanged C |
| A17 | 03 | 01, 02, 04, 05 | 06 | Archive during pending group correction |
| A18 | 03 | 02, 04 | 06 | Payment confirmation and partial execution |
| A19 | 03 | 02, 04 | 06 | Completion gate and explicit Reconciled |
| A20 | 03 | 02, 04 | 06 | Correction/reopen state outcomes |
| A21 | 05 | 02, 03, 04 | 06 | Independent case completion and source progress |
| A22 | 02 | 03, 04 | 06 | Return, reject and preserve-original outcomes |
| A23 | 03 | 01, 04, 05 | 06 | Unrestricted-in-scope Archive and protected Restore |
| A24 | 05 | 02, 03 | 06 | Retained archived financial work |
| A25 | 03 | 05 | 06 | Restore overdue work and invalid owner |
| A26 | 02 | 04 | 06 | Review comparator/pending-policy boundaries |
| A27 | 03 | 02, 04, 05 | 06 | Late processing payment and missing due date |
| A28 | 04 | 02, 05 | 06 | Diff semantics and accessible labels |
| A29 | 04 | 01, 03, 05 | 06 | Date display/input/import/timezone |
| A30 | 01 | 02, 03, 04, 05 | 06 | Non-material change stability and material recheck |

## Completion and reporting

- Task preparation is complete when the brief, dependency/file ownership and Draft MR assignment are present; this does not mean the feature is implemented.
- An implementation is complete only when the assigned acceptance criteria are demonstrated against the actual delivered code. Mark skipped, unrun or unavailable PostgreSQL/browser checks explicitly.
- Keep client policy uncertainty visible. Above EA is the labelled demonstration basis; no fixed financial or late-day threshold is asserted as client-approved.
- Archive remains available to all business users within existing access scope, even for Paid/Reconciled cases. Independent Supervisor approval protects financial corrections, not Archive. Restore alone is Supervisor-controlled.
- 01 integrates verified package commits and records the complete feature/test state. A future release/deployment requires its own observed evidence; MR preparation does not claim that release occurred.
