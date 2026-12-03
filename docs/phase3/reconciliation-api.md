# Phase 3 package 02: payment reconciliation API

This contract describes the package 02 backend implementation and its dependency on
package 01's shared allocation ledger. All amounts are decimal strings in the source
currency. A comparison does not convert currencies, infer allocations from matching
amounts, or change a Case's lifecycle state.

## Payment source identity

`POST /api/actual-payment-imports` accepts a `payment_reference_type` on each row:

```json
{
  "external_row_id": "payroll-row-17",
  "payment_reference": "OBL-2041",
  "payment_reference_type": "external_obligation",
  "amount": "390.00",
  "currency": "AUD",
  "paid_at": "2026-10-29T03:00:00Z"
}
```

The type is one of `external_obligation`, `internal_payment_id`, or `unknown`.
Omitted types are `unknown`. An external obligation reference is resolved only
through the team's confirmed `case_import_references` mapping. An internal Payment
ID is compared only when explicitly typed `internal_payment_id`. Unknown or
unmapped references stay candidates; they are not matched because the amount or
employee name happens to agree. Package 03 owns richer normalized employee,
project, period and source-row identity. Until that contract is integrated, a
missing/ambiguous identity remains visible and cannot produce a definitive
variance.

## Effective allocation workflow

All routes require an authenticated Operations session and enforce team scope.
The API uses package 01's drafts, fixed proposals, review events, effective ledger,
transaction locks and operation recovery; no second allocation store is created.

| Method and path | Purpose |
|---|---|
| `GET /api/actual-payments/{payment_id}/allocation` | Read current source token, effective version, lines, allocated and remaining amounts |
| `PUT /api/actual-payments/{payment_id}/allocation-drafts/{draft_id}` | Save a versioned draft and recoverable `operation_id` |
| `GET /api/allocation-drafts/{draft_id}` | Read an authorized draft |
| `POST /api/allocation-drafts/{draft_id}/proposals` | Freeze a draft as a fixed proposal |
| `GET /api/allocation-proposals/{proposal_id}` | Read the fixed proposal and latest review event |
| `POST /api/allocation-proposals/{proposal_id}/apply` | Apply an eligible proposal using `expected_event_version` and `operation_id` |
| `POST /api/allocation-proposals/{proposal_id}/review-outcomes` | Return/reject/withdraw with a reason and expected event version |
| `GET /api/allocation-operations/{operation_id}` | Recover a committed operation after a lost response |

`GET /api/actual-payment-imports/{import_id}` also returns per-row
`allocation_progress` (`version`, exact `allocated`/`remaining`, linked `case_ids`,
and `deprecated_case_ids`) from the current effective ledger. This is live progress;
the import record itself remains immutable. Ops clients must not treat the returned
Case list as proof that money is fully allocated or that the Case is complete.

Draft `fields` follow package 01's `DraftContent` type. A proposal requiring
independent review is not applied directly: the allocation store enforces a
different authorized reviewer and blocks the submitter/material editors from
approving. The review outcome names an exact proposal event version. An accepted
allocation correction updates the effective ledger atomically; it does not approve
any resulting payment difference.

Each write uses the client-generated `operation_id` as its retry identity. Replaying
the same operation returns its recorded result; reusing an operation ID for different
content conflicts. Draft/proposal/ledger updates and audit effects are committed in
the same transaction. On a network error, read `GET /api/allocation-operations/{id}`
before retrying the exact original command with the same operation identity. A
404 receipt means no committed result is known; it never authorizes a new identity
for a potentially successful command.

## Comparison runs

`POST /api/cases/{case_id}/reconciliation/runs` explicitly creates a comparison;
`GET /api/cases/{case_id}/reconciliation` and
`GET /api/cases/{case_id}/reconciliations` only read history. The write requires
`Idempotency-Key`, selected `import_id`, `calculation_result_id`, expected currency,
and an explanatory reason.

The Expected value is the saved Above EA supplement. Actual is the sum of current,
effective allocation lines for that Case across all deliveries, and only when the imported basis is
`above_ea_supplement`. Variance is Actual minus Expected and every non-zero value is
retained. A complete source with period boundaries and cutoff can support zero only
when no unresolved candidate or identity conflict remains. Partial coverage may show
known allocated amounts but cannot assert a final variance. Different currencies,
non-supplement bases, stale source rows, unresolved identities, or missing inputs
produce a null variance and an explanatory finding.

Run responses preserve the source payment rows and their `included`, `candidate`, or
`excluded` disposition. Included rows expose `allocated_amount`; `allocation_versions`
records the effective ledger version used for each included Payment. The
`match_rule_version` is `effective-allocation-v1`. Previous runs are retained.

