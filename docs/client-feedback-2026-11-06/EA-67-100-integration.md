# !95 / !100 Settings integration — EA-67 and 69 handoff

**Delivery update — 10 November 2026:** the final combined implementation is merged into `main` `e5a00859`; CI #3263072 and deployment #6322497 passed. See verified integration and rollout record. Earlier pending CI/merge/deployment statements below are historical. Personal reviewer sign-offs are preserved as recorded. Staff/client acceptance, shared legacy-write cutover and the unfinished governance extension remain open.

10 November 2026 (Australia/Sydney). Implementation owner: the workflow developer. Shell owner: the interface developer (`z0000002`). Backend integration review requested from the rules maintainer (`z0000007`) and the access maintainer (`z0000003`); independent acceptance remains with the integration maintainer (`z0000006`).

## Combined implementation and conflict resolution

**Combined commit: `13db757f7f594ea946bc256e1310be76fade8028` on !95.** It merges !100 at `783c5717fa9051ae089611a9cd7489542a988cbe` with !95's additional responsive acceptance tests (`3b5f137`). The old review reference `3f3cb34` was already followed by the interface developer's merge `f55da41` and navigation correction `6ba6e9e`. Those existing resolutions are retained, rather than recreating or overwriting the shell work. !100's branch was not changed.

| Reviewed conflict | Retained combined behavior |
| --- | --- |
| `frontend/src/PrototypeApp.tsx` | Responsive shell, icon rail, phone More navigation and Settings & Policies route/icon remain together. |
| `frontend/e2e/auth-ui.spec.ts` | Exact ordered links retain Workspace / Imports / Payroll / Insights, Accounts where permitted, and Settings & Policies. Capability refresh and direct-link denial assertions remain. |
| `backend/app/modules/cases/financial.py` | 62's `queue_refresh` remains in `payment_impact`; routine structured action/default-reason behavior remains. Financial receipts retain `{**snapshot, "policy_versions": _policy_versions(db, now)}` from 66. Existing version guards, immutable events and effective-policy behavior remain. |

The combined production `backend` and `frontend/src` trees are unchanged from !100's `783c571`. This follow-up authors acceptance coverage and integration documentation, not a replacement assessment engine or policy API cutover. the rules maintainer and the access maintainer must still review the combined backend resolution; passing tests do not stand in for that approval.

## Verification on the combined content

- **24/24 browser tests passed, no skips:** `auth-ui.spec.ts` (11), `layout-after-load.spec.ts` (1), `policy-dashboard.spec.ts` (12). The final complete run uses the exact combined commit above and a fresh isolated PostgreSQL schema. Browser JUnit.
- **50/50 PostgreSQL API tests passed, no skips:** `test_policy_publication.py`, `test_policy_history_protection.py`, `test_payment_assessment.py`. These execute the same backend tree retained by the combined commit. Coverage includes stale/expired preview rejection without audit/publication side effects, real writer serialization, immutable policy history, effective policy versions in retained financial receipts, and idempotent/rollback-safe assessment refresh. Backend JUnit. The existing Starlette TestClient deprecation warning is non-failing.
- Frontend typecheck and production build passed. The existing bundle-size warning remains. The 9 November tests of the same combined production UI (507 unit/component tests and 47 payment/Phase 3 browser checks) are previous evidence, not newly rerun tests in this follow-up.

At **1280, 768 and 375px**, Admin reaches Settings through the actual combined shell, previews an exact AUD threshold change, explicitly acknowledges it, publishes and reloads the saved effective version. Operations sees the saved history, has no edit controls and receives a real 403 on a preview-write attempt. The independent verification/bulletin panel remains explicitly **not connected** at every width.

The added three-width expiry checks use the real API's frozen preview and expiry timestamp. Advancing only the browser clock beyond that timestamp disables confirmation and acknowledgment, retains entered values, sends no publication request and leaves effective/latest versions unchanged. The separate PostgreSQL API expiry case advances the application's test clock by 901 seconds and verifies an actual publish request is rejected with `POLICY_PREVIEW_STALE`; no server protection is bypassed or shortened. The first browser run found an ambiguous new checkbox locator; it was narrowed to the exact acknowledgment, then the entire 24-test scope passed in a clean schema.

