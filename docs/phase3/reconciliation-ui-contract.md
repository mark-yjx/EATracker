# Phase 3 / 04 — reconciliation detail UI and integration contract

Owner: the workflow developer. Reviewer: the interface developer. MR !81, branch
`feat/phase3-04-reconciliation-ui`, baseline `430dba9` / main `5bdc750`.

## Result and boundary

The frontend now uses the coordinated package 02/03 HTTP contracts described below.
Package 02 advertises real source-specific workflow routes and field comparisons;
package 03 supplies independent evidenced payment/completion/reopen actions. Source
and Case entry points use the same actor/team/payment operation recovery key.

This document describes the implementation contract. Component tests and type checks
are separate from the combined PostgreSQL/browser and remote CI acceptance runs;
those must use the same integrated source revisions before a release is accepted.

## Delivered frontend behavior

- Expected/actual details have independent identity, money, timing and retained
  evidence sections with text/icons for matched, discrepant, uncertain,
  incomparable and accepted-difference states. Missing project fields stay visible
  when money agrees; accepted one-cent differences retain both amounts and variance.
  Monetary result, handling status and Case stage are separate. Legacy responses
  produce explicit unknown attribution rather than fabricated successful checks.
- Source allocation shows the actual source, authoritative allocated/unallocated
  balances, authorised Cases, expected/confirmed amounts and complete impact.
  Partial allocation and Case overpayment are supported. Drafts are read/written
  through the actor's durable backend draft; no money is reserved by saving.
  The UI retains edits on changed source/allocation versions and requires explicit
  reviewed rebasing, a new durable save, a new whole-group preview and confirmation.
  Empty replacement groups can revoke existing allocations with an explicit reason.
- Fixed proposals cannot be edited or partly approved. Every affected Case, old/new
  amount, variance, state effect and unchanged dependency is inspectable. The submitter
  and material editors cannot approve/preserve their own version. Return, reject,
  preserve-original, withdrawal and Needs update have distinct presentations.
  Returned, rejected and needs-update proposals offer an explicit revision action
  that copies the frozen source lines/reason and retains `based_on_proposal_id`
  through saves/reloads, linking the successor to its unresolved issue.
  An archived affected Case blocks application; it is never silently restored.
- Before a financial mutation, a stable operation ID is retained under the
  account/team/resource scope. Lost/unknown outcomes block replacement mutations
  across Case routes, source entry points, remount/login and open views until the
  original operation is recovered. The storage identity excludes Case IDs and changing
  role/capability lists; another user or team cannot reuse it. Only operation
  identities and action/resource kinds, not monetary drafts or balances, are persisted
  in browser storage. After recovery returns 404, only the original action can be
  retried with its retained ID; an in-memory request can be replayed exactly.
  After remount the operator repeats that action. Backend request hashes reject
  any changed payload against a recorded operation, and retry conflicts retain the ID.
  Unavailable recovery storage disables writes. Backend-confirmed rejection does
  not erase drafts; authoritative source/draft reload remains explicit.
- Any in-team Operations user can Archive, including Paid/Reconciled or a Case
  with pending protected correction. Restore requires Operations + Supervisor.
  Both require current version/reason. Archive preserves amounts, allocation use,
  stage, deadlines, evidence and history. Restore requests a fresh Case read;
  it does not reassign ownership or approve financial work. Needs assignment is shown.
  Internal `deprecated` fields/method names remain compatibility aliases; owned
  product labels now say Archive/Archived. `RetainedCaseRecords` and the top-level
  retained queue/navigation remain 05-owned and were not edited.
- Paid/completion buttons consume server eligibility and final-payment evidence,
  require explicit action and use recoverable operation IDs. Ordinary stage edits
  cannot set Paid/Reconciled or reopen those stages. This intentionally closes the
  old evidence-free frontend path; package 03 enforces the same restriction on
  direct API callers. No fake success is shown
  when the new completion service is absent.
- Existing review settings keep confirmed/pending policy distinct. Setup has no
  prefilled threshold, currency, amount basis or comparator. Protected correction
  review is independent of threshold. A later ordinary follow-up note does not
  demote an otherwise current independent approval to historical.
- Delayed-payment details show evidenced due date/source, Sydney calendar-day
  delay, configured threshold, responsible person, next action and paid-late
  history, separate from pre-cutoff payroll risk. Configuration uses 03's API and
  has no default day count. Date edits retain their originally loaded Case version.
