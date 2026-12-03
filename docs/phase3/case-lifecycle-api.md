# Case lifecycle, Archive/Restore, payment evidence and delayed payments (package 03)

**Owner: the case maintainer · Reviewer: the rules maintainer · Branch `feat/phase3-03-case-lifecycle-imports` · Consumers: 02, 04, 05, 06**

This is the contract delivered so far by package 03 ([brief](tasks/03.md), [requirements](requirements.md)). It builds on package 01 ([foundations](foundations.md)) and the existing [Case API](../cases-api.md). Sessions, CSRF, team scope and the error format are unchanged. All examples use synthetic data.

## 1. Delivery status

| Slice | Requirements | Status |
| --- | --- | --- |
| Archive for every team business user; Supervisor Restore | R27, R29 · A17, A23, A25 | Delivered |
| External Payment Reference keeps its letter case | R05 · A03 | Delivered (Case imports, email candidate matching, payment evidence) |
| Actual-payment evidence preview/confirmation with stable identity | R02, R04, R05, R14 · A01, A03, A11 | Delivered |
| Delayed-payment follow-up | R31 · A27 | Delivered |
| Evidenced Paid, explicit completion, reopen/rollback | R20–R22 · A18–A20 | Delivered with 02 current comparison eligibility (see §6) |
| Retained archived financial work in queues | R28 | Supplied by 05 on top of §2 and the 02 source progress |

Owner decisions recorded on 30 October 2026 (not client-confirmed): Archived Cases stay visible to same-team Supervisors only, as in phase 2; `/deprecate` stays as a legacy alias; the delayed-payment threshold is an administrator setting with no default.

## 2. Archive and Restore

| Method | Path | Who | Result |
| --- | --- | --- | --- |
| POST | `/api/cases/{id}/archive` | Any Operations user of the team | `{"id", "archived": true, "deprecated": true}` receipt |
| POST | `/api/cases/{id}/deprecate` | Same | Legacy alias, identical behaviour |
| POST | `/api/cases/{id}/restore` | Same-team Supervisor (`case_supervisor`) | The restored Case |
| GET | `/api/cases/archived` (alias `/deprecated`) | Supervisor | Archived Cases, most recent first |

Body for archive and restore: `{"expected_version": 4, "reason": "Duplicate of an imported request"}`. The reason is required (1–1000 characters).

- **Archive** works at every stage, including Paid and Reconciled, without the `case_deprecator` capability or Supervisor approval. It keeps stage, calculations, evidence, effective allocations, tasks, deadlines and history; it releases no money, cancels no obligation and accepts no difference. Repeating it returns the same receipt and records nothing. History event `case.archived`, `changes = {"archived": {"old": false, "new": true}}`.
- An Archived Case is hidden from ordinary lists and queues and returns `404` to non-Supervisors, as in phase 2. Every write returns `404`. 01's allocation store refuses to apply a proposal that changes an Archived Case (`ALLOCATION_CASE_ARCHIVED`); the proposal survives and can be applied after Restore and revalidation (A17).
- **Restore** needs a same-team Supervisor and the current version. It does not reset deadlines (overdue is recomputed from the original deadline), duplicate or complete tasks, approve proposals, or assign the Case to the Supervisor. History event `case.restored` with the reason. Restoring a Case that is not archived changes nothing.
- **Needs assignment.** Every Case now has `owner_needs_assignment`: true when the recorded owner is inactive, has lost Operations access, or belongs to another team. Such Cases appear in the attention queue under the existing `inactive_owner` reason. The owner stays recorded until a Supervisor transfers the Case.
- Case responses add `archived`, `archived_at`, `archived_by_user_id`, `archived_by_display_name`, `archive_reason` beside the legacy `deprecated*` fields.
- Restore revalidates the original completion against current sources, calculations, effective allocations and outstanding review concerns. It restores Reconciled only while that original conclusion remains valid; otherwise Paid and the retained recheck reason are returned.

## 3. External Payment Reference identity

