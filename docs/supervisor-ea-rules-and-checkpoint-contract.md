# EA-7: Supervisor EA rules and independent checkpoints (proposal)

**Status: implementation in progress; business and production policy remains
unapproved and needs the access maintainer's review.** This branch now has the technical
foundation and a conservative supervisor rule lifecycle. The safeguards below
are implementation choices for the prototype, not confirmation of the open
business and operations decisions.

## Scope and invariants

- Add a distinct `ea_rule_admin` capability. `operations`, `account_admin`, and
  their combination do not imply it. It grants no account administration,
  Operations access, or cross-team Case access.
- Rule revisions are immutable. Create, supersede, validate, publish, and retire
  are explicit server-side actions; history is retained and each successful
  lifecycle action records actor, server time, reason, source, applicability,
  formula/rounding version, and validation evidence.
- Reuse the existing calculation formula, `Decimal` values, inclusive effective
  dates, and calculation snapshots unless the business owner approves a change.
  Never evaluate submitted executable formulas. An ambiguous overlap is never
  silently selected, and a rule change never recalculates an existing Case.
- Every rule lifecycle change writes the rule transition, ordinary
  `audit_events` row, hash-chain entry, and checkpoint outbox item in one
  PostgreSQL transaction. Any failure rolls the full transaction back.
- The independent checkpoint contains integrity metadata only, never Case or
  customer data. The guarantee is tamper evidence under the assumption that an
  attacker cannot administer the independently controlled checkpoint account;
  it is not a claim of absolute immutability.

## Proposed supervisor API

All routes require a current active session, CSRF on writes, and
`ea_rule_admin`; authorization is re-evaluated on every request.

| Method and path | Purpose |
| --- | --- |
| `GET /api/supervisor/ea-rules` | List immutable revisions and lifecycle state. |
| `POST /api/supervisor/ea-rules` | Create a draft revision with rate, effective dates, source reference, supported formula version, and reason. |
| `GET /api/supervisor/ea-rules/{id}` | Read one revision and its validation/lifecycle history. |
| `POST /api/supervisor/ea-rules/{id}/validate` | Record server-side validation evidence without editing the revision. |
| `POST /api/supervisor/ea-rules/{id}/supersede` | Create a new immutable revision linked to the replaced revision. |
| `POST /api/supervisor/ea-rules/{id}/publish` | Request publication using an expected lifecycle version; applies the approved checkpoint gate. |
| `POST /api/supervisor/ea-rules/{id}/retire` | Append a retirement transition with expected lifecycle version and reason. |
| `GET /api/supervisor/ea-rules/{id}/history` | Read immutable rule and audit-chain history. |

Use request models with `extra="forbid"`. Return stable 401/403/404/409/422
errors without reflecting submitted secrets. Stale lifecycle versions return
409 and the current safe state. Existing `GET /api/calculation-rules` remains
the Operations read contract and only exposes rules eligible under the
eventually approved publication policy.

The endpoint names and lifecycle split are a proposal. Preserve existing
calculation routes and response compatibility.

## Current implementation status

- Alembic `0010_ea_audit_chain` adds one stable chain identity, append-only
  ordered entries, and a transactional checkpoint outbox. Existing audit rows
  are deterministically backfilled as a baseline. That baseline does not prove
  pre-migration records were never changed; it provides an anchor for subsequent
  history.
- Each new ordinary audit event gets a chain entry and pending outbox row in the
  same database transaction. The serializer uses the proposal's versioned
  UTF-8 JSON/hash prefix, and chain verification compares both the digest and
  the corresponding immutable audit event.
- `backend/app/modules/audit/worker.py` delivers pending entries. It requires
  explicit credentials and endpoint configuration, uses no SDK default
  credential chain, requires bucket versioning, writes conditionally, and only
  records an anchor after version-specific read-back succeeds.
- `backend/app/modules/audit/verify_checkpoints.py` verifies the local chain and
  checks every recorded object version against the current latest version. It
  also inventories independently retained versioned checkpoint keys before
  trusting the database: a missing/reset chain identity, unexpected chain, or
  external sequence beyond the local head is reported as a conflict. Failure
  to read the external inventory is reported as unavailable (fail closed). The
  explicit Moto settings are in `deploy/compose.checkpoint.yaml`; start the
  fixture as described in `dev/checkpoint-mock/README.md`.
- Runtime grants now permit chain SELECT/INSERT, read-only chain metadata, and
  outbox SELECT/INSERT plus column-scoped delivery updates. Production runtime
  checks verify these privileges. Cloud account, endpoint and retention setup
  remain deferred.
