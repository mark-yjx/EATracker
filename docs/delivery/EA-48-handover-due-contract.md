# EA-48: handover and next-action/due-risk contract

Owner: the case maintainer. Parent: EA-11; coordinate EA-14.
This document preserves the initial handoff. The subsequent implementation is documented in [the handover API](../case-handover-api.md) and 21 October client-feedback guide.


## First handoff

Document the request/response and synthetic examples for owner, next action, due date and risk reason. State each field's source, null/unknown representation, version, permission and error semantics. the interface developer consumes the workspace fields in EA-46 / !55; the access maintainer integrates reconciliation under EA-44.

Confirm who has the agreed supervisor-transfer permission. The prototype restriction does not establish a client-approved system role. Preserve the existing Story's acceptance criteria.

## Implementation acceptance

- Require the agreed transfer permission, an active eligible same-team recipient, a reason and the current case version.
- Save owner and history atomically. History includes previous/new owner, actual actor, server timestamp and reason. Preserve stage, blocker and shared visibility.
- Reject unauthorised, inactive, ineligible, cross-team and stale transfers without partial writes.
- Expose the next action and its responsibility without guessing a business rule from UI labels.
- Due/pay-cycle risk requires an explicit source, timezone and agreed threshold policy. Document Sydney-time display/date semantics. Unknown data stays unknown; missing actual-payment data does not establish missed payment.
- Coordinate any schema changes with the current migration head and reconciliation !54.

## Verification and limits

Use meaningful PostgreSQL tests for permission, concurrency, rollback, attribution and boundary dates, then integrated browser evidence through the integration maintainer's EA-39 / !50. Keep mocks separate from acceptance.

Calendar integration, payroll execution, new access grants and automatic closure are outside this first slice. Retain unresolved business decisions explicitly.

Baseline: origin/main 4fb50c563052c1e08ae9712701c9ee9040f3cc2c. This commit adds only the handoff document; no feature completion, runtime-test result, deployment or customer acceptance is claimed.
