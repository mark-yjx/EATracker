# EA-66 — Admin policy configuration and history protection

- Owner: **the access maintainer** (`z0000003`); reviewer: **the rules maintainer** (`z0000007`).
- Jira EA-66
- Merged MR !94
- Branch: `feat/EA-66-admin-policy-governance`; target: `main`.
- Current scope: Proposal v2, 8 November 2026, sections 6.6–6.7.
- Code baseline: merged Demo B alignment, `origin/main` `eee7ca78e5498dd1b1e197b8a4195f0cbea28ed1`.
- Status: **In Progress — verified 10 November 2026**. MR !94 delivered versioned policy preview/publication, effective-time reads, immutable history protections and receipts. Integration with 62/67 and enforced-cutover tests passed. the rules maintainer’s recorded review is retained; main CI and deployment passed.

**Remaining:** Shared deployment still records policy_publication_required=false (compatibility mode). Enable the accepted cutover and verify the live catalog plus all three legacy write routes before closing AC6 rollout. Staff/client acceptance and the conditional governance extension remain separate.

Evidence: verified integration and rollout record. Main `e5a00859`, CI #3263072 and deployment #6322497 passed. Dated earlier handoff/audit sections below retain their original evidence; their pending CI/merge statements are superseded by this update.

## Personal ownership boundary

This task supplies the policy APIs, permission checks, versions, impact contract,
transactional audit and database protections. the workflow developer owns the dashboard UI (67),
the rules maintainer owns payment-assessment integration (62), the case maintainer owns independent retention
and bulletins (68), and the integration maintainer owns independent integration/staff acceptance (69).
No implementation or acceptance credit for those tasks is claimed here.

## Proposal v2 delivery split

Sprint 3 requires the basic configuration path: Admin-only writes, versioned rules,
before/after and affected-open-Case preview, explicit confirmation, effective time,
PS Code stage configuration, and database protection against history replacement.
Reuse review-policy and late-payment modules and their effective values; do not
introduce a second payment or settings engine. Rollback must append a new revision.

Personal signatures, independent retained evidence, independent verification and
weekly internal bulletins are conditional stretch work. Start only after the
mandatory scope passes and identity/storage decisions are recorded by 12 November.
Otherwise retain that scope for the next phase. This baseline follows the access maintainer's
v2 direction; it is not evidence of a team decision meeting or client acceptance.

## Implemented foundation — 8 November 2026

Existing delayed-payment policy updates retained a version row but did not append
the corresponding audit event, chain entry or checkpoint-outbox request. Migration
0029 also described the table as append-only without adding database mutation
guards. The first 66 implementation closes those gaps:

- A successful Admin update records the prior and new version, values, decision
  reference, server actor/time and reason through the existing audit service.
- Policy row, audit event, chain entry and checkpoint request commit together.
  Any failure rolls the entire change back. Reads and rejected/stale writes do
  not create policy audit events.
- Migration 0032 rejects UPDATE/DELETE on SQLite and PostgreSQL, plus TRUNCATE on
  PostgreSQL. Existing policy rows and audit-chain content are preserved exactly.
  It does not fabricate audit events for historic rows that were never audited.
- Runtime provisioning applies SELECT/INSERT-only grants to both policy-history
  tables. Startup preflight also rejects owner/elevated roles and table, column
  or inherited grants that permit mutation. `--scope policies` checks this alone.
- Returning to old parameter values appends another version. The existing Sydney
  calendar-day rule, thresholds, Admin requirement and API response shapes remain
  unchanged.

These are runtime-account controls and chained records. They do not establish
personal signatures or independently retained evidence and must not be described
as absolute immutability or full non-repudiation.

## Remaining mandatory work for 66

- [x] Consolidated read/history and versioned preview/publication contract for 67.
- [x] PS Code required-stage configuration and evaluation contract, retaining
  optional behaviour until an explicit parameter decision.
- [x] Frozen before/after and open-Case impact; reject previews after draft edits,
  rule/Case/evidence changes, expiry or a Sydney day boundary.
- [x] Explicit Admin confirmation, idempotent publication, effective-time reads
  and rejection of backdating in the new publication API.
- [x] Retain effective policy versions in new financial receipts without rewriting
  completed decisions; supply version dependencies and PS evaluation to 62.
- [x] Add a deployment-controlled cutover that rejects new legacy writes, preserves
  retained review-policy retries and exposes the active write mode in the catalog.
- [x] Integrate open-Case assessment invalidation with 62 (the rules maintainer), including scheduled activation, and verify it in the final combined run.
- [x] Verify 67's migrated callers with 69, including all three legacy endpoints in enforced local/CI mode.
- [ ] Enable the accepted cutover in the shared deployment and verify the live catalog and write behavior; its current receipt still records compatibility mode.
- [x] Recorded the rules maintainer review, final-source CI, merge and actual shared deployment.
- [ ] Shared staff/client acceptance remains with 69.

The backend follow-up is documented in [the API contract](EA-66-policy-api.md).
It extends the existing histories, services, audit chain, runtime grants and financial
receipt metadata. No frontend implementation is included. The review-policy impact
list is a conservative reassessment set; exact assessment integration stays with 62.
MR !94 is merged; keep this task In Progress until the shared cutover and its acceptance are verified.

## Legacy-write cutover — 9 November 2026

`DONUT_POLICY_PUBLICATION_REQUIRED=true` rejects new writes through the three old
policy PUT routes with `409 POLICY_PREVIEW_REQUIRED`. The new preview/publication
routes remain available. Only server deployment configuration can change this mode;
request fields cannot override it. The catalog reports `preview_required` or
`compatibility`, and the deployment receipt records the configured mode.

Previously committed review-policy submissions can still return their original
retained result after cutover when the same Admin retries the same submission and
body. This recovery path appends no policy or audit rows. Changed content under the
same ID still fails. Existing reads, histories, effective rules and financial
decisions are preserved.

The default remains compatibility mode until 67's migrated UI is accepted and the
deployment owner enables the setting. This change prepares that switch; it does not
activate it on the shared demo or claim universal enforcement before rollout. See
the API contract for the activation and verification steps.

## Verification

Focused tests cover trusted attribution, three appended versions including a return
to old values, complete transaction rollback after audit writes, unauthorized and
stale requests, database mutation rejection, migration of pre-existing rows and
audit chains, and PostgreSQL writer concurrency. Runtime-login tests cover denied
mutation and startup rejection after unsafe policy grants.

Cutover tests exercise all three old write routes, rejected client-supplied bypass
fields, permission checks, unchanged audit/history on rejection, retained legacy
submission recovery, and new frozen publication plus retries in enforced mode.
Compatibility-mode tests retain the current frontend's existing write contract.

Record exact local and CI results on the published commit in MR !94. SQLite does
not prove PostgreSQL TRUNCATE, advisory-lock or login/privilege guarantees. Staff
accounts and staff acceptance belong to 69 and are not completed by these checks.

## Historical planning note

The 7 November handoff used planning baseline `aa8e279` and combined mandatory
configuration with stronger identity/retention activation. Proposal v2 supersedes
that scope and the demo-baseline instructions. Earlier published history remains
available in Git and Jira.
