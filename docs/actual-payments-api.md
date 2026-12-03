# Actual-payment comparison and Ops investigation API

Owner: the rules maintainer · Jira: EA-43 · Backend handoff for MR !54

The wire contract below was checked against !58's `docs/reconciliation-ui-contract.md`, `frontend/src/reconciliation/view.ts` and `frontend/src/reconciliation/investigation.ts` on `feat/EA-44-reconciliation-ui` (UI type commit `298c2711`). `view.ts` explicitly defines a presentation projection, not the transport format; the GET response therefore uses that projection shape directly, with an additive `snapshot.stale` flag so the host can select the UI's `stale` state. Investigation names and ordering match `investigation.ts`.

All routes require the existing authenticated session and `operations` capability. Case, source, run and investigation queries are scoped to the caller's Operations team. Write requests use the existing CSRF/Origin checks. This is a supplied/synthetic-data workflow only; it does not connect to Finance or change a Case stage or Reconciled status.

## Source import

`POST /api/actual-payment-imports` creates an immutable source delivery. It requires `Idempotency-Key` and accepts:

```json
{
  "source_name": "demo-payments",
  "source_reference": "cycle-2026-10",
  "source_kind": "synthetic",
  "amount_basis": "above_ea_supplement",
  "currency": "AUD",
  "period_start": "2026-10-01",
  "period_end": "2026-10-31",
  "cutoff_at": "2026-10-31T23:59:59Z",
  "coverage_status": "complete",
  "rows": [
    {
      "external_row_id": "payroll-line-01",
      "payment_reference": "DONUT-P-000001",
      "amount": "400.00",
      "currency": "AUD",
      "paid_at": "2026-10-20T12:30:00+11:00"
    }
  ]
}
```

`amount_basis` is `above_ea_supplement`, `total_pay`, `base_ea`, or `unknown`; it applies to the entire delivery. A total-pay/Base-EA/unknown delivery can be shown with its raw amount and basis but is not eligible for a variance. `source_kind` is `synthetic` or `supplied`. Amounts are decimal strings and remain unrounded. Null amount remains unknown. A complete declaration requires period start/end and a timezone-aware cutoff; an empty `rows` list is allowed to explicitly represent a complete zero-payment delivery.

`GET /api/actual-payment-imports/{import_id}` returns the retained delivery, its coverage declaration, submitted rows and canonical source row identities. The stable row key is `(team, source_name, source_reference, external_row_id)`. Same-key/same-content imports are reported as duplicate; changed content is retained as a conflict attempt and never overwrites the original row.

## Read current comparison and investigation state

`GET /api/cases/{case_id}/reconciliation` never creates a run. A successful response before the first run is:

```json
{
  "case_id": 1,
  "snapshot": null,
  "investigation": {"version": 0, "entries": []},
  "permissions": {"can_record_investigation": true}
}
```

After a run, `snapshot` matches the frontend projection:

```json
{
  "data_origin": "synthetic",
  "case_id": 1,
  "payment_reference": "DONUT-P-000001",
  "run_id": "c85b7ec8-0b45-4cda-9ddb-4a2c9a92e501",
  "run_version": 1,
  "generated_at": "2026-10-20T01:30:00Z",
  "expected": {"amount": {"amount": "400.00", "currency": "AUD"}, "basis": "above_ea", "calculation_version": 2, "rule_version": "EA-2026-04"},
  "actual": {"amount": {"amount": "390.00", "currency": "AUD"}, "basis": "above_ea", "source": "demo-payments / cycle-2026-10"},
  "comparison": {"kind": "under", "variance": {"amount": "-10.00", "currency": "AUD"}, "explanation": "Actual minus Expected; no tolerance is applied.", "rule_version": "payment-id-exact-v1", "tolerance": {"amount": "0", "currency": "AUD"}},
  "coverage": {"status": "complete", "period": "2026-10-01/2026-10-31", "cutoff": "2026-10-31T12:59:59Z", "explanation": "Complete source declaration through the supplied cutoff."},
  "sources": [{"id": "d2eab7af-cd3e-4e59-a0b1-b9823452f1a2", "source": "demo-payments", "source_row": "payroll-line-01", "reference": "DONUT-P-000001", "paid_on": "2026-10-20T01:30:00Z", "amount": {"amount": "390.00", "currency": "AUD"}, "allocation": "included", "explanation": "Exact Payment ID match under payment-id-exact-v1."}],
  "findings": [{"id": "AMOUNT_DIFFERENCE", "title": "Payment differs from expected", "explanation": "Variance is Actual minus Expected; no tolerance is applied.", "blocking": true, "state": "open", "source_row_ids": ["d2eab7af-cd3e-4e59-a0b1-b9823452f1a2"]}],
  "stale": false
}
```

