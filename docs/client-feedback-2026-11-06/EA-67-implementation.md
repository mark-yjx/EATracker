# EA-67 — Settings & Policies implementation

**Delivery update — 10 November 2026:** the final combined implementation is merged into `main` `e5a00859`; CI #3263072 and deployment #6322497 passed. See verified integration and rollout record. Earlier pending CI/merge/deployment statements below are historical. Personal reviewer sign-offs are preserved as recorded. Staff/client acceptance, shared legacy-write cutover and the unfinished governance extension remain open.

Prepared 9 November 2026 (Australia/Sydney). This is the core dashboard under Proposal v2 §6.6. The original assignment's external-retention / personal-proof / bulletin requirements remain visible as §6.7 stretch work, not silently marked complete.

## Completion audit — 9 November 2026

Audit baseline: delivered commit `d65bd47`. The audit inspected the latest !95 source and rechecked !94 (`7a632ac`) and !96 (`6bccd7c`); neither dependency gained a new implementation revision. The first implementation's core scope remains intact, but **the original !95 assurance set is not fully complete**: AC4 and the bulletin portion of AC5 still depend on !96.

Three defects were reproduced in new component regressions before applying fixes:

| Finding | Reproduction / consequence | Correction and evidence |
| --- | --- | --- |
| History appended an already-loaded page after leaving and returning | 101 loaded revisions became 102 and React reported duplicate keys | Returning/retrying replaces the corresponding page; duplicate revision identities are removed. The 101-record regression now stays at 101 |
| A failed catalog refresh removed the draft editor | Entered threshold and reason were lost when the catalog became null | Keep earlier catalog/draft data, label it unverified and lock both preview and publication. A successful fresh read retains the entries but invalidates the old preview/checkbox |
| An old catalog request could finish after a newer one | A late response replaced newer effective policy data | Requests are generation-ordered, and old/unmounted actor/service replies are ignored. A deferred-response regression proves the newer value remains visible |

Confirmation also checks the catalog-read revision synchronously, not just the policy version. Refreshing the catalog invalidates an unpublished confirmation even when the published version number has not changed, and a late preview response cannot revive the old confirmation. Original-operation recovery remains a separate replay of the already-approved immutable hash and ID.

The real-browser outage case first creates and acknowledges a real preview, aborts only the catalog GET, verifies retained input and disabled writes, restores the real read, and requires another preview with an unchecked confirmation. It verifies that **no publication POST is sent** during this recovery sequence. It does not manufacture policy values or fake a successful publication response.

### Release and review gates

- Local core implementation and the executed regressions pass; this is not approval to merge or deploy.
- Required remote CI, unresolved discussions and assigned-review approval remain unconfirmed. The audit could fetch the MR source over SSH, but unauthenticated HTTPS API reads returned MR 404 and notes/discussions 401. Those responses do not prove the MR is missing or that checks passed.
- PostgreSQL / Node 22 CI, CF-02 navigation integration and CF-08 independent acceptance remain team checks.
- AC4 independent retention/personal-proof gates and AC5 immutable weekly bulletins/corrections remain unimplemented dependencies. An unavailable-state panel is not proof of those guarantees. Keep Draft.

History search applies to loaded records (values, reasons, versions, dates, status and recorded actor IDs). The API exposes offset pagination, not a frozen cross-page export or global full-text search; Refresh policies restarts at the first page. The dashboard does not claim snapshot isolation while another Admin appends history.

## Delivered behaviour

- `/?view=settings` and `/settings` open one Settings & Policies page. Accounts keeps a link to the new destination. Operations and Admin may read; only a current Admin with catalog edit permission receives editing controls. EA-rule administration alone does not grant this access. Every API write still checks the server capability.
- Current rules display the effective version, amount basis, currency, strict/inclusive boundary, Sydney calendar-day semantics, evidenced due-date basis and PS-code required stage. Missing policy values remain unconfigured; zero delay days is a valid explicit decision. Scheduled versions are separate from effective versions, with automatic refresh at the scheduled time and an explicit Refresh action.
- One shared draft editor covers review, late-payment and PS-code policies. Check change persists an immutable preview containing old/new values, reason, effective time and authoritative open-Case impact. Review-policy impact is labelled potential reassessment, never predicted approvals. Monetary amounts stay decimal strings.
- Confirm change sends only `submission_id`, the returned SHA-256 and `confirmed: true`. Any edit removes the preview/checkbox. Changed policy versions lock the previous confirmation in the first committed frame. Expiry, stale Case state and conflicting versions require a new preview and explicit confirmation.
- The publication operation ID and preview identity are stored before sending. A lost response blocks replacement writes and survives remount. Recovery reads the original preview and replays the exact original ID/body, including when a now-scheduled rule locks new changes. A temporary permission/read failure during recovery retains the pending identity. Storage failure prevents sending a publication.
- Change history supports rule selection, search over loaded records, pagination, retry and explicit recorded/effective timestamps. Versions have no edit/delete control. The API currently supplies a recorded actor ID, displayed under details; the frontend does not invent display names or claim a personal signature.
- Verification & bulletins states that no verified publication source is connected. A policy receipt explicitly does not prove external retention. There are no guessed endpoints, synthetic production bulletins or successful-verification badges.

