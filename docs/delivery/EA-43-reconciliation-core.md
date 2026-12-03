# Actual payments and reconciliation: implementation handoff

Owner: the rules maintainer. Jira: EA-43, under EA-10; actual-payment ingestion remains EA-9.

Status: local implementation and verification complete; GitLab publication is pending, 20 October 2026. The branch was last synchronized with `origin/main` at `14d1854`; a fresh fetch is still required before publishing because DNS resolution for GitLab failed. The backend and interface contract align with the current !58 handoff. GitLab CI and independent integration acceptance remain outstanding.

## User outcome and source

Operations can inspect the expected amount, recorded actual payment and explained variance, then review exceptions without changing payroll records.


## First handoff

Before implementation depends on a business interpretation, agree a small request/response contract with the access maintainer and the case maintainer. Record:

- Which expected amount is compared: agreed total, Base EA or Above EA; its saved calculation and rule version.
- Actual-payment source reference, stable row identity, currency, period/cutoff and whether coverage is complete.
- Matching keys and supported instalments; ambiguous allocations stay unresolved.
- Variance sign, decimal precision, tolerance and rounding. A zero tolerance used for synthetic tests is not a client-approved business rule.
- How corrections and reviewed resolutions retain previous evidence.

The confirmed request/response handoff is documented in [Actual-payment comparison and Ops investigation API](../actual-payments-api.md). Its projection was checked against !58's current TypeScript declarations and handoff on 20 October 2026. Comparison runs are explicitly triggered by `POST /api/cases/{case_id}/reconciliation/runs`; `GET /api/cases/{case_id}/reconciliation` never creates a result. Expected is fixed to the saved Above EA supplement. The backend uses the versioned exact Payment-ID reference rule, classifies source rows and sums canonical instalments, and only exposes a definitive variance for complete, compatible evidence. Ops investigation history is append-only and cannot alter a comparison or Case state. The current !57 branch has contract documentation only and no migration; re-check its latest state before integrating.

the organization-hosted integration is outside the agreed project boundary. Start with explicitly labelled synthetic or supplied de-identified data; do not imply access to a live payroll feed.

## Implementation acceptance

- [x] Persist actual-payment provenance and deterministic matching evidence; do not silently allocate one row to multiple obligations.
- [x] Return expected amount, actual amount or unknown, variance or unknown, basis/version, coverage and an explained exception state.
- [x] Treat absent actual data as unknown, not zero or proof of a missed payment; zero is returned only for complete Above EA coverage with currency, period and cutoff.
- [x] Preserve source records, previous runs and actor/time/reason/evidence for an investigation entry.
- [x] Enforce Operations capability and team scope on every read/write; reuse session and CSRF controls.
- [x] Keep one migration head and cover upgrade preservation in migration tests; final full-suite verification remains in progress.
- [x] Prevent duplicate rows/findings on retry and concurrent requests; maintain atomic writes and audit records.
- [x] Append Ops investigation statuses/notes/evidence with submission idempotency, optimistic version checks and stale-run rejection; never close a Case.
- [x] Keep both manual and automatic Reconciled actions, Finance integrations and parent-Story closure acceptance out of scope for this delivery.

## Evidence and handoff

Local verification (20 October 2026): Ruff format, Ruff lint, Pyright and OpenAPI export passed; a clean PostgreSQL 17 upgrade to `0013_actual_payment_imports` and `alembic check` passed; the full PostgreSQL 17 backend suite reported 569 passed, 1 SQLite-specific test skipped and 1 TestClient dependency deprecation warning, with the real local Moto checkpoint service; the exact-money SQLite regression passed separately. The focused reconciliation API suite reported 18 passed; reconciliation plus migration-preservation tests reported 22 passed. Re-run checks on the final pushed SHA and record its GitLab pipeline link here. The PostgreSQL migration regression seeds a pre-existing calculation and verifies its exact saved amounts, rule version, Case, import reference and audit chain survive upgrade from each published baseline. the integration maintainer owns independent acceptance in EA-39 / MR !50; developer tests remain the rules maintainer's responsibility.

Estimated !58 integration: one working day for the first end-to-end synthetic-data wiring of the comparison read, explicit run trigger, investigation save and conflict/lost-ack recovery, starting after this branch is pushed and its CI passes. Reserve another half working day for joint fixes discovered in the frontend/API session. This is a planning estimate, not real finance-data or customer acceptance; the integration maintainer's independent integration remains a separate step.

Merge order: core contract and API, then the access maintainer's comparison/review UI, then independent end-to-end acceptance. Keep this MR Draft until implementation and required checks are complete. Shared Demo deployment and customer acceptance are separate delivery steps.