Projection details: `data_origin` maps from source `source_kind`; `expected.basis` is always `above_ea`; `actual.basis` is `above_ea` or `base_ea` for those confirmed source bases and is `null` for `total_pay`/`unknown` rather than mislabelling them. The raw source basis remains visible in source-row explanations and findings. `comparison.kind` is `equal`, `under`, `over`, `missing`, `unknown`, `partial` or `ambiguous`; incompatible currency/basis or an invalid saved calculation maps to `unknown`. `missing` is used only for explicitly complete Above EA coverage with a known currency and no matching or candidate row; its server-supplied actual is zero. Every amount is `{amount: decimal-string, currency}` or null. `coverage.period` is `YYYY-MM-DD/YYYY-MM-DD` only when both bounds exist. `stale` is true if the Case, latest calculation, applicable EA rule or selected source delivery changed after the run. `findings` are observations with state `open`; this slice has no finding-resolution API. `expected.rule_version` is the EA calculation rule version; `comparison.rule_version` is the payment matching rule version. `tolerance` is exact zero, documenting that no tolerance is applied.

`investigation` follows `InvestigationRecord`: `{version, entries}` in oldest-to-newest order. Each entry has `id`, `submission_id`, `run_id`, `run_version`, `status`, `note`, `finance_contact` (empty string when not supplied), `evidence_reference`, `actor_name` (server-resolved display name), and `recorded_at` (server UTC timestamp). Actor and timestamp are never client inputs. Missing authorized resources, authorization failures and service errors remain HTTP errors; only an existing Case with no run returns `snapshot: null`.

## Trigger a comparison run

Creating a run is an explicit write: `POST /api/cases/{case_id}/reconciliation/runs`, with `Idempotency-Key`:

```json
{
  "expected_case_version": 3,
  "calculation_result_id": 42,
  "expected_currency": "AUD",
  "source_import_id": "c85b7ec8-0b45-4cda-9ddb-4a2c9a92e501",
  "reason": "Compare the supplied synthetic cycle against the saved calculation."
}
```

Expected is always the saved calculation's Above EA amount (`above_ea_supplement`), never agreed total or Base EA. The implementation match rule is versioned as `payment-id-exact-v1`: a source `payment_reference` must exactly equal the Case's server-generated `payment_id`. Exact rows in one delivery are treated as instalments and summed once by canonical payment-row ID. Rows without a reference, rows already allocated to another Case, and same-reference rows in an incompatible amount basis are retained as candidates; other Case references are excluded. The rule and actual source identifiers are exposed in the response. This is the currently implemented integration key and must be checked against !58's declaration and actual supplied-data structure before production use.

For eligible Above-EA rows, the API sums exact Decimal values and calculates `actual_amount - expected_amount` without a tolerance; a one-cent difference is retained. Partial/unknown coverage may show known actual payment lines but returns `variance: null`. Basis/currency mismatch, unknown amount, unresolved candidate rows, invalid saved calculation, or incomplete coverage prevents a definitive variance. Actual becomes `"0"` only when a complete source delivery has explicit Above-EA basis, currency, period and cutoff, and the backend finds no matching row or unresolved candidate; the response includes the period/cutoff and a blocking `NO_PAYMENT_MATCH` exception. No matching line under incomplete coverage is unknown, not zero.

A Case version mismatch returns `409 CASE_VERSION_CONFLICT`; a calculation from an old Case version returns `409 CALCULATION_STALE`. Previous runs are append-only. The GET snapshot is stale if its Case version differs, a newer calculation version exists, or a later import supersedes the same source name/reference. A new run replaces only the current snapshot pointer in the response; it does not delete old runs.

## Record Ops investigation follow-up

`POST /api/cases/{case_id}/reconciliation/investigations` takes the investigation-history version (not the Case or comparison version):

```json
{
  "submission_id": "ui-submission-uuid-or-stable-id",
  "expected_version": 2,
  "run_id": "c85b7ec8-0b45-4cda-9ddb-4a2c9a92e501",
  "run_version": 1,
  "status": "awaiting_finance",
  "note": "Ops contacted Finance and is waiting for confirmation.",
  "finance_contact": "Synthetic contact reference",
  "evidence_reference": "payment-source-row-01 / email-thread-23"
}
```

