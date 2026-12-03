# Payment source queue (package 05)

Coordinated contract for the Workspace payment-source queue (R25, R28, R32), implemented by 02 using 03 Archive and owner state. The frontend reads it only through `frontend/src/api/paymentSources.ts`, so a different path or field name changes that one file.

`GET /api/payment-sources?view=actionable|all&limit=20&offset=0` returns `{items, total, limit, offset}`, scoped to the caller's team. Archived Cases are included in their sources, so unfinished financial work stays visible.

Source: `id`, `source_name`, `source_context`, `amount_basis`, `coverage_status` (`complete|partial|unknown`), `currency`, `payment_date`, `total_amount`, `allocated_amount`, `unallocated_amount` (null when the source is unusable), `usable`, `issues[]`, `cases[]`. Amounts are exact decimal strings.

Case: `case_id`, `payment_id`, `subject`, `stage`, `allocated_amount`, `matching` (`matched|uncertain|conflict|missing_data|not_compared`), `amount` (`agrees|differs|accepted_difference|not_comparable`), `handling` (`none|needs_evidence|in_review|accepted|resolved`), `reconciled`, `archived`, `owner_display_name`, `owner_needs_assignment`, `original_due_date`.

Rules the client applies, not the server:
- A source is shown Reconciled only when every linked Case is reconciled, `unallocated_amount` is `0`, coverage is `complete`, the source is usable and no archived Case has unfinished work. Fully allocated money alone is never Reconciled.
- An archived Case that is not reconciled is "awaiting Restore". Restore stays a Supervisor action on the Case (03); the queue never restores or reassigns.
- Overdue is computed from `original_due_date` and the current time, using the shared Sydney deadline rule. Archive and Restore do not change it.
- `needs action` (the default list) is any source that is not Reconciled, has unallocated money or has issues. `all` shows everything.

Each source `id` is its ActualPayment UUID. “Allocate or review source” opens the
shared package 04 allocation panel even when no Case has been linked yet. It uses
`/api/actual-payments/{id}/workflow/*` and preserves the same actor/team/payment
operation identity as Case detail. Case links retain `payment_source={id}` and open
the payment-review area, so a multi-source Case starts with the selected source.
Unsaved entry changes require an explicit discard before switching sources.

The frontend contract and source-entry tests remain separate from package 06's
combined real-backend browser acceptance. No fixture-backed queue test alone
establishes delivery of the endpoint or the complete financial workflow.