## Before / after and migration

| Before | After | Retained protection |
| --- | --- | --- |
| Review and delay forms embedded under Accounts | Dedicated Settings & Policies entry plus an Accounts migration link | Accounts permissions remain separate from business-policy read access |
| Immediate form saves | Complete replacement values → immutable preview → exact confirmation → server receipt | Optimistic policy/draft versions, chained audit and retained history |
| Separate threshold/delay presentation | Consistent current-rule cards and one editor; configurable PS stage included | Existing effective-policy tables/evaluators; no second policy engine |
| New/current policy versions easily confused | Current effective rule and scheduled revision displayed separately | Scheduled policy cannot become current early |
| No unified history | Read-only version history with reason, time, actor and complete semantics | Server history remains append-only |

Live `createPhase2Services` now advertises the policy dashboard adapter. Existing `ReviewSettingsPanel` and `LatePaymentSettings` callers delegate to the same dashboard when using that adapter. Their original forms remain only for the older synthetic Phase 2 preview adapters/tests; production navigation does not mount those immediate-write forms. A regression verifies the old live entry components do not call their legacy reads/writes.

The legacy server PUT routes still exist in !94 for older clients. This UI cutover does **not** claim that every possible API client is forced through previews. Retiring or enforcing those backend routes remains the access maintainer's 66 cutover decision. The initial Settings delivery was independent of !93; the 10 November integration now includes the shared !93/!100 composition through `13db757`, retaining the original authors' commits.

## Dependencies and scope

| Dependency | Revision used | State |
| --- | --- | --- |
| Current main / verified demo baseline | `eee7ca7` | Integrated by `c210925` |
| !94 / EA-66 API | `7a632ac` | Integrated by `7c525b9`; no locally authored backend/schema changes |
| !96 / EA-68 | `6bccd7c` | Inspected; documentation only, no bulletin/retention read API to connect |
| !99 approved prototype | handoff / prototype | Settings layout and responsive behaviour followed within this module; global shell remains CF-02 ownership |
| !100 combined shell / payment composition | `783c571` | Integrated by `13db757`; preserves the interface developer's shell, 62 refresh and 66 policy receipt versions |

Deploying the combined branch requires !94 migrations 0032/0033 and its existing policy-writer grant/preflight instructions. The frontend does not provision storage, choose retention durations, create schedules for bulletins or send messages. The PS-code rule is a recorded policy definition; its payment-assessment integration remains owned by CF-01/62 as documented in the !94 API handoff. Publishing a rule does not itself change Case stages or reopen completed financial work.

## Acceptance matrix

| Original criterion | Result | Evidence / limitation |
| --- | --- | --- |
| AC1: role controls and direct-link protection | Core implemented | Admin and Operations browser sessions, denied EA-only direct link and real 403 on Operations preview write; contradictory identity/catalog unit cases |
| AC2: complete effective rule semantics | Core implemented | Review basis/currency/boundary, zero-day late policy, optional/configured PS stage, effective vs latest/scheduled versions |
| AC3: exact preview, edit invalidation and stale review | Core implemented | Canonical before/after/hash, first-frame version lock, real open-Case conflict, expiry/timezone validation, same-ID recovery |
| AC4: verified retention gates and failure states | Extension not implemented | No !96 service contract; UI explicitly says unconnected and never equates effective/recorded with externally verified. V2 core publication is not gated by an invented proof provider |
| AC5: immutable/searchable history and weekly bulletins | History implemented; bulletins pending | Read-only paginated history with search and recorded actor; no immutable bulletin snapshots or linked corrections API exists yet |
| AC6: regression, migration and rollback | Core locally verified | Old live components delegate, legacy Accounts link exercised, preserved API histories/evaluators, explicit dependency and rollback boundaries |