- Capability `ea_rule_admin` is provisioned explicitly and is not implied by
  Operations or account administration. Supervisor routes re-check the
  authenticated capability on each request; writes use the existing session
  CSRF protection.
- Alembic `0011_ea_rule_lifecycle` adds immutable rule provenance/formula
  metadata and append-only lifecycle history. Create, validate, publish,
  retire, and supersede are audited and version-checked; lifecycle conflicts
  return a safe conflict instead of mutating an earlier revision.
- New revisions require source reference and reason. Validation evidence is
  server-generated, and publication currently requires `confirmed` business
  validation. Publication first records `publish_pending`; the revision is
  calculation-eligible only after its matching checkpoint outbox entry is
  anchored. Existing provisioned rules without lifecycle history retain their
  legacy eligibility for compatibility.
- Rule selection excludes pending, unanchored, retired, and otherwise
  ineligible revisions. The prototype rejects overlapping active or
  publication-pending periods rather than silently selecting one. Checkpoint
  status and immutable lifecycle history are exposed to the supervisor UI.
- The frontend has a capability-gated EA rule management page for creating
  immutable revisions and recording validation/publication/retirement actions.
  This is prototype integration, not shared Demo acceptance.
- This branch currently names its migration `0010_ea_audit_chain`; the case maintainer's
  import work also uses `0010_case_imports`. These independent branches need a
  coordinated linear migration order before both can be merged; this branch
  does not merge the import feature or claim that combined migration history is
  resolved.

The 10-minute/100-entry global unanchored bound and outage behavior are not
implemented. The current prototype only gates new rule eligibility on that
rule's checkpoint; it does not claim the proposed global audited-write bound.
This limitation and the business-policy decisions below remain review items.

## Proposed persistence and transaction design

- Extend `user_capabilities`' allowlist through a forward-only Alembic
  migration; update all server-side provisioning/test fixtures and production
  privilege checks. Never introduce a general capability-editing API.
- Keep calculation rate rows append-only. Store rule source and formula
  metadata on the revision; store validation results and lifecycle transitions
  as append-only records so validation/publication/retirement do not mutate old
  rule values.
- Extend the audit schema with chain identity, sequence, predecessor digest,
  encoding/hash version, and digest in a dedicated append-only chain-entry
  table referencing the existing audit event. The existing audit event remains
  the human-readable business record.
- Serialize chain appends with one PostgreSQL transaction-scoped advisory lock
  (and `BEGIN IMMEDIATE` in SQLite tests). Allocate the next sequence and append
  the event, chain entry, rule transition, and checkpoint outbox record in the
  same caller-owned transaction. Add uniqueness constraints for chain/sequence
  and audit-event identity.
- No mutable “latest hash” pointer is authoritative: derive the head from the
  append-only entries under the lock. Runtime grants are limited to the exact
  needed reads/inserts and outbox delivery-state updates; rules and chain
  history remain protected from UPDATE/DELETE/TRUNCATE. Owner/admin access is
  outside the application threat boundary.

## Canonical audit encoding (technical proposal)

Use canonical JSON (RFC 8785/JCS) after converting every `Decimal` to a
normalized base-10 string. Reject floats, non-finite decimals, unsupported
values, and non-UTC/naive timestamps. Encode UTC timestamps in a single
RFC 3339 representation with fixed microsecond precision; encode UUIDs in
lowercase hyphenated form; encode dates as `YYYY-MM-DD`; retain Unicode text as
UTF-8. The canonical event object contains:

```json
{
  "encoding_version": "donut-audit-jcs-v1",
  "chain_id": "<lowercase UUID>",
  "sequence": 1,
  "previous_hash": "<64 lowercase hex characters or 64 zeroes for genesis>",
  "event_id": "<lowercase UUID>",
  "entity_kind": "ea_rule",
  "entity_id": "<immutable rule revision ID>",
  "event_type": "ea_rule.created",
  "actor_user_id": "<lowercase UUID>",
  "occurred_at": "<UTC RFC 3339, fixed microseconds>",
  "before_values": {},
  "after_values": {},
  "reason": "<non-secret reason>"
}
```

Compute `event_hash = SHA-256(UTF8("DONUT-AUDIT-EVENT\\0v1\\0") ||
canonical_event_bytes)`. Store the exact canonical bytes (or lossless UTF-8
text) and lowercase hex digest. A verifier must reject non-canonical bytes,
unsupported versions, sequence gaps/reordering, event-row mismatches,
predecessor mismatches, and digest mismatches. Pin test vectors for genesis,
Unicode, Decimal strings, and timestamp normalization before implementation.

