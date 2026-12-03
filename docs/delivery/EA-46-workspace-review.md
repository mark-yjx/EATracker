# Inline workspace review: implementation handoff

Owner: the interface developer. Jira: EA-46, under EA-45.

Status, 21 October 2026: locally integrated with !54/!58 payment review and !57 current-action data. Five focused PostgreSQL/browser checks pass, including single expansion, retained pagination, slow/error responses and a 390px viewport. Remote CI, independent acceptance and deployment remain outstanding.

## Outcome

Only one Case expands at a time. The read-only top row shows owner, current action and sourced deadline; the lower area shows saved amounts, attention reasons and finance follow-up. A footer opens the full Case page. Sydney date rollover triggers a fresh server read.

Operations can inspect a routine Case in the workspace without losing search, filters, pagination or position. A Case needing investigation still opens its full details. The workspace explains which records need attention using available evidence.


## Scope and acceptance

- [x] Add explicit expand/collapse controls to real workspace Cases, with keyboard support, `aria-expanded`, predictable focus and narrow-screen wrapping.
- [x] Keep route, search, filters, page and scroll context; opening or closing one row must not silently reset the view.
- [x] Fetch authorised Case data with per-row loading, empty/error and retry states; prevent stale responses from appearing under a different row.
- [x] Show compact relevant fields and a full-details link without duplicating the entire Case editor.
- [x] Present blocker reasons and missing inputs from real data. Keep summaries consistent with the same search/team filters.
- [x] Consume reconciliation exceptions and due-risk fields only after their owning API contracts exist; explicitly distinguish unknown or unavailable data.
- [ ] Reuse the workflow developer's shared stage mapping when available. Avoid overlapping edits to Case calculation/workflow components.
- [ ] Preserve multi-user permissions, existing imports, draft recovery and Sydney timestamps.

## Handoffs and verification

Coordinate stage styling with the workflow developer (the sibling task under EA-45). the rules maintainer owns reconciliation findings through EA-43 / !54; the case maintainer owns the responsibility/due-risk contract under EA-11 and EA-14. Initial inline review and blocker/missing-input presentation can proceed independently of those new APIs.

Before Ready status, provide typecheck/build, focused browser coverage for retained filters/page/focus, slow/error responses, independent users and real backend access denial, plus viewport/zoom evidence. the integration maintainer extends independent acceptance in EA-39 / !50.

This branch does not implement a payroll policy, calendar, payment reconciliation engine or automatic assignment. Deployment and customer acceptance remain separate.

The summary does not invent a whole-list attention total: the existing blocked count remains the authorised filtered backend aggregate. Unknown payment data remains visible, and follow-up or action completion does not change Case stage or financial findings.
