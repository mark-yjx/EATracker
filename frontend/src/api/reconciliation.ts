import { request } from './http.ts'
import type { Money, ReconciliationSnapshot } from '../reconciliation/view.ts'
import type { InvestigationRecord, InvestigationSubmission } from '../reconciliation/investigation.ts'
import type { ResolutionReview } from './caseDetails.ts'
import type { DetailedComparison, WorkflowAdvertisement } from '../reconciliation/workflow.ts'
import type { PaymentAssessment } from '../reconciliation/assessment.ts'

export type ReconciliationRead = {
  case_id: number
  assessment?: PaymentAssessment | null
  snapshot: (ReconciliationSnapshot & { stale: boolean }) | null
  investigation: InvestigationRecord
  permissions: { can_record_investigation: boolean; can_accept_difference?: boolean; can_review_difference?: boolean }
  detail_comparison?: DetailedComparison
  workflow?: WorkflowAdvertisement
  workflow_options?: PaymentOption[]
}

/** A team payment and its evidenced relation to this Case. Optional fields come from newer servers. */
export type PaymentOption = {
  payment_id: string; label: string; workflow: WorkflowAdvertisement
  source_name?: string; row?: string; imported_at?: string
  /** allocated: already allocated to this Case · identifier: a typed Payment ID / reference matches · reference: only the SOW matches */
  relation?: 'allocated' | 'identifier' | 'reference' | 'none'
  reliable?: boolean; reasons?: string[]; issues?: string[]
  amount?: Money | null; amount_basis?: string | null; payment_date?: string | null
  allocated?: Money | null; available?: Money | null; this_case?: Money | null; usable?: boolean | null
}

export async function getReconciliation(id: number, signal?: AbortSignal): Promise<ReconciliationRead> {
  const result = await request<ReconciliationRead>('GET', `/api/cases/${id}/reconciliation`, { signal })
  if (result.case_id !== id || result.snapshot && result.snapshot.case_id !== id) {
    throw new Error('The comparison did not belong to this Case. Refresh before reviewing.')
  }
  return result
}

export const recordInvestigation = (id: number, body: InvestigationSubmission) =>
  request<InvestigationRecord>('POST', `/api/cases/${id}/reconciliation/investigations`, { body: { ...body, finance_contact: body.finance_contact.trim() || null } })
export const reviewInvestigation = (id: number, entryId: string, body: ResolutionReview) =>
  request<InvestigationRecord>('POST', `/api/cases/${id}/reconciliation/investigations/${encodeURIComponent(entryId)}/review`, { body })