`submission_id` is nonblank and at most 100 characters. `note` and `evidence_reference` must be nonblank and are limited to 2,000 and 500 characters; `finance_contact` is limited to 200 characters and required for `awaiting_finance` and `awaiting_payment`. The server generates the actor, timestamp, entry ID and next version. The response is the complete updated `InvestigationRecord`, including each entry's `submission_id`, targeted run ID/version, `actor_name` and `recorded_at`, matching `investigation.ts`. Every follow-up is appended in the same transaction as the audit event; it never modifies comparison amounts, exceptions, a Case stage, or Reconciled state.

Same `submission_id` + same body is idempotent and returns the saved record. Reusing it with changed content returns `409 SUBMISSION_ID_REUSED`. A stale `expected_version` returns `409 INVESTIGATION_VERSION_CONFLICT` with `current_version`; a replaced/stale target run returns `409 RECONCILIATION_RUN_STALE`. The front end can preserve its draft, GET the endpoint, and ask the operator to confirm before retrying. A network interruption can be resolved by GET and matching `submission_id` in history.

### Recovery examples for !58

Successful save (`201`):

```json
{
  "version": 3,
  "entries": [{
    "id": "f4c5464a-89ac-4c2a-bb76-11288fc434de",
    "submission_id": "ui-submission-uuid-or-stable-id",
    "run_id": "c85b7ec8-0b45-4cda-9ddb-4a2c9a92e501",
    "run_version": 1,
    "status": "awaiting_payment",
    "note": "Ops contacted the named finance team and is waiting for a supplement.",
    "finance_contact": "Synthetic contact reference",
    "evidence_reference": "payroll-line-01 / email-thread-23",
    "actor_name": "the rules maintainer",
    "recorded_at": "2026-10-20T01:35:00Z"
  }]
}
```

Version conflict (`409`); the UI keeps its draft, reloads GET, and asks the operator to review before submitting against the returned version:

```json
{"error":{"code":"INVESTIGATION_VERSION_CONFLICT","message":"Investigation history changed; refresh and confirm.","current_version":3},"request_id":"request-uuid"}
```

Denied (`403`); recording is disabled and no history is written:

```json
{"error":{"code":"FORBIDDEN","message":"Operations team access is required."},"request_id":"request-uuid"}
```

Missing, expired or revoked sessions return `401` instead of this authenticated capability denial.

Lost acknowledgement or `5xx`: do not invent a new `submission_id`. GET the reconciliation endpoint and search `investigation.entries` for the original ID. If present, the save committed; if absent, retain the draft and retry the exact same body and ID after the service is healthy. The server replays the committed record for the unchanged ID/body and rejects changed content under that ID.

## Error contract

Errors use the repository envelope `{"error":{"code":"...","message":"..."},"request_id":"..."}`. Validation responses include `error.fields`; conflict responses may include the relevant current version. Relevant statuses:

- `401`: missing/expired/revoked session.
- `403`: authenticated user lacks Operations capability.
- `404 NOT_FOUND`: Case, import, calculation or run is absent or outside the user's team.
- `409`: stale Case/calculation/run/investigation version or reused idempotency/submission ID with changed content.
- `422 VALIDATION_ERROR`: invalid body, missing required text, unsupported complete-coverage declaration, or malformed decimal/date.
- `5xx`: unexpected server/database failure; check GET history before retrying a potentially committed request.

## Scope not delivered

No manual or automatic Reconciled action, Case-stage change, Finance system/user/API, approval chain, payment execution or automatic top-up is implemented. Independent the integration maintainer acceptance, real finance-data acceptance, shared Demo deployment and the parent Story's final reconciliation/closure acceptance remain outstanding.


### Source conflicts and allocation integrity

Only an `included` payment association reserves a source row for a Case. Rows
retained as `excluded` or `candidate` evidence do not prevent their own Case
from matching them in a later comparison. A repeated source identity is a
duplicate only when both its row content and immutable amount basis agree.
Changing a batch label cannot reinterpret a total-pay row as an Above EA supplement.

Unresolved conflicts relevant to either the original or submitted payment reference
remain candidates and withhold a definitive variance. Conflicts for unrelated
references do not block an otherwise supported comparison. Source attempts and
original rows remain available as evidence; no import overwrites the original.
