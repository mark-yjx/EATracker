# 66 policy API contract

Owner: the access maintainer. MR: !94. This is the backend handoff for 62 and 67 under Proposal v2.
the access maintainer's design handoff is available in MR !99. the workflow developer owns the UI and its integration
under 67. No frontend files change in this slice.

The API reuses `review_policy_revisions` and `late_payment_policies`. PS Code has its own
small version history because no configurable stage rule existed before. There is no
second payment engine. A new installation keeps review and lateness unconfigured and
PS Code optional until an Admin records an explicit decision.

## Routes

All routes below start with `/api/settings/policies`.

| Method and path | Result | Access |
| --- | --- | --- |
| `GET /` | Effective rules, latest versions, scheduled revisions, edit permission and active write mode | Admin or Operations |
| `GET /{kind}/history?limit=100&offset=0` | Rule values, actor, reason, version, creation/effective time and status | Admin or Operations |
| `POST /drafts/{draft_id}/preview` | New immutable draft revision with before/after and open-Case impact | Admin, own draft |
| `GET /previews/{preview_id}` | The frozen preview | Its Admin author |
| `POST /previews/{preview_id}/publish` | Retained publication receipt | Its Admin author |

`kind` is `review`, `late_payment` or `ps_code`. History is read-only. Preview impact
contains Case IDs, versions and stages, without Case descriptions or payment amounts.
It is available only to the Admin who created the preview.

Example preview request:

```json
{
  "expected_draft_version": 0,
  "expected_policy_version": 0,
  "values": {
    "kind": "ps_code",
    "required_from_stage": "Submitted to HR",
    "decision_reference": "Reference to the agreed rule"
  },
  "reason": "Reason for this configuration change",
  "effective_at": null
}
```

The stage above is an example, not a client decision. `required_from_stage: null`
explicitly keeps PS Code optional. A configured stage applies from that stage onward.

Review values use the existing `amount_basis`, `currency`, `threshold` (decimal string),
`boundary` and `confirmation_reference`. Late-payment values use `follow_up_after_days`
and optional `decision_reference`; Sydney calendar days and the existing strict
`elapsed_days > follow_up_after_days` boundary remain unchanged.

To edit, post the complete replacement values to the same draft ID using the latest
`expected_draft_version`. The prior preview remains in history but can no longer be
published. Values cannot be changed in the publish request:

```json
{
  "submission_id": "a-unique-operation-id",
  "preview_sha256": "the-exact-hash-returned-by-preview",
  "confirmed": true
}
```

Retry the same submission ID and body after an unknown result. It returns the same
receipt. Reusing the ID for different content returns `IDEMPOTENCY_CONFLICT`; trying
to publish the same preview under another ID returns `PREVIEW_ALREADY_PUBLISHED`.

## Preview and effective time

Previews expire after 15 minutes. A draft edit, policy revision, relevant financial
audit commit, change to the open Case set/state, or Sydney day boundary requires a
new preview. The financial audit check is conservative: an unrelated financial change
can also invalidate a preview. `POLICY_PREVIEW_STALE` means show the refreshed impact
and ask for confirmation again, without silently retrying the publish action.

Late-payment impact uses the existing evaluator. PS Code impact reports missing-code
Cases whose required state changes. Review-policy impact is labelled
`potential_reassessment`: it lists open Cases for 62 to reassess, and does not claim
that their financial approval outcome will change. Paid, Reconciled and deprecated
Cases are excluded. Scheduled impact is an estimate using current evidence at the
requested effective time; it is not a promise that Case data will stay unchanged.

`effective_at: null` means effective when confirmed. A scheduled timestamp must include
a timezone and remain in the future at confirmation. Past times are rejected rather
than adjusted. One future revision per policy is allowed; another change must wait
until it becomes effective. Reverting old values appends a new revision.

The existing review-policy read/evaluation and Case/attention late-payment reads select
the effective revision. Scheduled rows cannot become current early. The catalog exposes
effective versions separately from latest published versions so callers do not confuse them.

## Legacy settings cutover

The catalog includes `write_mode: "compatibility" | "preview_required"`. It reflects
the server's `DONUT_POLICY_PUBLICATION_REQUIRED` setting, not a request parameter.
The setting defaults to `false` to preserve the current frontend until 67's migrated
callers are accepted. Compatibility mode retains the existing Admin, optimistic
version and audit checks; legacy writes still invalidate frozen previews and cannot
overwrite a pending scheduled revision.

