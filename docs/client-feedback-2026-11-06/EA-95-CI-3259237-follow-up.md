# !95 CI 3259237: authentication evidence and re-review handoff

10 November 2026 (Australia/Sydney). Keep !95 Draft until the final-head CI and independent integration re-review complete. The earlier approval predates this update.

## Inspected failure evidence

The supplied pipeline 3259237 / desktop job 6308535 has 18 passed and one failed test. The original artifacts were supplied under the workspace's `frontend/test-results`; they were inspected without altering the originals.

The failed different-currency scenario times out in `signIn`, before Case setup, currency comparison or completion assertions. Its screenshot shows the login page with an empty password and disabled Sign in button; `error-context.md` instead records filled login inputs with password focus and an enabled Sign in button. Neither contains an HTTP login result. These different UI snapshots cannot distinguish a field/render race, an unsubmitted form or a stalled browser/request. No Settings or financial-rule defect, credential rejection or specific authentication root cause is established by this evidence. Strict Phase 3 acceptance was skipped after the failed job and is not certified by that pipeline.

Retained evidence: failed login screenshot, redacted context and CI JUnit. Only the shared synthetic credential is omitted from the text copies; original workspace artifacts remain unchanged.

## Changes and retained assertions

`phase3-auth.ts` provides one shared real-form submission for the Phase 3 release, financial, journey and intake paths. It checks that the controlled inputs retained the supplied values without printing them; registers the response wait before clicking; requires HTTP 200 and the requested synthetic identity; then retains the original visible `Account:` assertion. On failure, its JSON attachment records the stage, request dispatch/response/failure and elapsed time for `/api/auth/login` and `/api/me`. It does not record bodies, passwords, cookies or CSRF proofs. Existing CI artifact paths retain the attachment alongside the failed screenshot/context.

There is no login retry, API-login shortcut, longer test/expect timeout or relaxed business assertion. Different currency/basis/coverage and stale money remain uncertain, exact differences remain retained, and completion remains blocked as before. Successful local reruns do not prove the original intermittent failure's root cause or final remote CI status.

Two helper regressions exercise a delayed real login response (one POST, authenticated requested viewer) and a deliberate HTTP 503 (one POST, immediate diagnostic, no credential in the attachment).

The first full local run separately reproduced a closed completion-note disclosure during eligibility refresh. This is not the CI login failure. the integration maintainer's existing !97 fix `e30b747ad541f22e1a8bfc42fc652eaa26415810` is reused as `32b5d58738d0aa746cd3157fd2580c665e35cb39`, preserving his authorship and source reference. It retains the user's expanded note across refresh and waits for current eligibility before opening it; the prior repeated-open helper is removed. His corresponding component regression remains. The 15 relevant `financialWorkflow.regression` / `LiveReconciliation` tests pass; typecheck and production build pass.

## Local and CI verification

All **40 distinct checks have passing local evidence across runs**: two authentication helper checks and both 19-scenario Phase 3 projects, including different currency on both viewports. The combined run passed 39 checks; the remaining mobile Workspace check exceeded its 30-second budget while taking the final screenshot, after its navigation/source assertions. That is a separate local capture timeout, not the CI authentication failure. It passed unchanged in 12.3 seconds against a fresh isolated schema, matching CI's independent-project isolation. The original 40-test JUnit (including that failure) and the one-test passing isolated JUnit are both retained: combined run, isolated Workspace rerun. This is not a claim that the combined run was 40/40 green or that strict CI passed.

The launcher uses migrated synthetic PostgreSQL 17.5 schemas, the actual Phase 3 backend, Playwright Chromium 1208 (145.0.7632.6), one worker, zero retries, the existing 30-second default test budget and five-second expectation budget. Existing explicitly longer business scenarios retain their own committed limits. The environment is Windows, Node 24.16.0 and Python 3.13.15.

```text
# frontend, with the existing dedicated synthetic credentials and local browser cache
playwright test --config ../../playwright-login95-phase3.config.cjs
pnpm exec vitest run src/reconciliation/financialWorkflow.regression.test.tsx src/reconciliation/LiveReconciliation.test.tsx
pnpm typecheck
pnpm build
```

The workspace-only launcher includes the two helper checks and both complete `phase3-acceptance*.spec.ts` projects. CI uses the committed `playwright.phase3.config.ts` and `.gitlab-ci.yml`. The strict script requires Linux, both browser projects, frontend typecheck and its backend/delivery matrix; that gate has not been waived, replaced by the local Windows run or marked successful. A passing final-head pipeline, including non-skipped strict acceptance, must be observed before this gate is closed.

## !97 delivery and independent review

!97 has advanced beyond the review's `18dd80b4`: at inspection it is **`9d83fec549b79ee0093464d0e233a12438648d4e`**. Its merge `4b70184` includes !95 `d283b740` and `3b5f137e`; `git merge-base --is-ancestor` confirms both. The previously requested Settings delivery is already present. Do not overwrite the integration maintainer's branch to repeat that handoff.

@z0000006 should take the additional authentication helper/diagnostics from this !95 follow-up when updating !97. The completion-note fix originated in !97 and is not newly attributed to !95. Request fresh review against the final pushed SHA; do not rely on the earlier approval. !93's source remains `49ca14968c63372b1c185714e1a9ab3aa3d7dc63`; its implementation is included in the combined !95 UI. Replies to both open review threads must identify the final combined !95 SHA, the business-preserving changes, evidence and actual CI state.

## Actual remaining Jira dependencies

The shared !99 prototype supersedes the old design wait for both EA-65 and EA-67. The remaining dependency for 65 is independent acceptance/re-review of the combined payment journey in 69, including the refreshed approval after the changed handoff. For 67 it is final-head CI (including strict Phase 3) plus independent shell/Settings integration re-review in 69 and the relevant module-owner review. Neither task is Done.

After authenticated issue inspection, supersede only the obsolete design flag/reason with those actual remaining dependencies, retain unrelated blockers and audit history, and use the available In Review/In Progress transition rather than Done. Do not invent dependency links that could create a circular 65/67↔69 graph. Authenticated GitLab thread replies, re-review requests, Jira flag/status changes and final CI observation are external actions; they are not implied by preparing this record or updating an MR description.

Jira was subsequently read and updated through the user's authenticated browser on 10 November: **65 and 67 are now In Review**. Each obsolete flag was cleared and a new Impediment flag/comment records the actual remaining dependency above. Both issues originally had no issue links; no links were added or removed. The comments explicitly supersede the !99/Figma wait and retain the CI/independent re-review gates. Neither issue was marked Done. The final combined SHA, CI outcome and re-review delivery are tracked in the actual GitLab review threads so observing a later CI result does not require a further evidence-only push.
