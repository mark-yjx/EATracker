# 68 → 66 activation gate: proposed contract

Status: **proposal for review with the access maintainer (66 owner). Not implemented.** No
effective-policy behaviour changes until this is agreed and tested. Refs AC3 of
EA-68: "write/read-back/retention failures cannot activate a pending policy".

## Today

`review_policy/effective.py::effective_row` picks the highest version whose
`coalesce(effective_at, created_at) <= now`. 68 only reports
`scheduled_policies[].evidence_ready`; nothing holds a scheduled revision back.

## Proposed rule

Add one setting, `DONUT_POLICY_EVIDENCE_GATE`, `off` (default) or `enforce`.

- `off`: unchanged 66 behaviour. 68 keeps reporting readiness only.
- `enforce`: a **scheduled** revision (one published with a future `effective_at`)
  takes effect at

  `activates_at = max(effective_at, proof.verified_at)`

  where `proof` is that revision's evidence proof with
  `assurance = locked_retention_verified` and `retain_until >= effective_at`.
  Until such a proof exists, `effective_row` skips the revision and the previous
  effective revision stays in force.
- An **immediate** publication (no future `effective_at`) is not gated. The
  publication itself is the activation, and its evidence is retained afterwards and
  reported as usual. This keeps 66's current immediate flow unchanged.

Proofs are insert-only, so once a revision is activated it stays active: a later
failed verification is reported (status, bulletin) but never switches a policy back.
This keeps the effective policy deterministic for a given `now`, which 66's
previews, Case evaluation and history rely on.

## Storage modes

| Gate | Storage | Behaviour |
| --- | --- | --- |
| `off` | any | Not gated (today) |
| `enforce` | `disabled` | Refused at startup: a gate that can never open is a misconfiguration |
| `enforce` | `moto` | Refused outside `environment=test`. In tests, `mock_only` proofs satisfy the gate so the path can be exercised; it is never accepted in a deployment |
| `enforce` | `s3` | Gate opens only on `locked_retention_verified` proofs |

## Failures and retries

- Write, read-back and retention failures leave the job pending; the revision stays
  held. Each worker run retries; the first successful proof after `effective_at`
  activates it, with `activates_at` set to the proof time.
- Held revisions are shown in `GET /api/policy-evidence/status` as
  `scheduled_policies[]` with `activation: "held"` and a reason:
  `evidence_not_recorded`, `evidence_pending` (plus `last_error_code`,
  `attempts`), or `evidence_not_locked`. Once active: `activation: "active"` and
  `activates_at`.
- A verification `conflict` does not activate a held revision and does not
  deactivate an active one. It is reported, and the bulletin records it.
- Bulletins report a held revision in the week it was recorded and its
  activation time once known.

## Changes needed in 66 (the access maintainer)

1. `effective_row(db, model, now)` gains the gate check, by calling a 68 function
   `evidence.activation(db, kind, version, now) -> (active: bool, activates_at)`
   when the setting is `enforce`. The query stays the same when it is `off`.
2. `require_no_pending_revision` already blocks a second scheduled revision. While a
   revision is held, should an Admin be able to replace it, or must storage be fixed
   first? **Decision needed.** Proposal: no silent bypass; if replacing is wanted, add
   an explicit, audited "withdraw scheduled revision" in 66.
3. Preview impact for a held revision is evaluated at `effective_at`, as today.

## Tests to add when agreed

- `off`: the existing 66 tests are unchanged.
- `enforce` + no proof at `effective_at`: the previous revision stays effective. Once
  the proof exists, the new revision is effective and `activates_at` equals the proof
  time.
- `enforce` + failing store: stays held across retries, and status shows
  `evidence_pending` and the error code.
- `enforce` + proof, then a verification conflict: stays active and the conflict is reported.
- Startup refuses `enforce` with `disabled`, and with `moto` outside tests.
- An immediate publication is not gated.
- Case evaluation, previews and history read the same effective policy for the same `now`.

## Open decisions (not assumed)

Gate default for the shared demo (`off` proposed), withdrawal of a held revision,
and the deployment decisions already listed in the evidence contract (custody,
retention period, bulletin start date and run time).