With the setting `true`, these deprecated routes reject **new writes** with
`409 POLICY_PREVIEW_REQUIRED`:

- `PUT /api/review-policy/confirmation`
- `PUT /api/review-policy`
- `PUT /api/late-payment-policy`

The error exposes `error.settings_path: "/api/settings/policies"`. Clients must
create a frozen preview, show its before/after, impact and effective time, and obtain
explicit confirmation before publishing it. Supplying a preview ID or a mode flag
to a legacy request does not bypass the cutover; those extra fields are rejected.

A previously committed review-policy submission can still be recovered by its
original Admin with the exact original submission ID and body. It returns the
retained result without appending history or audit rows, even if a later policy
revision now exists. Different content under that ID still returns
`IDEMPOTENCY_CONFLICT`. An unknown submission ID cannot create a new legacy write
after cutover. The old late-payment endpoint has no retained-submission contract,
so its writes are rejected. Existing GETs and effective-policy calculations remain
available in both modes.

Activation belongs to the accepted 66/67 deployment:

1. Integrate and accept 67's new callers with 69, including retry recovery and the
   direct-request permission checks. Confirm every settings write uses the new API.
2. Exercise the accepted UI with the setting `true` in an isolated environment.
   Verify successful preview/publication, rejected direct legacy writes and denied
   non-Admin writes. Resolve any unknown legacy submissions before switching users.
3. Set `DONUT_POLICY_PUBLICATION_REQUIRED=true` in the deployment's private
   configuration and restart/redeploy the API. Verify that the deployed catalog
   reports `preview_required`, then repeat the publication and denial checks.
   `deploy/cd.py` accepts only `true` or `false` and records the configured value in
   the deployment receipt. Neither this setting nor the receipt replaces checking
   the actual deployed API.
4. Retain all appended histories during recovery or rollback. A code rollback does
   not change the private configuration automatically. Any deliberate return to
   compatibility mode must be recorded by the deployment owner and described as
   allowing legacy writes again. Do not claim enforcement on a backend revision
   that predates this guard.

This branch prepares the switch; it does not enable it on the shared demo. No new
policy value or business threshold is introduced by either mode.

## Integration still owned by 62 and 67

- **62:** use `effective_versions(db, now)` in assessment/cache dependencies, and
  `evaluate_ps_code(db, case, now)` for the configured PS Code result. Reassess applicable
  open Cases when those effective versions change. Pass the request's server clock,
  including to `late_payment.current_policy(db, now)`. This slice supplies that contract;
  it does not implement the rules maintainer's assessment integration or change stage transitions.
- **67:** consume the preview/publish routes and
  read/history response. Editing invalidates the prior confirmation. Review the returned
  before/after, impact and effective time before sending `confirmed: true`.
- **Cutover:** accept the migrated UI and enable the deployment setting as described
  above. Until then, compatibility mode still permits direct legacy writes.

New financial operation receipts retain the effective policy versions at the decision
time. These are attribution metadata, not a claim that the new PS rule has already been
integrated into 62. Existing receipts are unchanged. Later policy changes alone do not
invalidate completed financial evidence or reopen a Case.

## Persistence and verification

Migration 0033 adds effective-time metadata without rewriting existing policy values
or audit-chain bytes, and adds immutable PS policy, preview and publication tables.
Reapply `policy-writer-grants.sql` when provisioning an existing runtime role. Preflight
checks all five policy tables for SELECT/INSERT-only access and rejects unsafe ownership
or mutation grants. PostgreSQL triggers reject UPDATE/DELETE/TRUNCATE; SQLite checks
UPDATE/DELETE only.

Publication, policy revision, audit event, chain entry, checkpoint outbox and receipt
commit together. Publication holds the policy lock and then the existing audit-chain
lock; it reads Case rows without taking Case locks. This avoids reversing the existing
business-writer lock order. A failed publication rolls back all of its writes.

Tests cover permissions, private drafts, edits, stale versions/evidence, expiry,
effective-time boundaries, retry conflicts, concurrent writers, rollback, retained
financial decisions, migration preservation and a real restricted PostgreSQL login.
Exact results belong in MR !94 for the published commit. Independent review, merge,
deployment and staff acceptance remain separate work. Personal signatures, independent
retention and weekly bulletins remain the v2 stretch scope; this slice does not claim
absolute immutability or non-repudiation.