These are local delivery results. PostgreSQL CI, independent reviewer approval, CF-02 integration, CF-08 acceptance and deployment/client acceptance are not claimed. Keep !95 Draft. Do not tick the original external-proof or bulletin items merely because the dashboard has an unavailable-state panel.

## Verification

Environment: Windows, Chrome, pnpm 10.34.3, Node 24.16.0, CPython 3.13.15. Real browser HTTP uses a separately migrated disposable SQLite database and synthetic seed accounts/data. Successful business responses come from the actual API; the audit's outage test deliberately aborts one catalog GET without replacing its response data.

- `corepack pnpm typecheck`: passed.
- `corepack pnpm exec vitest run --reporter=dot`: initial delivery **77 files / 488 passed**; completion audit **77 files / 492 passed**. The final policy-focused rerun passed all 17 cases (a subset, not an additional 17 distinct tests).
- `corepack pnpm build`: passed; the existing bundle-size warning remains.
- `python -m pytest tests/test_policy_publication.py tests/test_policy_history_protection.py -q`: prior delivery **34 passed, 6 skipped**. Backend code is unchanged in this audit; these are retained dependency results, not a newly claimed PostgreSQL run. Skips require PostgreSQL TRUNCATE/concurrency guarantees.
- Browser scope: `policy-dashboard.spec.ts`, migrated `phase2-case-review.spec.ts`, `sprint1-demo.spec.ts`: initial delivery **12 passed**; completion audit verifies **13 distinct passing scenarios**, including catalog-outage recovery. The 12 existing cases passed in the combined audit run; the added outage case passed in its final focused rerun after its populated-textarea locator was changed to the accessible textbox role. Coverage retains 1280/768/375 Admin/Operations flows, exact publication, legacy review-policy reads, stale preview, scheduling, EA-only denial, Archive and existing Case/account journeys.
- Component coverage includes edit invalidation, expired preview, explicit timezone, frozen-hash-only publication, storage failure, denied permissions, remounted same-ID recovery, recovery permission failure, scheduled lock and old live-component delegation.

The last two display/guard refinements (first-frame policy-version lock and scheduled-time refresh) are also covered by focused/full component validation and a fresh production build; they do not introduce additional endpoints.

Audit result: no remaining known failure in the executed local scope. All 492 frontend tests passed; the final 17 policy-focused tests, typecheck and production build also passed. This is not a claim that the full remote pipeline or all PostgreSQL release checks have run locally. The focused browser recovery command was `playwright test --config ../../playwright-policy67.config.cjs policy-dashboard.spec.ts --grep 'catalog outage'` using the same local launcher.

The three responsive Admin/Operations cases were rerun after the final build and passed again. Screenshots suppress only an unfocused, offscreen skip link that otherwise appears as a full-page-capture artefact; normal keyboard visibility/behaviour is unchanged.

Retained preview screenshots: 1280, 768, 375.

Exact browser command used from `frontend`:

```text
.\node_modules\.bin\playwright.cmd test --config ../../playwright-policy67.config.cjs policy-dashboard.spec.ts phase2-case-review.spec.ts sprint1-demo.spec.ts
```

The workspace-local launcher selects installed Chrome, one worker, Vite preview on 4173 and the separately started seeded backend on 8000. Standard CI should use the committed Playwright configuration with its PostgreSQL synthetic environment and supported Node 22 runtime. The frontend-only checks do not establish the external retention guarantees in §6.7.

## Pipeline regression follow-up — 9 November 2026

The permission-navigation browser fixtures still described the pre-dashboard navigation. They now assert the complete ordered list including `Settings & Policies` for Operations, account administrators and combined accounts, including capability refresh, sign-out and access-check outage. Former five-link count checks now assert the exact six links. Accounts/Case denial assertions remain intact. The opt-in real-auth fixtures use the same updated expectations; they still require the separate S2 verification harness. The account-administration description explicitly retains activate/deactivate wording while describing policy confirmation.

After this change, typecheck, production build and all **77 files / 492 unit and component tests passed**. The focused auth browser suite passed **11/11**. Further real-API browser results are recorded below. No policy publication, permission, financial or audit-history implementation was changed by this follow-up.