A run is marked stale if its calculation inputs/rules are no longer current, a newer
relevant source import is recorded, or an allocation application after that run's
audit sequence changes one of its Cases. Reading never creates a replacement run.
Create a new run explicitly after resolving the changed evidence.
The read snapshot includes `financial_completion_eligible` and
`financial_completion_blockers`. This is a necessary financial-evidence predicate
for package 03's lifecycle decision; it is not final-payment evidence and never
changes Paid/Reconciled or any other Case state. A reviewed variance stays visible
and the underlying expected/actual amounts are not rewritten.

Review thresholds use the existing `GET/PUT /api/review-policy`,
`PUT /api/review-policy/confirmation`, `GET /api/review-policy/history`, and
`GET /api/cases/{case_id}/review-evaluation` APIs. Policy changes are server-side,
authorized and audited. Until an Operations policy is explicitly confirmed, or when
the evidence/currency is incomplete, the evaluation keeps independent review
required. Evaluation is advisory; allocation approval remains a separate protected
ledger operation.

## Errors and retry behavior

Errors use the application's standard `{ "error": { "code", "message", ... } }`
envelope. Validation errors are 422; missing or out-of-scope resources are 404;
missing capability is 403; stale versions, changed operation content, or invalidated
proposal bases are 409; unexpected persistence/service failures remain 5xx. The
allocation store's domain conflict code is returned unchanged so a client can retain
its draft, reread the affected snapshot and request confirmation before resubmitting.

## Delivery boundaries

Package 02 does not implement Archive/Restore, Paid/Reconciled lifecycle transitions,
source-file intake owned by package 03, or the package 05 presentation. The API is
validated against synthetic data only. PostgreSQL concurrency and browser integration
belong to the package 06 integration run; they are reported separately from local
unit/API results.

Package 02 provides the payment source queue and retains archived unfinished Cases,
original due dates, and the current owner's eligibility. Package 05 renders this
projection; package 03 owns lifecycle transitions and restoring archived Cases.

## Browser workflow and source queue

The Case reconciliation response includes `detail_comparison` (also before its first
comparison, with the real `case_version`) and `workflow_options` containing one
`{payment_id, label, workflow}` entry per available team payment. `workflow` is the
default option. Each `phase3-v1` advertisement contains actual API paths, all string
values. A Case with no payment options has no advertised payment workflow.

| Method and path | Actual behavior |
|---|---|
| `GET /api/actual-payments/{id}/workflow/workspace` | Source freshness, effective balance, own private draft, proposals, and Case candidates |
| `PUT /api/actual-payments/{id}/workflow/draft` | Save flattened UI form with operation, source/allocation/draft versions; optional `based_on_proposal_id` retains correction ancestry |
| `POST /api/actual-payments/{id}/workflow/preview` | Read-only whole-group impact from a saved draft; creates no proposal or ledger |
| `POST /api/actual-payments/{id}/workflow/confirm` | Recheck preview, source/payment set and Case versions, freeze and apply or submit for independent review atomically |
| `POST /api/actual-payments/{id}/workflow/review` | Independent approval, return, reject, preserve-original or withdrawal with retained reason |
| `GET /api/payment-workflow-operations?operation_id=...` | Actor/team-scoped receipt recovery, serialized with the original operation |
| `POST /api/cases/{case_id}/actual-payments/{id}/comparison` | Explicit comparison from latest retained delivery and saved calculation; operation identity, Case version and reason required |
| `GET /api/payment-sources?view=actionable&limit=20&offset=0` | Team queue from the same ledger; `view=all` includes financially finished sources |

Workspace money is `null` when evidence does not establish it; no unknown currency
or amount is converted to AUD or zero. Case impacts and candidate confirmed totals
include current allocations from other payments. Preview fingerprints include those
ledger/source versions. Confirm acquires the complete source/payment set before
Case locks; discovery of an additional source after locking returns 409 and requires
a new preview. Comparison uses the same order and whole-Case ledger. An incomplete
secondary delivery retains known amounts but prevents a final variance.

The source queue item `id` is the ActualPayment UUID, so an unallocated source with
no linked Case can still open its workspace. Archived unfinished tasks remain in
`actionable`; archive does not erase source balance, owner, or original deadline.
Known Case Chartfield and SOW must be corroborated by every included source before
financial completion. Explicit internal or external identifiers contradicting the
allocated Case remain candidates and prevent a definitive comparison. Program and recipient zID have no independent expected value in the
current Case model; the diff shows this uncertainty rather than equating Program
with PS code or mistaking the processing owner for the payment recipient.

PS Code is retained as optional actual-payment evidence. An explicit disagreement
with the Case blocks attribution and remains visible in the comparison; missing
source PS Code remains unknown. Changing a Case's PS Code invalidates its retained
financial completion basis. This does not establish a new universal requirement
that every legacy source must carry a PS Code.

## Batch reconciliation