- Case imports trim the Payment Reference but keep letter case and punctuation (canonical version 2). Version 1 imports stored it upper-cased; their snapshots upgrade unchanged, so an exact repeat is still a duplicate.
- References that differ **only by letter case** never become two obligations. A row that matches an earlier import (legacy or current) or an internal Payment ID that way is a `conflict` with `identity_note`; such rows in one file need a choice. Migration `0027` adds a case-insensitive unique index so concurrent confirmations cannot race past the check.
- 01's email candidate matching (`matching.py`) now finds a case-only variant and reports it as an identity conflict instead of no match.
- Details: [case-import-api.md](../case-import-api.md#payment-reference).

## 4. Actual-payment evidence intake

New module `backend/app/modules/payment_intake`, routes under `/api/payment-intake`. A preview writes only the preview; confirmation writes the existing `actual_payment_imports`, `actual_payments` and `actual_payment_import_rows` evidence in one transaction, under the same `actual-payment:{team}:{source_name}` lock as 01's allocation store. Intake never allocates money or marks Paid. New material evidence or a conflict reopens currently dependent completed Cases for reconciliation, in the same transaction as the evidence.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/template.csv` | Empty CSV template |
| POST | `/previews` | Preview a CSV, or an XLSX with a `Payments` sheet |
| POST | `/email/{message_id}/previews` | Preview reviewed `actual_payment` candidates from 01's extraction |
| GET | `/{id}` | Read a preview |
| POST | `/{id}/confirm` | Record the selected rows |

**Source context** (both previews): `source_name` (provider), `source_context` (a stable ledger or export within it, never the file name), `source_kind` (`synthetic` or `supplied`), `amount_basis`, optional batch `currency`, `period_start`, `period_end`, `cutoff_at`, `coverage_status`.

**File preview body**: the context plus `file_name`, `file_format` (`csv` or `xlsx`) and `content_base64` (at most 1 MiB, 500 rows). This limit applies to actual-payment files; Case imports and reviewed email candidates retain their separate 100-row limit.

**Columns** (header names match ignoring case and order): Transaction ID, Payment Reference, Internal Payment ID, Payroll Ticket, Employee zID, Program, PS Code, Chartfield, SOW Reference, **Amount**, Currency, **Payment Date**, Period Start, Period End, Payment Completion (`final` or `instalment`). Amount and Payment Date are required. PS Code is optional source evidence; an explicit disagreement with the Case blocks attribution. A missing PS Code remains unknown, rather than being treated as corroboration.

**Interpretation** (R07, R33, defaults 1 and 4): amounts are exact decimals; more decimal places than the currency supports is an error, never rounded. Currency is never inferred from a symbol; a blank uses the batch currency or is an error. Dates are `YYYY-MM-DD` or `DD/MM/YYYY` (the reading is shown as a normalisation) or an Excel date cell. zIDs are checked and lower-cased. Zero or negative amounts are retained with an issue and are not selected by default; 01 treats them as unusable for allocation.

**Identity and classification** (R14, default 2):

| Row status | Meaning | Default | Confirmation outcome |
| --- | --- | --- | --- |
| `new` | Not seen before | Selected (unless it has an issue) | New payment, `imported` |
| `repeat` | Same identity and same business content | Selected | Existing payment reused, attempt retained as `duplicate`; no money added |
| `source_conflict` | Same identity, changed money, currency, attribution, payment date or basis | Not selected | Retained as `conflict` against the same payment, which 01 then treats as unusable until a correction is adjudicated |
| `possible_duplicate` | No reliable identity, and an existing payment or an earlier row has the same currency, amount and Sydney payment day (and zID when both are known) | Not selected | Only with an explicit `keep_separate`; becomes a new payment |
| `invalid` | Unreadable, or a Transaction ID repeated within the source | Not selectable | — |

New Transaction IDs share the legacy importer's plain `<id>` identity. Existing `txn:<id>` keys are also resolved to the same payment and retained without rewriting its original business payload. The identity is scoped to the provider and context, so renamed files and reordered rows reuse the same payments, and two equal payments with their own IDs stay distinct. Without one, only the exact file bytes (or the exact email and candidate) identify a row: a renamed copy is a repeat, anything else similar is a possible duplicate for a person.

**Case suggestions** (`case_matches`, R05, R06): only explicit identifiers suggest a Case: an exact external Payment Reference, or a labelled Internal Payment ID. A case-only reference difference, identifiers pointing to different Cases, or a PS Code/SOW/Chartfield that differs from the Case are listed as conflicts. A person, amount or date alone never suggests a Case. Suggestions are read-only input for 02's matching.

**Email adapter** (R02, R04): only candidates classified `actual_payment` are accepted; a request or forecast returns `422 CANDIDATE_NOT_PAYMENT_EVIDENCE`. The reviewed values, candidate ID, part and field source locations are retained in `provenance`. Unsupported material keeps its manual route: prepare a reviewed CSV from the retained source.

**Confirm body**: `{"selected_row_ids": [...], "keep_separate_row_ids": [...]}`. Errors: `409 PAYMENT_PREVIEW_STALE` when evidence changed since the preview, `409 PAYMENT_PREVIEW_EXPIRED`, `409 PAYMENT_PREVIEW_CONFIRMED` for a different selection after confirmation (the same selection returns the original result), `422 PAYMENT_DUPLICATE_DECISION_REQUIRED`, `422 PAYMENT_SELECTION_INVALID`.

Stored evidence: `actual_payments.source_reference` is the source context; `source_payload` keeps the existing five keys read by 01's source token plus `payment_date`, `business` (all fields and the basis) and `provenance`. `paid_at` is the Sydney start of the payment date; the date itself is kept so it never shifts.

01 source tokens include material business attribution. Attribution-only conflicts make the source unusable and stale existing proposals; repeat provenance does not. Confirmation also rechecks the entire duplicate candidate set and its current source tokens, so an old keep-separate decision cannot silently apply to a changed candidate set. XLSX monetary numbers use the original bounded XML decimal literal, never an openpyxl-rounded float.

## 5. Delayed-payment follow-up

- Cases have `expected_payment_date` and `expected_payment_date_source`, set together on create or `PATCH /api/cases/{id}` (history records both). The source is the evidence (for example an HR confirmation); email receipt, import time or a task date are never used.
- `GET /api/late-payment-policy` (Operations or account admin), `GET /api/late-payment-policy/history`, `PUT /api/late-payment-policy` (account admin only): `{"expected_version": 0, "follow_up_after_days": 5, "reason": "...", "decision_reference": "..."}`. Each change is a new retained version. Until one exists, `configured` is false; no number of days is assumed.
- Every Case response has `late_payment`: `state`, `expected_payment_date`, `expected_payment_date_source`, `elapsed_days` (Australia/Sydney calendar days), `follow_up_after_days`, `day_basis` (`sydney_calendar_days`), `policy_version`.

| State | When |
| --- | --- |
| `missing_due_date` | Submitted to HR or Payroll Processing without an evidenced date (a data gap) |
| `not_applicable` | Earlier stages without a date |
| `not_configured` | A date exists but no threshold is configured |
| `not_late` / `late` | `elapsed_days` at most / more than the threshold |
| `paid_on_time` / `paid_late` / `paid` | Paid or Reconciled: history only, compared with `actual_paid_on` from the source payment date; a legacy Case with only the confirmation timestamp has state `paid` and unknown elapsed days |

- The attention queue has a new reason `late_payment` (filter `kind=late_payment`) for `late` and `missing_due_date`, independent of `payroll_risk`.

## 6. Evidenced Paid, explicit completion and reopen

Plain `PATCH /api/cases/{id}` cannot enter or leave Paid/Reconciled: it returns `409 FINANCIAL_ACTION_REQUIRED`. Financial actions use current evidence and record append-only `case_financial_events` receipts. Their common body is `{"operation_id": "unique-command-id", "expected_version": 4, "reason": "Reviewed source evidence"}`; retries with the identical body return the original `{id, state: "succeeded", message}` even after the Case version advances. Reusing an operation ID for different content returns 409.

| Method | Path | Contract |
| --- | --- | --- |
| GET | `/api/cases/{id}/financial-actions` | `{case_id, case_version, record_paid, complete, reopen}`; each action has `allowed`, `explanation`, `evidence:[{id,label}]`; reopen also has `can_invalidate_payment` |
| POST | `/api/cases/{id}/payment-completion` | Common body plus `evidence_ids` (actual-payment UUIDs). Payroll Processing/Paid only; sources must be usable, currently allocated to this Case, and at least one must explicitly contain `Payment Completion=final`. Instalments or an amount threshold never imply final. `actual_paid_on` comes from the selected source payment dates; `paid_at` records confirmation time. A final payment can have a discrepancy and still become Paid. |
| POST | `/api/cases/{id}/reconciliation-completion` | Paid only; checks current comparison eligibility, coverage, accepted differences/approvals, current final-payment evidence and unresolved correction concerns. Protects all effective allocation evidence and records Reconciled in one transaction. |
| POST | `/api/cases/{id}/reconciliation-reopen` | Retains previous financial events and returns to Paid with a recheck reason. Optional `payment_invalidated:true` requires a same-team Supervisor and returns to Payroll Processing, clearing only the current completion/date projection. |
| GET | `/api/case-financial-operations/{operation_id}` | Actor/team-scoped successful receipt recovery; 404 when unavailable to that actor. |

Source corrections and formal allocation changes recheck the affected Case group atomically with their ledger/source write. Unchanged Cases remain valid. Removing a historical allocation does not make it a permanent dependency. Independent `rejected_original_preserved` decisions restore an earlier Reconciled conclusion only after checking its original calculation, comparison, effective evidence, source tokens and every other outstanding concern. Returned, withdrawn and `rejected_issue_remains` concerns remain unresolved across new comparisons. An applied or independently preserved successor must retain `based_on_proposal_id` to resolve that exact concern; draft saves alone do not resolve it.

Writers lock source/payment resources before Case rows, verify that the dependency set stayed stable, and return 409 for stale versions/dependencies. All Case effects, ledger protection, receipts and audit events commit or roll back together.

## 7. Migrations

| Revision | Change |
| --- | --- |
| `0027_payment_reference_identity` | Case-insensitive unique index on import references; downgrade refused while a reference keeps lower-case letters |
| `0028_payment_intake` | Preview tables; downgrade refused while a confirmed preview exists |
| `0029_late_payment_follow_up` | Expected payment date and source on Cases; policy table; downgrade refused while either is recorded |
| `0030_case_financial_events` | Actual execution date, recheck reason, immutable financial decisions and retained allocation correction lineage; downgrade refuses recorded decisions |

Single head `0030_case_financial_events` on 01's `0026_allocation_foundations`.

## 8. Verification

Module tests: `test_case_archive_restore.py`, `test_case_deprecation.py` (updated), `test_payment_reference_identity.py`, `test_payment_intake.py`, `test_late_payment_follow_up.py`, `test_phase3_lifecycle_repairs.py` (real API evidence, final/instalment, stale previews, precision, R26 lineage, group rollback and concurrent confirmation), plus updated case-import and email-extraction tests. Results are recorded in the MR; browser and deployed checks are not claimed.
