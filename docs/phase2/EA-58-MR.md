## Jira

- EA-58, Phase 2 / 04.
- Dependencies: EA-55 permissions; EA-56 configuration/evaluation API;
  EA-57 lifecycle/history API; EA-59 navigation; EA-60 acceptance.

## Changes

First frontend integration version: Deprecated status/confirmation and retained
read-only details, threshold settings and server-driven additional review prompts.
No executor role, threshold default or restore permission is inferred. Changes
only appear in the production Case flow when an authenticated integration supplies
an approved service adapter. The standalone development preview uses fictional
in-memory services and is excluded from production.

See [integration handoff](EA-58-integration.md) for proposed fields, preview
instructions, owner responsibilities, screenshots and remaining decisions.
Existing !68 Insights date filters and Update history are preserved.

## Acceptance criteria

- UI-level coverage for explicit permissions, required confirmation, versioned
  writes, uncertain results, read-only retained details and stale review decisions.
- Configuration changes use decimal text, a reason and audited persisted responses.
- Existing Insights range/stale-response tests remain passing.
- Synthetic desktop/mobile flow verified. Real backend and final rule acceptance
  remain incomplete; keep this MR in Draft.

## Verification

- `tsc --noEmit`: passed.
- `vite build`: passed (existing large-chunk warning).
- `vitest run`: 57 files / 347 tests passed, including 21 new Phase 2 tests.
- `PHASE2_BROWSER_CHANNEL=chrome pnpm exec playwright test --config playwright.phase2.config.ts`:
  2 passed, 1440px/390px; no backend requests, JS errors or horizontal overflow.
- Production assets exclude synthetic preview fixtures.
- Baseline `0ae17bb`, main ancestor `e669894`. Exact implementation revision is this
  MR's code commit; no deployment or client acceptance is claimed.
- Local Node 24.16.0; required Node 22 CI still needs to run.

## Impact

- No backend, database migration, dependency manifest or lockfile changes.
- HTTP adapter, final schema/permissions, threshold limits/boundary and navigation
  await 01/02/03/05. No external messages sent.
- Existing production flow remains unchanged without the adapter. Do not enable
  backend deprecation before the adapter and real permission/queue/history
  integration have been completed and tested.

## Review

- [ ] Another member has reviewed the latest changes.
- [ ] Required CI checks have passed.
