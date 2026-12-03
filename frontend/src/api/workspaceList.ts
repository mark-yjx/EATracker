import { ApiError, request } from './http.ts'
import type { CaseOwner, CaseSummary } from './workspace.ts'
import type { PaymentAssessment } from '../reconciliation/assessment.ts'

// One workspace list (22 Oct redesign): every matching Case with its attention reasons,
// filtered and sorted by the server so paging never splits the agreed order.

export type ReasonCode =
  | 'blocked' | 'inactive_owner' | 'payroll_risk' | 'late_payment' | 'action_due'
  | 'payment_review' | 'payment_verification' | 'finance_follow_up' | 'missing_information' | 'reapproval_required'
export type ListSort = 'attention' | 'deadline' | 'updated' | 'stage' | 'stage_age'
export type ListShow = 'all' | 'attention'
export type DeadlinePriority = 'overdue' | 'due_today' | 'due_soon'

/** What the list shows. Kept in the page address so Back and shared links restore it. */
export type ListView = {
  q: string; stage: string; owner: string; reason: ReasonCode | 'confirmed_delay' | ''
  show: ListShow; sort: ListSort; page: number
  cycle?: string; activeOnly?: boolean; actionStatus?: 'overdue' | 'due_today'; age?: '0-7' | '8-30' | '31+'
}

export type ListRow = {
  payment_assessment?: PaymentAssessment
  case_id: number; payment_id: string; subject: string; stage: string
  stage_recorded_at?: string | null; days_in_stage?: number | null
  owner: string | null; owner_active: boolean
  follow_up_contacts?: { label: string; value: string }[]
  next_action: string | null; next_action_deadline: string | null
  next_action_due_state: 'overdue' | 'due_today' | 'due' | null
  payroll_deadline?: string | null; payroll_deadline_label?: string | null
  payroll_deadline_source?: string | null; payroll_state?: string
  deadline: string | null; updated_at: string; pay_cycle: string | null
  deadline_priority?: DeadlinePriority | null; deadline_label?: string | null
  reasons: { code: string; text: string }[]
}

export type ListPage = {
  items: ListRow[]; total: number; matching_cases: number; needs_attention: number
  delayed_payments?: number; counts: Partial<Record<ReasonCode, number>>; unknown_payroll: number; unknown_payment: number
  evaluated_on: string; limit: number; offset: number
  stage_counts?: Record<string, number>
  /** Open Cases per stage and the longest recorded wait; no SLA is implied. */
  bottlenecks?: { stage: string; count: number; longest_days: number | null; unrecorded: number }[]
  late_policy_configured?: boolean
  /** Expected payment date passed while no delay threshold is configured. */
  past_expected_unconfigured?: number
}

export const PAGE_SIZE = 20

/** Filters shared by the list and the stage counts. */
export function filterQuery(view: Pick<ListView, 'q' | 'stage' | 'owner'>): URLSearchParams {
  const query = new URLSearchParams()
  if (view.q.trim()) query.set('q', view.q.trim())
  if (view.stage) query.set('stage', view.stage)
  if (view.owner) query.set('owner_user_id', view.owner)
  return query
}

export function listQuery(view: ListView): URLSearchParams {
  const query = filterQuery(view)
  query.set('include', view.show === 'attention' ? 'attention' : 'all')
  query.set('sort', view.sort)
  if (view.reason) query.set('kind', view.reason)
  if (view.cycle) query.set('cycle_id', view.cycle)
  if (view.activeOnly) query.set('active_only', 'true')
  if (view.actionStatus) query.set('action_status', view.actionStatus)
  if (view.age) query.set('age_bucket', view.age)
  query.set('limit', String(PAGE_SIZE))
  query.set('offset', String((view.page - 1) * PAGE_SIZE))
  return query
}

export async function loadList(view: ListView, signal: AbortSignal) {
  // Stage counts ignore the stage filter itself, so every option shows what it would give.
  const counts = filterQuery({ ...view, stage: '' })
  const [page, summary, owners] = await Promise.all([
    request<ListPage>('GET', `/api/cases/attention?${listQuery(view)}`, { signal }),
    request<CaseSummary>('GET', `/api/cases/summary?${counts}`, { signal }).catch(cause => {
      if (signal.aborted || cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) throw cause
      return null
    }),
    request<CaseOwner[]>('GET', '/api/cases/owners', { signal }),
  ])
  return { page, summary, owners }
}