`GET /api/payment-batch` provides the current team's payments, specific exception
reasons, totals and Cases awaiting payment. It reads the same evidence and allocation
ledger as the individual Case screens. `POST /api/payment-batch/match` accepts an
`operation_id` and up to 500 `payment_ids`; `/api/payment-batch/complete` accepts an
`operation_id` and up to 500 `case_ids`.

Matching uses the existing source-identity, draft, preview and confirmation guards.
Each allocation commits independently; the Case comparison runs after its selected
instalments have been allocated, once per Case. Derived refreshes for committed
changes are coalesced per Case, including when a later item fails. Skipped and
incomplete items retain an explanation. Replaying an operation does not duplicate
allocations. The response's `allocated` count means payments both linked and
compared; a payment whose allocation saved but comparison failed remains visible
with its failure message, not counted as a successful comparison.

`POST /api/payment-batch/reconcile` accepts the same input as `/match`. After all
selected instalments have been processed and deferred assessments refreshed, it
automatically records Paid/Reconciled for eligible Cases using the existing
completion commands. The response contains `matching`, `completion` and an
`already_reconciled` Case ID list. Retried matches retain their Case IDs so a lost
response or a completion failure can resume without duplicating allocation or history.
This is the UI's single user-confirmed batch action; `/match` and `/complete` remain
available for existing callers. Opening the overview or comparing source files never
finishes a Case. Final-payment, freshness and unresolved-review guards still apply;
no tolerance or approval bypass is introduced. Previously accepted differences may
complete only under their retained existing review; amounts and history are unchanged.
A Case can retain up to 500 selected
payment evidence IDs when recording Paid; a larger set is reported for individual review.

The overview preserves simultaneous attribution conflicts and provisional amount
differences for a uniquely identified candidate, and all current assessment action and
pending reasons. Missing final-payment evidence is a visible investigation item even
when the amount agrees. The status is a grouping label, not a replacement for the full
reason list. The UI can expand every returned batch exception beyond its initial eight.

The optional package 03 module supplies real Paid/Reconciled commands and their
recovery. Package 02 advertises these paths only when that implementation is present,
and calls its transaction-local impact hook on confirmation/review/import. Without
03, corrections affecting completed Cases fail explicitly rather than leaving a
completed conclusion stale. There is no fallback successful lifecycle command.

`test_payment_workflow_api.py` exercises the actual authenticated HTTP contracts,
including initial allocation, read-only preview, fixed review, lost-response replay,
source queue visibility, cross-delivery totals and incomplete secondary coverage.
`test_reconciliation_recovery_regressions.py` retains the original currency,
submitted internal-reference conflict, and draft-submit replay regressions.

Legacy JSON delivery recovery also compares semantic source tokens before and after
an import across the entire source context. An identical delivery does not reopen a
financial task. A changed coverage declaration still invalidates affected payments,
even when that delivery contains no rows. New comparisons retain each included
source token alongside the effective ledger version; repeated delivery provenance
alone does not make them stale. Older allocation snapshot markers remain readable.

Comparison source selection includes every payment explicitly associated with the
Case, even in a different delivery context and before allocation. Both typed legacy
references and normalized `business.internal_payment_id` / `business.payment_reference`
are supported, including submitted conflicting identifiers. New associated evidence
invalidates an earlier comparison; a fresh comparison retains unallocated or
contradictory rows as candidates and cannot declare a final variance until resolved.

## Reviewed source corrections

`GET /api/actual-payments/{payment_id}/source-review` returns retained delivery rows, current effective values, source/allocation versions, fixed review proposals and all affected Cases with their before/after stages. The UI displays field-level current/proposed values and a whole-group impact preview.

`POST .../source-review/proposals` freezes `row_id`, `source_token`, `allocation_version`, `operation_id` and an explanatory `reason`. `POST .../source-review/decisions` accepts the frozen `proposal_id`, `expected_version`, `decision` (`approve` or `reject`), `operation_id` and `reason`. Approval requires an independent same-team Supervisor, excluding the submitter and material editors of every reviewed source version. Changed source/allocation versions require a new proposal. Every affected archived Case must first be restored.

Approval selects an immutable retained row as the effective source. Original rows, payment identity and ledger amounts remain unchanged. Unsupported currency/precision, an amount below existing allocations, or a basis change under occupied allocations is rejected. Current dependent conclusions reopen for explicit comparison; source approval does not approve a monetary difference or complete a Case. A reviewed unchanged repeat keeps the effective semantic version. Later new conflicts remain visible. Superseded identifiers no longer count as current associations.

Source changes also append Needs update events to outstanding allocation proposals. The fixed proposal and editor history survive; the UI starts a new linked draft for resubmission. Approval/rejection and dependent Case effects share the existing operation receipt, audit and transaction boundary.
