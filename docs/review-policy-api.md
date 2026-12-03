# Review policy API (EA-56)

These endpoints provide versioned, server-side second-person review evaluation.
Evaluation is advisory only: no existing approval or payment workflow currently
consumes `evaluate_case`, and the result does not enforce or replace that flow.
They do not approve a payment or change a Case stage. Threshold amount basis,
currency, value and equality boundary remain business decisions; the API has no
active default. The policy remains unconfirmed until an account administrator
records the approved decision and its reference.

## Read current policy

`GET /api/review-policy`

An Operations user or account administrator may read the latest policy. A new
installation returns version `0`, `confirmed: false`, and null rule fields.
`permissions.can_edit` is true only for an account administrator when a policy
has been confirmed; the confirmation route is the explicit first-time setup
path.

```json
{
  "version": 0,
  "confirmed": false,
  "amount_basis": null,
  "currency": null,
  "threshold": null,
  "boundary": null,
  "permissions": {"can_edit": false},
  "updated_at": null,
  "updated_by": null,
  "audit_reference": null
}
```

Wire amounts are decimal strings. Timestamps are UTC ISO-8601. The
`audit_reference` identifies the append-only audit event that created that
revision.

The backend uses the repository's standard snake_case JSON names. The !58 view
model uses camelCase; its adapter should map `amount_basis` to `amountBasis`,
`updated_at` to `updatedAt`, `updated_by` to `updatedBy`,
`audit_reference` to `auditReference`, and `can_edit` to `canEdit`. Other fields
keep the same words: `case_id` → `caseId`, `case_version` → `caseVersion`,
`configuration_version` → `configurationVersion`, `evaluated_amount` →
`evaluatedAmount`, `independent_reviewer` → `independentReviewer`,
`expected_version` → `expectedVersion`, `submission_id` → `submissionId`,
`confirmation_reference` → `confirmationReference`, and `audit_reference` →
`auditReference`.

## Read policy audit history

`GET /api/review-policy/history?limit=100&offset=0` is account-administrator-
only. It returns the append-only audit events for all policy revisions, in
oldest-to-newest order, using the repository's `AuditEventOut` shape. `limit`
must be between 1 and 200; `offset` must be non-negative. This is the audit
trail; the current-policy response intentionally exposes only the reference to
its own audit event. `audit_reference` is an event identifier, not independent
proof that an external decision was approved.

## Confirm policy basis and threshold

`PUT /api/review-policy/confirmation` is account-administrator-only. This is
the explicit activation step and must include a reference to the team's
approved policy decision. The server records the supplied reference but does
not validate external approval or infer a basis or default from meeting notes.

```json
{
  "expected_version": 0,
  "submission_id": "review-policy-setup-2026-10-28-01",
  "amount_basis": "absolute_variance",
  "currency": "AUD",
  "threshold": "1000.00",
  "boundary": "greater_than_or_equal",
  "confirmation_reference": "EA-56 decision record ...",
  "reason": "Applying the confirmed Operations review policy."
}
```

Supported bases are `absolute_variance` (absolute Actual minus Expected from a
current, complete Above EA comparison) and `actual_payment_amount` (Actual from
that same kind of comparison). Both compare only against an Above EA
supplement, never total pay. The current API intentionally models currency
amount thresholds only. No percentage policy is enabled. The boundary is
`greater_than` or `greater_than_or_equal`; until the team confirms which one to
use, no configuration should be activated. The example values above illustrate
wire format only and are not a recommended or approved policy.

## Update a confirmed threshold

`PUT /api/review-policy` is account-administrator-only and updates only the
threshold while retaining the confirmed basis, currency, boundary and decision
reference.

```json
{
  "expected_version": 1,
  "submission_id": "review-policy-threshold-2026-10-28-02",
  "threshold": "1500.00",
  "reason": "Applying the newly approved threshold; see decision record ..."
}
```

Both write endpoints return the full policy shape from the GET example. Every
write appends an immutable revision and an audit-chain event in one transaction.
Repeating the same `submission_id` and content returns the original result; a
different payload using the same ID returns `409 IDEMPOTENCY_CONFLICT`. A stale
`expected_version` returns `409 VERSION_CONFLICT` and `current_version`. An
unconfirmed policy cannot be threshold-edited (`409 REVIEW_POLICY_UNCONFIRMED`).
Identical settings with a new submission ID return `409 POLICY_UNCHANGED`.

Validation errors return `422 VALIDATION_ERROR`; non-administrators receive
`403 FORBIDDEN`. The application session/CSRF requirements apply to writes.
The existing `account_admin` capability currently owns confirmation, threshold
changes and history access because the repository has no separate `sysadmin`
capability. Whether this business responsibility should belong to
`account_admin`, `case_supervisor`, or both remains an Operations decision. Do
not grant another capability until that owner confirms it; do not configure
policy administration for operational use until the mapping is approved.

## Evaluate a Case

`GET /api/cases/{case_id}/review-evaluation` is restricted to Operations users
and team-scoped Cases. A missing or cross-team Case returns `404 NOT_FOUND`.
This GET is read-only and never creates a reconciliation or policy revision.

```json
{
  "case_id": 12,
  "case_version": 4,
  "configuration_version": 1,
  "decision": "required",
  "explanation": "A current, complete Above EA comparison in the configured currency is unavailable; retain the independent-review requirement.",
  "evaluated_amount": null,
  "currency": "AUD",
  "independent_reviewer": true
}
```

While no policy is confirmed, `decision` is `pending_confirmation` and
`independent_reviewer` remains true so the old review requirement is not
weakened. Once confirmed, the server evaluates exact decimal amounts and uses
the selected inclusive/exclusive boundary. No current, complete Above EA
comparison in the configured currency conservatively returns `required` with a
null amount. Partial, stale, ambiguous, mismatched-basis, or mismatched-currency
data cannot produce `not_required`.

For a threshold `T`, the contract examples are `T - 0.01`, `T`, and `T + 0.01`.
With `greater_than`, only the last is over threshold; with
`greater_than_or_equal`, the equal and above cases are over threshold. These
examples do not select the team's pending boundary.

## Scope limits

This policy evaluation is an additional server decision. It does not make a
payment Reconciled, accept an amount difference, change a Case stage, clear a
finding, or replace the existing supervisor review workflow. Deprecated Cases
remain excluded from current Insights workload and retained in historical
activity/completion according to the existing lifecycle contract.
