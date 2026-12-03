export type InvestigationStatus = 'investigating' | 'awaiting_finance' | 'awaiting_payment' | 'pending_review' | 'accepted_difference' | 'changes_requested'
export const investigationStatuses: Record<InvestigationStatus, string> = {
  investigating: 'Investigating',
  pending_review: 'Awaiting supervisor review',
  accepted_difference: 'Difference approved by Supervisor',
  changes_requested: 'Changes requested by Supervisor',
  awaiting_finance: 'Awaiting finance feedback',
  awaiting_payment: 'Awaiting supplementary payment',
}
export type InvestigationDraft = {
  status: InvestigationStatus
  note: string
  finance_contact: string
  evidence_reference: string
  evidence_ids?: string[]
  note_format?: 'plain' | 'markdown'
}
export type InvestigationEntry = InvestigationDraft & {
  id: string
  submission_id: string
  run_id: string
  run_version: number
  actor_name: string
  actor_user_id?: string
  review_of_id?: string | null
  recorded_at: string
}
export type InvestigationRecord = {
  version: number
  entries: InvestigationEntry[]
}
export const investigationLabel = (entry: InvestigationEntry) => entry.status === 'accepted_difference' && !entry.review_of_id
  ? 'Earlier Operations acceptance · Supervisor approval required' : investigationStatuses[entry.status]
export type InvestigationSubmission = InvestigationDraft & {
  submission_id: string
  expected_version: number
  run_id: string
  run_version: number
}
export const emptyInvestigationDraft = (): InvestigationDraft => ({
  status: 'investigating', note: '', finance_contact: '', evidence_reference: '', evidence_ids: [], note_format: 'markdown',
})
export function investigationErrors(draft: InvestigationDraft): Partial<Record<keyof InvestigationDraft, string>> {
  const errors: Partial<Record<keyof InvestigationDraft, string>> = {}
  if (!Object.prototype.hasOwnProperty.call(investigationStatuses, draft.status) || ['accepted_difference', 'changes_requested'].includes(draft.status)) errors.status = 'Select a follow-up status. Review decisions require the Supervisor review form.'
  if (!draft.note.trim()) errors.note = 'Record what you checked and what needs to happen next.'
  else if (draft.note.length > 2000) errors.note = 'Keep the investigation note within 2,000 characters.'
  if (['awaiting_finance', 'awaiting_payment'].includes(draft.status) && !draft.finance_contact.trim()) errors.finance_contact = 'Name the finance contact or team responsible for the follow-up.'
  else if (draft.finance_contact.length > 200) errors.finance_contact = 'Keep the contact within 200 characters.'
  if (!draft.evidence_reference.trim() && !draft.evidence_ids?.length) errors.evidence_reference = 'Add a source row, correspondence reference or other evidence.'
  else if (draft.evidence_reference.length > 500) errors.evidence_reference = 'Keep the evidence reference within 500 characters.'
  return errors
}
