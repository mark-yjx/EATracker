# Reconciliation comparison and investigation: frontend handoff

> Historical comparison/investigation slice. The 30 October [Phase 3 requirements](phase3/requirements.md) add manual allocation, protected corrections, independent review, explicit Reconciled completion and field-level differences to the agreed scope. Those additions are allocated in the [six-member plan](phase3/work-allocation.md); their inclusion does not mean the full workflow is already implemented. The synthetic Above EA comparison remains distinct from an approved client-wide amount policy.

Owner: the access maintainer, EA-44 / MR !58. Backend counterpart: the rules maintainer, EA-43 / MR !54.

Status, 21 October 2026: the local integration branch binds the comparison and investigation components to !54. Real PostgreSQL/browser checks use labelled synthetic data. This revision is local only; deployment and customer/finance acceptance remain outstanding.

## Decisions confirmed by the task owner on 20 October

1. Compare the saved **Above EA supplement** with actual **Above EA supplement** payments. A total-pay source must not be compared to a supplement. An unconfirmed source basis leaves the comparison unavailable.
2. Display every nonzero difference, including AUD 0.01. No automatic tolerance is applied in the first slice. The proposed sign is actual minus expected, with the sign explained beside the amount.
3. Use explicitly labelled synthetic data for initial development and verification. Client-supplied finance data and business acceptance remain outstanding.
4. Operations investigates and contacts finance outside the application. Record the finance contact/team, correspondence or source evidence, investigation note, actor/time and follow-up status.
5. Follow-up statuses are `investigating`, `awaiting_finance`, and `awaiting_payment`. The 21 October client-feedback update adds `accepted_difference`: a reasoned, evidenced Ops acceptance removes only the current monetary reminder while retaining the difference. New evidence or calculations invalidate it. See the updated Operations guide. Ordinary follow-up still does not remove a finding, change amounts, execute payment or change the Case stage.
6. **Reconciled confirmation and a future finance-department interface are deferred.** Do not add a finance account, approval chain or finance integration in this slice. The parent Story's eventual reconciliation/closure criterion remains undelivered, not implicitly satisfied or removed.

These are team implementation decisions from the access maintainer. They are not represented as new client or finance approval. the client representative's 19 October feedback establishes the expected/actual/variance and prominent-exceptions direction.

## Component boundary

- `frontend/src/reconciliation/ReconciliationPanel.tsx` displays a supplied immutable result. It does not run matching, allocate rows, aggregate instalments or recalculate money.
- `frontend/src/reconciliation/view.ts` defines the proposed response projection. Decimal amounts remain strings with an explicit currency. It suppresses a definitive variance for incomplete coverage, missing values, ambiguous matches, different currencies or a non-Above-EA source basis.
- `frontend/src/reconciliation/InvestigationPanel.tsx` records follow-up through injected `onSave` and `onReload` callbacks. Its host must mount it only after authorised reads and key it by authenticated account and Case. A new run preserves the current draft and requires a fresh read/review; changing accounts or Cases must unmount the previous editor.
- `frontend/src/reconciliation/investigation.ts` defines the append-only investigation input/history projection. Actor/time and record versions are server outputs, never accepted from the browser as authoritative.
- `frontend/src/api/reconciliation.ts` implements the read/write contract below. `LiveReconciliation.tsx` binds it to the full Case page; `useReconciliation.ts` scopes responses to account, team, permissions and Case. The separate design preview remains available only in a design-review build.

The reusable panels fit either the current Case page or the interface developer's upcoming inline Case workspace. They do not own application navigation or a competing workspace layout.

## Integrated API contract with !54

The local integrated backend and frontend use these routes. Reads do not create comparison runs; recording remains gated by the server permission and snapshot staleness.

### Read

`GET /api/cases/{case_id}/reconciliation`

Response envelope:

```ts
{
  case_id: number;
  snapshot: ReconciliationSnapshot | null;
  investigation: InvestigationRecord;
  permissions: { can_record_investigation: boolean; can_accept_difference: boolean };
}
```

`ReconciliationSnapshot` is defined in `frontend/src/reconciliation/view.ts`. Required evidence includes the saved calculation and rule version, explicit expected/actual basis, source origin, matching-rule version, declared period/cutoff/coverage, included/candidate/excluded rows, findings, and the recorded run/version/time.