- Work dates and expected-payment dates have controlled `DD/MM/YYYY` text entry;
  pure dates remain ISO at the API boundary and do not shift across timezones.
  Owned timestamp displays and shared review timeline name the viewer's zone and
  offset at that instant. Native date-control locale is not assumed.

## Integration model for 02

Canonical TypeScript definitions: `frontend/src/reconciliation/workflow.ts`.
`WorkflowServices` is also a direct component-injection seam for 05 source entry
points. Mount allocation components with an account/team/source key; identity or
team changes must remount the component so drafts and recovery IDs never cross scope.
The Case detail automatically integrates when the reconciliation response advertises:

```json
{
  "workflow": {
    "version": "phase3-v1",
    "workspace": "/api/actual-payments/{payment_id}/workflow/workspace",
    "save_draft": "/api/actual-payments/{payment_id}/workflow/draft",
    "preview": "/api/actual-payments/{payment_id}/workflow/preview",
    "confirm": "/api/actual-payments/{payment_id}/workflow/confirm",
    "review": "/api/actual-payments/{payment_id}/workflow/review",
    "operations": "/api/payment-workflow-operations",
    "compare": "/api/cases/{case_id}/actual-payments/{payment_id}/comparison"
  }
}
```

The backend substitutes actual authorized Case/payment identifiers. The response also
provides `workflow_options: [{payment_id, label, workflow}]` for explicit source selection.
The allocation panel is available before the first comparison; its source freshness and
write capabilities control access independently. The Compare action records a new
comparison only after an explicit reason, using the saved Case version. GET never writes.
The adapter rejects external/protocol-relative/traversal URLs. It uses the existing
same-origin JSON client, cookies, CSRF and error envelopes.

| Service | Adapter method | Authoritative responsibility |
| --- | --- | --- |
| workspace | GET | Actor-private draft, source semantic token, allocation version, authorised candidates, balances, source classification, fixed proposals, per-action permissions |
| save_draft | PUT | Exact entered strings/attribution/reason; expected draft version and operation ID; retain incomplete private drafts and server-derived material editors |
| preview | POST | `draft_id`, `expected_draft_version`; complete impact, comparability, source/case versions, strict/inclusive policy, protection and current eligibility; no ledger writes |
| confirm | POST | `operation_id`, `preview_id`, `draft_id`, expected draft version; complete atomic ledger/Case/audit effect or fixed protected proposal |
| review | POST | Operation/proposal IDs, fixed expected version, explicit decision/reason; all-Case authorization, independence, Archive/source/balance checks; no partial application |
| operations | GET with `operation_id` query | Original actor's stable operation outcome: `pending`, `unknown`, `succeeded`, `failed`; exact ID echoed; retained result rather than a replacement write |

`detail_comparison` supplies Case/version/current flag, separate money/handling/stage,
four field sections with expected/actual/status/explanation, plus source/allocation/
calculation references. Date fields use `value_type: date` or `timestamp` and ISO
values; human source explanations remain unmodified. The backend owns matching,
currency/amount-basis/coverage checks, variance and dependencies; client display
does not establish an approval or eligibility.

Optional advertised `lifecycle_actions` (GET), `record_paid` (POST) and `complete`
(POST) bind 03's future evidenced actions. Eligibility identifies the exact Case
version and allowed final-payment evidence. Recording Paid sends those evidence IDs,
expected Case version, reason and operation ID. Completion sends version, reason
and operation ID; the server revalidates all current predicates atomically. These
adapter payloads need agreement with 02/03 before advertisement; they are not
sent speculatively to 03's proposed routes.

Review decisions are `approve`, `return_changes`, `reject`, `preserve_original`,
`withdraw`. Preserve-original must perform fresh original-conclusion checks;
the browser checkbox is not proof. Pending-policy/incomparable evidence cannot
weaken existing review requirements. Approval must use 01's ledger and preserve
all genuine dependency effects without invalidating unchanged C or accepting new
A/B differences. Account administration alone never grants business authorization.

