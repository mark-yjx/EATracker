# !93 / !100 payment integration handoff for EA-69

**Delivery update — 10 November 2026:** the final combined implementation is merged into `main` `e5a00859`; CI #3263072 and deployment #6322497 passed. See verified integration and rollout record. Earlier pending CI/merge/deployment statements below are historical. Personal reviewer sign-offs are preserved as recorded. Staff/client acceptance, shared legacy-write cutover and the unfinished governance extension remain open.

Prepared 9 November 2026 (Australia/Sydney) for the integration maintainer (`z0000006`) and the interface developer (`z0000002`).

## Exact combined implementation

Tested revision: **`783c5717fa9051ae089611a9cd7489542a988cbe`**, published on `feat/EA-63-ui-redesign` / !100. This is the implementation tested, rather than the later documentation-only !93 handoff commit.

The review referred to !100 at `3f3cb34`. the interface developer subsequently integrated !93 via `819593f` and `8227b89`, integrated !95 via `f55da41`, and added loading/navigation follow-ups through `783c571`. Git ancestry confirms that the tested combined implementation contains !93's `934f234` and !95's `246256b`. No teammate branch was overwritten to repeat that work.

`git merge-tree --write-tree 934f234 783c571` succeeds without conflicts. The previously conflicting `frontend/e2e/phase3-acceptance-evidence.spec.ts` retains null-variance checks for unknown/incomparable evidence, evidenced zero, retained original email and attachment provenance, disabled completion for stale calculations, and the warning scoped to the Payment tab. The button locator follows the delivered `Mark as reconciled` label. The allocation helper still waits for the loaded form before deciding whether an explicit stale-basis review is needed. `page-ready.ts`, `layout-after-load.spec.ts` and `phase3-acceptance-workspace.spec.ts` retain the loaded-content and Workspace/Case navigation checks. No assertions were removed for this verification.

## Executed checks

The combined checkout was clean and detached at the revision above. It uses a fresh, migrated PostgreSQL 17.5 database containing only synthetic test data, with the combined backend's real seed and Phase 3 receiver. Business API responses are not intercepted in the payment journey. The deliberately delayed-response layout test retains its own existing network controls.

- Frontend typecheck and production build: passed. The existing bundle-size warning remains.
- Unit/component suite: **79 files / 507 passed**.
- Three-width normal journey: **1280, 768 and 375px passed**. Each performs Check allocation → explicit acknowledgment → Confirm allocation → select retained payment evidence → Record payment → Mark as reconciled. No attribution narrative, allocation reason, comparison reason or completion note is entered. The recorded stages become Paid then Reconciled through the real backend. Drawer cancellation still leaves the source unallocated, acknowledgment is required, and keyboard focus remains contained/restored.
- At all three widths, the difference scenario retains its exact AUD 10 discrepancy, refuses reconciliation and offers investigation. The existing stale-basis scenario changes saved approved hours and verifies completion is disabled while the Case stays Paid.
- Complete combined browser run: **47 passed, no failures or skips** (9 ordinary integration checks, 19 desktop Sydney Phase 3 checks and 19 mobile Shanghai Phase 3 checks; 9.7 minutes locally). Both viewports passed the retained evidence, stale calculation, Workspace/Case navigation, protected correction, Archive/Restore and independent-review scenarios. Retained JUnit report.

Retained screenshots from this exact checkout:

| Width | Check allocation | Reconciled Case |
| --- | --- | --- |
| 1280 | Drawer | Completed |
| 768 | Drawer | Completed |
| 375 | Drawer | Completed |

Commands from the combined checkout's `frontend`:

```text
corepack pnpm typecheck
corepack pnpm build
corepack pnpm exec vitest run --reporter=dot
playwright test --config ../../playwright-combined65.config.cjs
```

The workspace-only Playwright launcher runs `task-focused-payment.spec.ts`, `client-feedback.spec.ts`, `layout-after-load.spec.ts` and the complete `phase3-acceptance*.spec.ts` set in desktop Sydney / mobile Shanghai projects. It uses one worker, no test retries, installed Chrome, Vite preview at 4173 and the combined API at 8000. Environment: Windows, Node 24.16.0, Python 3.13.15. This is local combined-implementation evidence, not a fresh remote Node 22/Linux CI result or the integration maintainer's independent acceptance. Existing component regressions verify that blank reopening reasons cannot submit, corrections retain their required explanations, and stale/changed evidence cannot silently authorize a write. Real-browser release checks exercise reopening with a reason and independently reviewed protected corrections.

For independent reproduction with the repository's standard environment, provision and seed a disposable PostgreSQL `donut_e2e` database, build this exact checkout, and use the committed configurations: `pnpm exec playwright test task-focused-payment.spec.ts client-feedback.spec.ts layout-after-load.spec.ts` for the ordinary scope; `pnpm exec playwright test --config playwright.phase3.config.ts` for both Phase 3 projects. The latter requires `PHASE3_SYNTHETIC_ENV=1`, dedicated synthetic seed credentials, and `PHASE3_MANAGED_SERVERS=1` (or equivalent already-running loopback services). Use `PHASE3_BROWSER_CHANNEL=chrome` only when selecting installed Chrome locally. Follow `.gitlab-ci.yml` for the supported Node 22/Python 3.12 CI environment; never target a shared client deployment.

## Design dependency and outstanding coordination

The approved prototype is shared in !99. The earlier Figma/design-wait note is **superseded and is not a design blocker for EA-65**. Keep genuine integration, CI and independent-review gates separate from that obsolete wait.

Jira cleanup requires reading the current issue first and removing only the blocker/flag/link whose sole reason is waiting for that prototype. Jira has not been updated from this session: the Atlassian connection is not yet available. Do not remove other dependency links or mark independent acceptance complete on the basis of this document.

the integration maintainer's EA-69 acceptance should use the exact combined SHA above and the retained three-width evidence, then record independent results separately. Deployment, staff/client acceptance, external retention proofs and weekly bulletins are outside this payment integration verification. Keep !93 Draft until the remaining review gates are confirmed.