An absent result is distinct from a failed request. A successful `snapshot: null` means there is no recorded run; a denied/not-found request must never be converted to an empty successful result. Final integration must distinguish stale calculations/runs and current permissions. A new comparison run remains an explicit backend-owned operation; this read route must not silently mutate state.

### Record Operations follow-up

Route: `POST /api/cases/{case_id}/reconciliation/investigations`.

Input is `InvestigationSubmission` from `frontend/src/reconciliation/investigation.ts`: `submission_id`, `expected_version`, `run_id`, `run_version`, `status`, `note`, `finance_contact`, and `evidence_reference`.

- Use the existing cookie-session, CSRF, Operations-capability and team boundary controls.
- The server verifies that the run belongs to the Case/team and that the version is current. It determines actor/time, validates the note/status/evidence, and returns the complete updated `InvestigationRecord`.
- An unchanged submission ID must replay the same record, including after a lost response. Changed input under the same key must be rejected. The confirmed response/history includes the submission ID so a subsequent read can establish whether a write committed.
- Write history atomically; preserve earlier entries and the exact run/version reviewed. A follow-up must not modify payroll source records or set Reconciled. Explicit acceptance changes the read projection of the current amount finding to reviewed; the immutable finding and its amounts are retained.
- Reject stale writes with 409. The UI preserves its draft, loads the latest history and requires explicit review before resubmission.
- On connection loss or a 5xx response, the UI stops resubmission until a read determines the outcome. It does not create a second write to guess whether the first succeeded.
- A 403 disables recording and retains the user's draft for reference. Session/account changes belong to the authenticated host; one account must never see another account's draft.

## Display state table

| State | Amount/result behavior | Evidence and actions |
| --- | --- | --- |
| Equal | Expected and actual shown together; zero is explicit | “Amounts match” is not Reconciled |
| Under / over | Signed exact variance, no frontend tolerance | Finding remains; explicit valid acceptance removes only its current reminder |
| No eligible payment, complete coverage | Only a server-supplied zero may appear | Coverage, scope and cutoff visible |
| Unknown | Unavailable actual/variance, never default zero | Explain the missing evidence |
| Partial coverage | Show the supplied partial actual; definitive variance unavailable | No missing-payment conclusion |
| Ambiguous match | No ambiguous allocation or definitive variance | Candidate rows remain visible and uncounted |
| Basis/currency mismatch | No definitive variance | Display the actual source basis |
| Loading / error / unavailable | Distinct states with a retry callback where appropriate | No fabricated comparison |
| Stale | Earlier result explicitly labelled | Investigation writes paused pending current data |
| Investigation in progress / awaiting finance / awaiting payment | Amounts and findings stay unchanged | Append actor/time/reason/contact/evidence/run reference |

## Verification and remaining integration

Local component checks use synthetic data only. Browser checks cover signed/unknown/partial/ambiguous values, source provenance, keyboard disclosure, long amounts and 320/390/768/1100/1440px layouts, a 520px host column, investigation validation, concurrent writes, permission removal and lost acknowledgements.

Local verification on 20 October 2026:

- TypeScript `tsc --noEmit`: passed.
- Existing frontend unit-test command, including the new amount/coverage and investigation checks: 119 passed, zero failures/skips.
- Normal Vite build and `VITE_DESIGN_REVIEW=1` build: passed. The normal output contains neither the synthetic reconciliation fixture identifiers nor the preview controls.
- `pnpm test:reconciliation`: 18 passed, zero failures/skips. These are presentation and callback/recovery checks, not evidence of a live reconciliation API.
- Browser tests are included in `browser-integration` after the existing real-backend suite, with a separate JUnit report.
- `git diff --check`: passed.

On 21 October the local branch added the live adapter and full Case host. A real PostgreSQL/browser flow verifies saved supplement amounts, investigation recording, history after reload, unchanged stage/difference, and the same result after returning to Workspace. Component checks cover account/team scoping, stale/unknown data, permission denial and lost acknowledgements. These checks supplement the earlier preview evidence. the integration maintainer independently verifies the integrated revision through EA-39 / !50 and updates the English manual. The parent Story must not be closed while its deferred reconciliation criterion is outstanding.