- Ordinary integration scope: **107 distinct tests passed, 4 skipped**. The four opt-in `auth-live.spec.ts` cases retain their existing separate S2-harness prerequisite. The full initial run passed 103 cases; four XLSX cases failed because this Windows environment lacked the Linux virtualenv `bin/python` path. All four passed in a focused rerun using the existing `UV_PROJECT_ENVIRONMENT` override and a local compatible Python launcher path. No workbook bytes, API responses or test assertions were replaced.
- Reconciliation design-review scope: **21 passed** after a fresh `VITE_DESIGN_REVIEW=1` build.
- Complete Phase 3 release scope on its fresh database: **36 passed, no skips or failures** (18 desktop Sydney, 18 mobile Shanghai). Command: `playwright test --config ../../playwright-mr95-ci.config.cjs --project=desktop-sydney --project=mobile-shanghai`, with the dedicated synthetic Phase 3 seed credentials and receiver configuration. Both viewports retain exact-money, archived-work, stale-basis, original-history and independent-review assertions.
- Browser commands from `frontend`: `playwright test --config ../../playwright-mr95-ci.config.cjs --project=integration`; then `playwright test import-collaboration.spec.ts --config ../../playwright-mr95-ci.config.cjs --project=integration` with the local Python environment override; and `playwright test --config ../../playwright-mr95-review.config.cjs`.
- Workspace-only launchers select installed Chrome, one worker, no retries, standard port 4173 (4184 for design review) and the real seeded API on port 8001. The 200% zoom extension test uses the downloaded Playwright Chromium 1208 bundle through `PLAYWRIGHT_BROWSERS_PATH`.
- Phase 3 uses a **separate fresh database**, as its CI job does. Reusing the ordinary integration database leaves a deliberately scheduled delay policy; the legacy policy setup in the Archive/Restore scenario is then correctly rejected by the pending-revision guard. The clean-database desktop scenario passes without any guard or test change. Keep these suites isolated when reproducing locally.
- Environment: isolated PostgreSQL 17.5 with synthetic data, Windows, Node 24.16.0 and Python 3.13.15. These API browser checks supersede the earlier SQLite-only evidence for the executed scope. They do not establish Linux/Node 22 remote CI success, external retention verification, bulletin delivery or independent approval.

## Combined integration — 10 November 2026

The [!95 / !100 integration handoff](EA-67-100-integration.md) records exact combined commit `13db757f7f594ea946bc256e1310be76fade8028`, all three preserved conflict resolutions, **24/24** shell/Settings browser checks and **50/50** PostgreSQL backend API checks, plus three-width screenshots and JUnit reports. New browser coverage refuses expired confirmation at 1280/768/375, checks stale recovery at each width, and reloads scheduled policy/history at all three widths. The !96 panel remains explicitly unconnected. Typecheck and build passed.

The old blanket remote-CI-wait description is replaced by the exact combined SHA, evidence and current !95 pipelines. No remote pass/fail state is inferred without authenticated access. The prototype shared in !99 supersedes the design wait; Jira removal of that obsolete blocker and the transition out of To Do require the still-unconnected Atlassian account. The handoff contains the ready-to-apply Jira text and explicitly leaves the issue short of Done.

## Rollback and follow-up

Latest review follow-up: [CI 3259237 authentication evidence and re-review handoff](EA-95-CI-3259237-follow-up.md). The supplied failed screenshot/context were inspected; the failure precedes the different-currency assertion. Shared login response/identity checks and redacted diagnostics are added without retries, timeout increases or weakened money assertions. the integration maintainer's separate completion-note refresh fix is reused with attribution. Jira 65/67 have now been authenticated and moved to In Review, with the old design-wait flag replaced by actual CI/69 re-review dependencies. Earlier notes about unavailable authentication are historical. Keep Draft until the final-head CI and refreshed independent review are actually confirmed.

Rollback should revert the !95-authored dashboard/entry changes while preserving the shared !100 shell and payment work; reverting the whole integration merge is not a dashboard-only rollback. Do not delete policy versions, previews or receipts, or drop immutable !94 tables to roll back a UI change; follow its migration/grant documentation separately. Legacy read/write contracts remain available for older clients.

Remaining work: obtain the interface developer/the rules maintainer/the access maintainer review of the combined shell and backend resolution, the integration maintainer's independent 69 acceptance, and confirm the SHA-matched CI result. Apply the prepared Jira review-state/design-blocker update after authentication. Connect !96's verification/bulletin contract when implemented and validate pending/failure/correction snapshots against the real provider; no replacement bulletin schema is proposed here. The remaining 66 API cutover stays with the access maintainer. Keep !95 Draft until integration acceptance.
