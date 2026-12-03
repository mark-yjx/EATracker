# EA-44: expected/actual/variance and exception review

Owner: the access maintainer. Parent: EA-10. The local 21 October integration binds comparison/investigation components to !54 on the full Case page. PostgreSQL/browser verification uses synthetic data; this revision is not pushed or deployed.


## Dependencies and first handoff

The task owner's 20 October design decisions and proposed service handoff are in [the comparison/investigation contract](../reconciliation-ui-contract.md). First slice: Above EA supplement comparison, exact nonzero differences, synthetic data and Operations investigation/finance follow-up. Final Reconciled confirmation and a future finance interface are deferred; retain the parent's undelivered criterion.

the rules maintainer's EA-43 / !54 owns actual-payment provenance and the authoritative reconciliation API. Agree expected basis, source identity/currency, coverage, matching/instalment policy and tolerance before interpreting discrepancies.

First produce a UI state table for equal, under, over, missing/unknown, partial coverage, ambiguous matching, loading, error and stale version. Keep unimplemented API states explicit. Coordinate workspace attention reasons with the interface developer's EA-46 / !55 and owner/next-action data with the case maintainer's EA-48 / !57.

## Acceptance criteria

- Display expected, actual and variance together with their basis, source and coverage. Unknown values are unavailable, never zero. Partial coverage cannot establish a missing payment.
- Explain highlighted exceptions in text and allow the user to inspect the matched source rows and unresolved ambiguity.
- Use the server's permission, version and resolution contract. Show conflicts and recover the latest state without silently discarding work. Resolution reason/history must remain auditable.
- Do not silently resolve, overwrite or close a case from a highlight. Follow all parent Story criteria for explicit reconciliation and closure.
- Preserve team boundaries, independent account context, calculations/history, accessible focus and the responsive Result layout.

## Delivery and verification

Reusable display and investigation components can be implemented independently. Bind live reads/writes after the API contract is available; integration completion depends on the real backend, not mocks. Before Ready, run typecheck/build and meaningful browser flows for the state table, permission denial and concurrent updates. the integration maintainer verifies the final integrated revision through EA-39 / !50 and aligns the English manual.

Per the task owner's instruction, the access maintainer's own changes do not require another member's review. Necessary CI and integration checks still apply. This is a workflow instruction for this delivery, not a change to project security or branch settings.

Original baseline: origin/main 4fb50c563052c1e08ae9712701c9ee9040f3cc2c. Integrated main 14d18542 on 20 October before implementing the new UI, preserving the workflow developer's account and session fixes. Neither this document nor a synthetic preview establishes real-backend integration, deployment or customer acceptance.