Stale previews are tested at all three widths by changing the real open-Case set through a second session. The saved draft remains, the stale confirmation is refused, and a fresh preview plus acknowledgment is required. Scheduling publishes once, then reloads at all three widths: the scheduled revision stays separate from the current effective rule, and its retained history has no edit/delete/publish controls. This avoids repeatedly creating incompatible pending revisions as a test fixture.

| Width | Exact change preview | Expired preview |
| --- | --- | --- |
| 1280 | Preview | Expired |
| 768 | Preview | Expired |
| 375 | Preview | Expired |

Commands from the combined checkout:

```text
# frontend
corepack pnpm typecheck
corepack pnpm build
playwright test --config ../../playwright-combined67.config.cjs --project=integration
# backend, with TEST_DATABASE_URL targeting only the disposable PostgreSQL instance
python -m pytest tests/test_policy_publication.py tests/test_policy_history_protection.py tests/test_payment_assessment.py -q --junitxml=../../combined67-backend.xml
```

The workspace-only browser launcher selects the three named specs, installed Chrome, one worker, no retries, Vite preview at 4173 and the real API at 8000. The backend uses PostgreSQL 17.5, a fresh migrated synthetic `donut_e2e` schema and ordinary seed accounts; pytest separately provisions disposable schemas. Environment: Windows, Node 24.16.0, Python 3.13.15. Independent reproduction can use the repository's committed `playwright.config.ts` with the three named specs and its standard disposable backend setup. Use the CI-supported Node 22/Python 3.12 environment for CI parity. The original publication/access checks use real business responses; only the existing catalog-outage and delayed-layout tests deliberately interrupt/delay reads.

## CI and review handoff

Use the current !95 pipeline page for this source branch, and !100 pipelines for the interface developer's upstream branch. Match the pipeline SHA to the combined implementation or subsequent documentation-only commit. This replaces the old standalone-revision CI-wait description. The authenticated CI status is not observable in this session, so no passed/failed remote result is inferred from an MR link or from local tests. Pushing this handoff requests the normal !95 MR pipeline.

the integration maintainer should use `13db757f7f594ea946bc256e1310be76fade8028` plus these reports for EA-69 and record independent acceptance separately. the interface developer retains shell/navigation ownership; the rules maintainer and the access maintainer retain assessment/policy backend review. The remaining 66 API cutover stays with the access maintainer. Keep !95 Draft until integration acceptance and reviewer sign-off are recorded.

## Jira update prepared; authenticated application still required

EA-67 is implementation in review, not Done. The prototype in !99 supersedes the old design wait. The intended Jira update is to remove only that obsolete design flag/blocker, move To Do to the workflow's review state (or In Progress if it has no review state), and record:

> Settings is integrated with !100 in !95 at 13db757. Shell/Settings navigation and both 62 assessment refresh and 66 receipt/version data are retained. Real PostgreSQL verification passed: 24 shell/Settings browser checks, including 1280/768/375px exact Admin publication, read-only Operations, stale/expired preview refusal, scheduled/current separation and immutable history; 50 backend API checks passed. Await the interface developer/the rules maintainer/the access maintainer integration review and the integration maintainer's independent EA-69 acceptance. The !99 prototype is shared; the former design-wait blocker is obsolete. This task is not Done.

Jira has **not** been changed from this session: the Atlassian integration is not connected. Apply this prepared update only after reading the authenticated issue and available transitions; retain unrelated blockers and dependencies.

!96's independent retention and bulletin implementation remains unavailable. The UI continues to distinguish a recorded/effective policy receipt from verified external retention and immutable bulletin publication. No retention proof, bulletin service, policy gate or 66 API retirement was invented by this integration.
