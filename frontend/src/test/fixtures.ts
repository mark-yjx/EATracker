import type { CaseRecord } from "../api/caseDetails.ts"
import type { ReconciliationRead } from "../api/reconciliation.ts"
import {
  reviewState,
  type ReviewScenario,
} from "../reconciliation/reviewFixtures.ts"

export const caseRecord = (id = 12): CaseRecord => ({
  id,
  payment_id: `AEA-${id}`,
  subject: `Case ${id}`,
  description: `Description ${id}`,
  business_reference: null,
  approved_hours: "10.00",
  agreed_rate: "100.00",
  work_start_date: "2026-10-01",
  work_end_date: "2026-10-15",
  expected_pay_cycle: "Customer supplied text",
  ps_code: null,
  chartfield: null,
  stage: "Approved",
  allowed_next_stages: ["Submitted to HR"],
  owner_user_id: "owner",
  owner_display_name: "Case owner",
  owner_active: true,
  is_blocked: false,
  open_blockers: [],
  source: "manual_entry",
  created_by_user_id: "owner",
  created_at: "2026-10-01T00:00:00Z",
  updated_at: "2026-10-20T00:00:00Z",
  version: 1,
})
export const reconciliation = (
  id = 12,
  scenario: ReviewScenario = "under",
): ReconciliationRead => {
  const state = reviewState(scenario)
  return {
    case_id: id,
    snapshot:
      state.kind === "ready" || state.kind === "stale"
        ? { ...state.snapshot, case_id: id, stale: state.kind === "stale" }
        : null,
    investigation: { version: 0, entries: [] },
    permissions: { can_record_investigation: true },
  }
}
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
