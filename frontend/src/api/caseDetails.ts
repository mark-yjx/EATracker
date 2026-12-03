import { request } from './http.ts'

// Contract: docs/cases-api.md, sections 3, 5, 8 and 9.
export type CaseRecord = {
  id: number
  payment_id: string
  subject: string
  description: string
  business_reference: string | null
  /** Imported Cases only: the Payment Reference from the file (searchable). */
  import_reference?: string | null
  /** Set while a completed Case is reopened; cleared when reconciliation is completed again. */
  financial_recheck_reason?: string | null
  approved_hours: string | null
  agreed_rate: string | null
  work_start_date: string | null
  work_end_date: string | null
  expected_pay_cycle: string | null
  ps_code: string | null
  chartfield: string | null
  stage: string
  allowed_next_stages: string[]
  owner_user_id: string
  owner_display_name: string | null
  owner_active: boolean
  is_blocked: boolean
  open_blockers: Blocker[]
  source: string
  created_by_user_id: string
  created_at: string
  updated_at: string
  version: number
  deprecated?: boolean
  archived?: boolean
  archived_at?: string | null
  archived_by_display_name?: string | null
  archive_reason?: string | null
  owner_needs_assignment?: boolean
  expected_payment_date?: string | null
  expected_payment_date_source?: string | null
  late_payment?: { state: 'missing_due_date' | 'not_applicable' | 'not_configured' | 'not_late' | 'late' | 'paid_on_time' | 'paid_late' | 'paid'; expected_payment_date: string | null; expected_payment_date_source: string | null; elapsed_days: number | null; follow_up_after_days: number | null; day_basis: 'sydney_calendar_days'; policy_version: number | null }
  deprecated_at?: string | null
  deprecated_by_display_name?: string | null
  deprecation_reason?: string | null
  paid_at?: string | null
  current_action?: CaseAction | null
}

export type HistoryEvent = {
  id: string
  event_type: string
  actor_user_id: string
  actor_display_name: string | null
  occurred_at: string
  case_version: number
  changes: Record<string, { old: unknown; new: unknown }>
  reason: string | null
  details: Record<string, unknown>
}

export type OptionalField = 'business_reference' | 'work_start_date' | 'work_end_date'
  | 'approved_hours' | 'agreed_rate' | 'expected_pay_cycle' | 'ps_code' | 'chartfield'
export type CasePatch = {
  expected_payment_date?: string | null
  expected_payment_date_source?: string | null
  expected_version: number
  reason?: string
  stage?: string
  outcome?: { source: string; reference?: string; note?: string }
} & Partial<Record<OptionalField, string | null>>

export type Blocker = {
  id: number; case_id: number; description: string; created_by_user_id: string
  created_at: string; updated_at: string; resolved_at: string | null
  resolved_by_user_id: string | null; resolution_note: string | null
  is_resolved: boolean; case_version: number
  kind?: 'ordinary' | 'business_exception'
  resolution_status?: 'open' | 'pending_review' | 'changes_requested' | 'withdrawn' | 'resolved' | 'approved' | 'legacy_resolved'
  evidence_reference?: string | null; note_format?: 'plain' | 'markdown'
  evidence_ids?: string[]
  submitted_by_user_id?: string | null; submitted_at?: string | null
  reviewed_by_user_id?: string | null; reviewed_at?: string | null; review_note?: string | null
  submitted_by_name?: string | null; reviewed_by_name?: string | null
  resolution_entries?: { id: string; status: string; note: string; note_format: 'plain' | 'markdown'; evidence_reference: string; evidence_ids?: string[]; blocker_description: string; actor_user_id: string; actor_name?: string; review_of_id: string | null; created_at: string }[]
}
export const addBlocker = (id: number, body: { expected_version: number; description: string; kind?: 'ordinary' | 'business_exception' }) =>
  request<Blocker>('POST', `/api/cases/${id}/blockers`, { body })
export const updateBlocker = (id: number, blockerId: number, body: { expected_version: number; description?: string; resolved?: true; resolution_note?: string; evidence_reference?: string; evidence_ids?: string[]; note_format?: 'plain' | 'markdown'; submission_id?: string }) =>
  request<Blocker>('PATCH', `/api/cases/${id}/blockers/${blockerId}`, { body })
export type ResolutionReview = { expected_version: number; submission_id: string; decision: 'approve' | 'request_changes'; note: string; note_format: 'plain' | 'markdown' }
export const reviewBlocker = (id: number, blockerId: number, body: ResolutionReview) =>
  request<Blocker>('POST', `/api/cases/${id}/blockers/${blockerId}/review`, { body })
/** Only the submitter may take back a resolution that is still waiting for review. */
export const withdrawBlockerResolution = (id: number, blockerId: number, body: { expected_version: number; submission_id: string; note: string; note_format: 'plain' | 'markdown' }) =>
  request<Blocker>('POST', `/api/cases/${id}/blockers/${blockerId}/withdraw`, { body })
export const getCaseBlockers = (id: number, signal?: AbortSignal) => request<Blocker[]>('GET', `/api/cases/${id}/blockers`, { signal })

export const getCase = (id: number, signal?: AbortSignal) =>
  request<CaseRecord>('GET', `/api/cases/${id}`, { signal })
export const patchCase = (id: number, body: CasePatch) =>
  request<CaseRecord>('PATCH', `/api/cases/${id}`, { body })
export const getCaseHistory = (id: number, signal?: AbortSignal) =>
  request<HistoryEvent[]>('GET', `/api/cases/${id}/history`, { signal })


export type CaseAction = {
  id: number
  case_id: number
  description: string
  deadline: string | null
  deadline_source: string | null
  status: 'active' | 'completed'
  due_state: 'no_deadline' | 'due' | 'due_today' | 'overdue' | null
  due_evaluation: { evaluated_on: string; evaluated_at?: string; timezone: string; rule_version: string } | null
  responsible_user_id: string
  responsible_display_name: string | null
  responsible_active: boolean
  completed_at?: string | null
  completion_note?: string | null
  case_version: number
}

export type TransferRecipient = { user_id: string; display_name: string | null; active: boolean }
export const getTransferRecipients = (signal?: AbortSignal) => request<TransferRecipient[]>('GET', '/api/cases/transfer-recipients', { signal })
export const transferCase = (id: number, body: { expected_version: number; new_owner_user_id: string; reason: string }) =>
  request<CaseRecord>('POST', `/api/cases/${id}/transfer`, { body })
export async function getCaseActions(id: number, signal?: AbortSignal) {
  const result = await request<CaseAction[]>('GET', `/api/cases/${id}/actions`, { signal })
  if (!Array.isArray(result) || result.some(action => action.case_id !== id)) throw new Error('Action history for this Case is incomplete. Refresh before reviewing.')
  return result
}
export type ActionInput = { expected_version: number; description: string; deadline: string | null; deadline_source: string | null }
export const recordCaseAction = (id: number, body: ActionInput) => request<CaseAction>('POST', `/api/cases/${id}/actions`, { body })
export const editCaseAction = (id: number, actionId: number, body: ActionInput) => request<CaseAction>('PATCH', `/api/cases/${id}/actions/${actionId}`, { body })
export const completeCaseAction = (id: number, actionId: number, body: { expected_version: number; note: string | null }) =>
  request<CaseAction>('POST', `/api/cases/${id}/actions/${actionId}/complete`, { body })
