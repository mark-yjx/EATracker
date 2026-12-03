# EA-58 — first UI integration version

Owner: the workflow developer. Source branch: `feat/EA-58-case-review-insights-ui`.
Task: !72 / EA-58. Baseline: `0ae17bb` (main ancestor `e669894`).

This is a partial frontend delivery for integration, not a completed business feature.
02 and 03 currently contain task briefs, not approved HTTP contracts. No backend
route, permission, default threshold, equality rule or restore action is invented.
Existing Insights presets, custom inclusive Sydney ranges and Update history are
retained from !68; they are not claimed as new work.

## Preview

From `frontend`, use Node 22.12+ below 23 and pnpm 10.34.3:

```sh
pnpm install --frozen-lockfile
pnpm exec vite --host 127.0.0.1 --port 5184 --strictPort
```

Open `http://127.0.0.1:5184/review/phase2`.
The route exists only in development. Its synthetic services make no HTTP requests,
store changes only in memory, and reset on reload. The page explicitly labels its
data and permissions as examples. Preview these scenarios:

- Read-only user: no deprecation or configuration write controls.
- Explicit deprecation permission: reason, confirmation, saved Deprecated state,
  original stage, actor/time and retained Update history.
- Show Deprecated record: inspect the retained-record presentation without enabling
  any executor permission. There is no restore, hard delete or purge control.
- Explicit settings permission + confirmed fixture: validate decimal input,
  require a reason and display values/audit reference returned by the adapter.
- Awaiting confirmation: existing review policy remains in force; no editable rule.
- Simulated save failure: retain inputs, stop repeated writes and require a fresh read.
- Required/not-required/pending server review decisions: the UI never calculates
  review eligibility from a browser amount.

`Phase2Preview.tsx` contains deliberately fictional fixtures. In particular,
`123.45` and `greater_than_or_equal` are demonstration data, not proposed policy.

## Component and adapter boundary

`frontend/src/phase2/contracts.ts` is a **proposed frontend model**, not a final API.
`Phase2Services` is dependency injection: it has no default URLs or production mock.
02/03 should map their confirmed schemas into this model using the existing
`api/http.ts` client, session/CSRF handling and error envelopes. Coordinate changes
to shared API/model files with their owners rather than copying backend models.

05 can provide the adapter inside the authenticated identity/team boundary:

```tsx
<Phase2Provider key={identityAndTeamScope} value={confirmedServices}>
  <CaseRouteApp />
</Phase2Provider>
```

`CaseDetailsPage` already wraps its current record in `CasePhase2Boundary`.
Without a provider the existing main flow is unchanged. **Do not deploy backend
deprecation with the old flow:** mount the approved adapter and complete full
integration before enabling the backend transition. With an adapter, lifecycle
loading/failure/version mismatch blocks the editable view. The action is locked
while details/workflow/calculation operations are in progress. Deprecated records
show retained read-only values, locked payment/evidence review and Update history.

Mount `ReviewSettingsPanel services={confirmedServices}` in 05's settings entry
only after server-reported settings-view authorization. The component additionally
uses server `canEdit`; a sysadmin-looking client role alone never grants a write.
The preview's navigation/scenario controls are not production navigation.

## Fields needed from each owner

| Owner | Needed for integration | Current implementation / remaining decision |
| --- | --- | --- |
| 01 / the access maintainer | Executor authorization, configuration-view/edit permissions, error/audit conventions | Explicit booleans only; executor role and restore remain undecided. |
| 02 / the rules maintainer | Configuration GET/write, version, audited persisted response; Case evaluation | Model supports confirmed basis/currency/boundary, decimal threshold, version and audit reference. Confirm actual types/routes, amount scale/limit, zero handling, boundary and below/equal/above examples. No client-side evaluation. |
| 03 / the case maintainer | Lifecycle GET/transition, Case version, original stage, actor/time/reason; retained evidence/history reads | Model expects matching Case id/version/stage, optimistic version and a submission token. Confirm HTTP methods, idempotency semantics, error codes and Deprecated read permissions. |
| 05 / the interface developer | Provider wiring in authenticated scope, settings entry, Deprecated list/detail navigation | Existing details hook is ready. List filtering and history search remain with 05/03. Settings placement and navigation are not duplicated here. |
| 06 / the integration maintainer | Real permission/queue/history integration tests and regression scenarios | New tests cover UI permissions, conflicts, stale responses and synthetic desktop/mobile flows. Real services, migrations, cross-team isolation and metric exclusions still need integration testing. |

Availability fields: `caseId`, `version`, `state`, `originalStage`, `deprecatedAt`,
`deprecatedBy`, `reason`, `permissions.canDeprecate`.
The original business stage is independent of availability; never use Deprecated
as a stage value. The adapter must preserve team scope and reject inconsistent
records. Returned transition version must advance; repeated submissions must not
create duplicate events. UI transport failures require a fresh authoritative read
and never silently resend.

Configuration fields: `version`, `confirmed`, `amountBasis`, `currency`, `threshold`,
`boundary`, `permissions.canEdit`, `updatedAt`, `updatedBy`, `auditReference`.
Configuration values remain decimal strings. Temporary UI validation accepts
positive amounts up to 12 whole digits and two decimals, plus a 1–1000 character
reason. These are integration constraints to confirm with 02, not business policy.
Server validation remains authoritative. Successful saves must return a newer
version and an audit reference; drafts never replace the saved summary optimistically.

Evaluation fields: Case id/version, configuration version, server decision and
explanation, optional evaluated amount/currency and independent-reviewer indication.
Stale Case decisions show a refresh warning. `not_required` only concerns the
additional threshold review: it never bypasses blocker/payment/evidence controls.
Final configuration freshness and existing approval workflow integration remain
with 02's contract; no new approve button is added here.

## Verification and remaining gaps

Actual local checks for this version:

- TypeScript `tsc --noEmit`: passed.
- `vite build`: passed; existing large-bundle warning remains.
- `vitest run`: 57 files / 347 tests passed, including 21 new Phase 2 tests and the
  existing Insights range/stale-response regression tests.
- Production assets checked: synthetic preview text/fixtures are excluded.
- Browser harness: `PHASE2_BROWSER_CHANNEL=chrome pnpm exec playwright test
  --config playwright.phase2.config.ts`: 2 passed (1440px and 390px), no horizontal
  overflow, JavaScript errors or backend requests. Used installed Chrome headless;
  Playwright's bundled browser was unavailable. In PowerShell set
  `$env:PHASE2_BROWSER_CHANNEL='chrome'` before the command; CI can use its default
  installed Playwright Chromium without that variable.

Screenshots: desktop settings,
mobile Deprecated state.

Local environment used Node 24.16.0 rather than the repository's required Node 22;
rerun required CI under its pinned toolchain before merge. No backend tests or
migrations are added or claimed. Real endpoint integration, backend permission
checks, cross-team isolation, current-queue exclusions, server rule boundary
verification, full browser integration, independent review and required CI remain
outstanding. No deployment, client acceptance or team notification was performed.