## Checkpoint object contract (technical proposal)

Place a checkpoint behind an object-storage adapter. Development uses an
explicit Moto S3 endpoint; production credentials and endpoint are explicit
configuration only. No SDK default credential chain or fallback to real AWS is
allowed in local/test mode. Never put object-store credentials in the business
database or API response.

Each deterministic checkpoint document contains only:

```json
{
  "checkpoint_format": "donut-audit-checkpoint-v1",
  "checkpoint_id": "<UUID derived or allocated once for this chain sequence>",
  "chain_id": "<lowercase UUID>",
  "sequence": 1,
  "head_hash": "<64 lowercase hex characters>",
  "encoding_version": "donut-audit-jcs-v1",
  "hash_algorithm": "sha-256",
  "created_at": "<UTC RFC 3339, fixed microseconds>"
}
```

Use a unique object key including chain ID, sequence, and head hash; enable
bucket versioning and Object Lock in real-store acceptance. Retries first read
and verify the deterministic object; they must not silently accept a conflicting
body, a newer conflicting version, or a delete marker. Record the returned
object version ID and only mark delivery `anchored` after read-back verification.
The durable outbox is at-least-once; delivery is idempotent by checkpoint ID and
content. Verification reports `pending`, `anchored`, `missing`, `conflict`, or
`overdue` explicitly and distinguishes the locally verifiable unanchored tail
from externally anchored history.

## Policy proposals for review (not approved)

The following are the decisions the access maintainer must review before the dependent
publication and outage behavior is finalized:

| Decision | Current state | Proposed starting point | Consequence to confirm |
| --- | --- | --- | --- |
| Rule scope | Open; existing calculator selects from one shared date-based rule set. | Keep rules global/shared for the prototype; do not add team-specific rates. | A future team scope needs an explicit migration and selector contract. |
| Rate source/provenance | Open; do not invent production EA rates. | Require a human-readable authoritative source/reference and reason for each new revision; a supervisor-entered demo value is visibly non-production. | Identify who validates the source and what source material may be stored. |
| Date applicability | Existing calculator uses inclusive dates and requires one rule to cover the whole engagement. | Preserve inclusive boundaries; reject publication when a conflicting overlap would make selection ambiguous; keep cross-rule engagements `review_required`. | Confirm whether a split across rule periods is ever valid. |
| Formula and rounding | Current calculation contract is formula v1 with `ROUND_HALF_UP` to cents. | Reuse it; a future formula is a separately versioned server-supported implementation. | Confirm no rule-specific formula/rounding variation is required. |
| Publication gate | Open. | Fail closed: a revision is not calculation-eligible until its checkpoint is read back and verified as anchored. | Publishing waits for object storage; existing anchored rules remain usable during outage. |
| Maximum unanchored window | Open; task requires a finite, monitored bound. | Proposed bound: 10 minutes **and** at most 100 chain entries; stop all new audited mutations at the first exceeded bound until delivery recovers. | Bound affects availability of Case/account writes as well as rule writes if all audit events share one chain. Confirm whether the bound is time-based, count-based, or both. |
| Store outage behavior | Provider/account/retention and policy are open. | Keep committed outbox entries durable; do not report them as anchored; allow ordinary audited writes only within the approved unanchored bound; block rule publication while unavailable; preserve last anchored active rules for calculation. | Confirm whether draft/validation/retirement may proceed during outage and what users see. |
| Checkpoint cadence | Open. | Attempt after every chain entry; coalesce only if the access maintainer explicitly accepts the larger unanchored window. | Per-entry writes cost more but simplify recovery and reduce the tail. |

The numerical `10 minutes / 100 entries` suggestion is a review proposal only,
not a selected production limit. No real AWS bucket/account, region, credentials,
retention period, CI cloud access, or shared Demo resource is authorized by this
proposal.

## Review gate and implementation order

1. Review the endpoint/schema and canonical/checkpoint formats, including pinned
   test vectors.
2. Confirm rule scope, rate provenance, date overlap, and cross-period behavior.
3. Approve publication gate, maximum unanchored window, outage behavior,
   checkpoint cadence, provider/account, region, and retention ownership.
4. Coordinate the single Alembic head with the case maintainer's import migration work before
   merging either branch.
5. Complete PostgreSQL tamper, rollback, concurrency and Moto recovery tests,
   including a policy decision for the proposed global unanchored bound.
6. Review the prototype lifecycle and frontend integration; real-store
   acceptance still requires approved ownership, account, and retention setup.

Until these gates are met, this document is a design proposal and no Jira
acceptance criterion, real-cloud validation, or shared Demo deployment is
claimed complete.