Any accepted mutation returns `{id, state, message}`. 4xx errors are required to
mean no mutation committed; ambiguous transport/5xx/malformed replies retain the
operation identity and block further writes. Recovery 404/unknown is not evidence
of failure. A 404 permits an explicit same-ID retry of the original action; it
never discards the ID or starts a replacement. A retry 409 keeps recovery required.
Draft-save operation recovery must be backed by 01's durable operation
record; after recovery the operator can explicitly load the latest server-saved draft.

## Delivered 03 API mapping

- `GET /api/cases/{id}/financial-actions`: independent record-paid, complete and
  reopen eligibility with the current Case version and eligible evidence IDs.
- `POST /api/cases/{id}/payment-completion`: operation ID, expected version,
  evidence IDs and reason. The server derives final execution and payment dates
  from the stored source, never from a checkbox claiming that payment occurred.
- `POST /api/cases/{id}/reconciliation-completion`: operation ID, expected version
  and reason; the backend checks current independent financial conclusions.
- `POST /api/cases/{id}/reconciliation-reopen`: operation ID, expected version,
  reason and `payment_invalidated`. The latter is available only to an authorized
  Supervisor and returns the Case to Payroll Processing; ordinary reopening retains
  the evidenced Paid stage. The API owns the final authorization and result.
- `GET /api/case-financial-operations/{operation_id}`: recover a lifecycle operation.
  Lifecycle recovery remains Case-scoped and separate from shared-payment allocation.
  Eligibility refresh clears old evidence selections; every submission uses current
  visible evidence and the exact returned Case version.

- Archive uses `POST /api/cases/{id}/deprecate`, 03's published equivalent legacy
  alias, so the UI remains compatible with the current main/CI backend before
  03's new `/archive` route is merged. Current server authorization remains in
  effect; this alias does not grant broader permissions on an older backend.
  Legacy responses without an `archived` boolean retain Supervisor-only action
  visibility and do not offer Restore. New responses enable the published
  Operations Archive and Supervisor Restore rules; the server checks every write.
  Expected version/reason are sent; the receipt is accepted without
  a privileged post-write GET. A normal operator can lose archived read access.
- `POST /api/cases/{id}/restore`: expected version/reason; restored Case mapped
  into availability, followed by an explicit reload/revalidation step.
- Case `archived*`, `owner_needs_assignment`, `expected_payment_date*` and
  `late_payment` fields. Legacy `deprecated*` remain supported.
- Expected payment date/source are saved together through the existing Case PATCH.
- `GET/PUT /api/late-payment-policy`: configured flag, retained version, optional
  day threshold, Sydney day basis, reason and decision reference. Backend accepts
  0–365 days; UI requires an explicit reason/reference. Account admin can configure
  but gains no financial review capability.

## Preview and verification

From `frontend`, install with the repository's pnpm lockfile. Run the dev server on
port 5186 and open `http://127.0.0.1:5186/phase3-review.html`. This separate development
document has labelled synthetic in-memory fixtures and sends no backend requests.
It is not a replacement production route or a claim of end-to-end service behavior.
Production's default build excludes the preview document and fixture data.

Browser checks use `playwright.detail.config.ts` / `detail-browser-checks`, separate
from 06's real backend acceptance suite. `DETAIL_BROWSER_CHANNEL=chrome` uses a
locally installed Chrome if bundled Playwright Chromium is unavailable (PowerShell:
`$env:DETAIL_BROWSER_CHANNEL='chrome'`). Checks cover 1440px/390px, full visible
mobile result cards, text/icon statuses, partial balance, one-cent accepted result,
lost reply recovery, no-self-review, keyboard focus, day/month input, no JS errors
and no backend requests. Screenshots are in assets.

Final commands/results are recorded in MR handoff. Local tests run on
Node 24.16.0; required CI must rerun with the repository's Node 22/pnpm 10.34.3.
No backend migration/tests, PostgreSQL concurrency, remote CI, independent review,
deployment or client acceptance is claimed.

## Combined acceptance

The 31 October repair adds regression tests for shared-payment recovery across Case
routes, changing eligible evidence, initial allocation before a comparison, source
selection, explicit comparison and evidenced reopening. The source queue reuses
`AllocationPanel` through `createPaymentWorkflowServices`, including sources with no
linked Cases yet. Missing amounts/currencies remain unknown rather than becoming zero.

Package 06's strict integrated acceptance and the required remote CI must pass on the
combined revisions. Synthetic preview screenshots and component fixtures alone do not
establish complete workflow acceptance. The final integration run owns this evidence.
