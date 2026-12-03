import { businessTodayLabel, formatDeadline } from '../dateTime.ts'
import type { ListPage, ListRow, ListShow, ListSort, ListView, ReasonCode } from '../api/workspaceList.ts'
import { lifecycleStages } from './lifecycle.ts'

// Rules for the merged workspace list. Pure functions, so they are tested without a browser.

export type Severity = 'critical' | 'time' | 'review'
type ReasonMeta = { code: ReasonCode; label: string; severity: Severity; section: string; sectionLabel: string }

/** Agreed order, most serious first. Colour has three meanings only: red, orange, blue. */
export const REASONS: readonly ReasonMeta[] = [
  { code: 'blocked', label: 'Blocked', severity: 'critical', section: 'case-blockers', sectionLabel: 'Blockers' },
  { code: 'inactive_owner', label: 'Inactive owner', severity: 'critical', section: 'case-coordination', sectionLabel: 'Ownership' },
  { code: 'payroll_risk', label: 'Payroll deadline', severity: 'time', section: 'case-payroll', sectionLabel: 'Payroll' },
  { code: 'late_payment', label: 'Payment follow-up', severity: 'time', section: 'case-details', sectionLabel: 'Details' },
  { code: 'action_due', label: 'Action due', severity: 'time', section: 'case-coordination', sectionLabel: 'Next action' },
  { code: 'payment_review', label: 'Payment review', severity: 'review', section: 'case-payment-review', sectionLabel: 'Payment review' },
  { code: 'payment_verification', label: 'Verify payment evidence', severity: 'review', section: 'case-payment-review', sectionLabel: 'Payment review' },
  { code: 'finance_follow_up', label: 'Finance follow-up', severity: 'review', section: 'case-payment-review', sectionLabel: 'Payment review' },
  { code: 'reapproval_required', label: 'Approval needed again', severity: 'review', section: 'case-calculations', sectionLabel: 'Calculation' },
  { code: 'missing_information', label: 'Missing information', severity: 'review', section: 'case-details', sectionLabel: 'Details' },
]

export function reasonMeta(code: string): ReasonMeta {
  return REASONS.find(reason => reason.code === code)
    ?? { code: code as ReasonCode, label: 'Review needed', severity: 'review', section: 'case-details', sectionLabel: 'Details' }
}

/** A direct action for the leading reason, using the same destination as its review panel. */
export function reasonAction(code: string): string {
  const labels: Partial<Record<ReasonCode, string>> = {
    blocked: 'Review blockers',
    inactive_owner: 'Review owner',
    payroll_risk: 'Review payroll',
    late_payment: 'Follow up',
    action_due: 'View action',
    payment_review: 'Review payment',
    payment_verification: 'Check payment',
    finance_follow_up: 'Review payment',
    reapproval_required: 'Review calculation',
    missing_information: 'Complete details',
  }
  return labels[code as ReasonCode] ?? 'Review case'
}

export const SORTS: readonly { value: ListSort; label: string }[] = [
  { value: 'attention', label: 'Urgent deadlines first' },
  { value: 'deadline', label: 'Nearest deadline' },
  { value: 'updated', label: 'Recently updated' },
  { value: 'stage', label: 'Stage' },
  { value: 'stage_age', label: 'Longest in stage' },
]

/** Reason filters worth showing: only those with Cases right now, in the agreed order. */
export function reasonChips(counts: Partial<Record<ReasonCode, number>>) {
  return REASONS.filter(reason => (counts[reason.code] ?? 0) > 0).map(reason => ({ ...reason, count: counts[reason.code] ?? 0 }))
}

/** One tag per reason kind, most serious first; the rest is summarised as "+N". */
export function reasonTags(row: Pick<ListRow, 'reasons'>, max = 2) {
  const codes = [...new Set(row.reasons.map(reason => reason.code))]
    .sort((a, b) => REASONS.findIndex(r => r.code === a) - REASONS.findIndex(r => r.code === b))
  return { shown: codes.slice(0, max).map(reasonMeta), more: Math.max(0, codes.length - max) }
}

/** Use the server's Sydney calendar priority, regardless of the viewer's time zone. */
export function priorityLabel(row: Pick<ListRow, 'deadline_priority'>): string | null {
  if (row.deadline_priority === 'overdue') return 'Overdue'
  if (row.deadline_priority === 'due_today') return businessTodayLabel()
  if (row.deadline_priority === 'due_soon') return 'Due within 3 days'
  return null
}

export const emptyView: ListView = { q: '', stage: '', owner: '', reason: '', show: 'attention', sort: 'attention', page: 1 }

const isSort = (value: string | null): value is ListSort => SORTS.some(sort => sort.value === value)
const isReason = (value: string | null): value is ReasonCode | 'confirmed_delay' => value === 'confirmed_delay' || REASONS.some(reason => reason.code === value)
const isStage = (value: string | null): value is string => (lifecycleStages as readonly string[]).includes(value ?? '')

/** Read the list view from the page address; anything unknown falls back to the default. */
export function parseView(search: string): ListView {
  const params = new URLSearchParams(search)
  const page = Number(params.get('page'))
  const reason = params.get('reason')
  return {
    q: (params.get('q') ?? '').slice(0, 100),
    stage: isStage(params.get('stage')) ? params.get('stage')! : '',
    owner: /^[0-9a-f-]{36}$/i.test(params.get('owner') ?? '') ? params.get('owner')! : '',
    reason: isReason(reason) ? reason : '',
    show: (params.get('show') === 'all' ? 'all' : 'attention') as ListShow,
    sort: isSort(params.get('sort')) ? params.get('sort') as ListSort : 'attention',
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    ...(/^[0-9a-f-]{36}$/i.test(params.get('cycle') ?? '') ? { cycle: params.get('cycle')! } : {}),
    ...(params.get('active') === '1' ? { activeOnly: true } : {}),
    ...(['overdue', 'due_today'].includes(params.get('due') ?? '') ? { actionStatus: params.get('due') as ListView['actionStatus'] } : {}),
    ...(['0-7', '8-30', '31+'].includes(params.get('age') ?? '') ? { age: params.get('age') as ListView['age'] } : {}),
  }
}

/** True when the address carries any list setting (so it wins over the remembered view). */
export const hasViewInAddress = (search: string) =>
  ['q', 'stage', 'owner', 'reason', 'show', 'sort', 'page', 'cycle', 'active', 'due', 'age'].some(key => new URLSearchParams(search).has(key))

/** The address for a view: defaults are left out so a plain workspace link stays short. */
export function viewSearch(view: ListView): string {
  const params = new URLSearchParams({ view: 'workspace' })
  if (view.q.trim()) params.set('q', view.q.trim())
  if (view.stage) params.set('stage', view.stage)
  if (view.owner) params.set('owner', view.owner)
  if (view.reason) params.set('reason', view.reason)
  if (view.show !== 'attention') params.set('show', view.show)
  if (view.sort !== 'attention') params.set('sort', view.sort)
  if (view.page > 1) params.set('page', String(view.page))
  if (view.cycle) params.set('cycle', view.cycle)
  if (view.activeOnly) params.set('active', '1')
  if (view.actionStatus) params.set('due', view.actionStatus)
  if (view.age) params.set('age', view.age)
  return `?${params}`
}

const day = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
const shortDate = (iso: string) => new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(day(iso))

/** "Overdue by 3 days", "Due today" or "Due 24 Oct", from the server's Sydney due state. */
export function dueText(row: Pick<ListRow, 'next_action_deadline' | 'next_action_due_state'>, today: string): { text: string; urgent: boolean } | null {
  const deadline = row.next_action_deadline
  if (!deadline || !row.next_action_due_state) return null
  if (deadline.includes('T')) return { text: `${row.next_action_due_state === 'overdue' ? 'Overdue' : row.next_action_due_state === 'due_today' ? businessTodayLabel() : 'Due'} · ${formatDeadline(deadline)}`, urgent: row.next_action_due_state !== 'due' }
  if (row.next_action_due_state === 'overdue') {
    const days = Math.max(1, Math.round((day(today) - day(deadline)) / 86_400_000))
    return { text: `Overdue by ${days} ${days === 1 ? 'day' : 'days'}`, urgent: true }
  }
  if (row.next_action_due_state === 'due_today') return { text: businessTodayLabel(), urgent: true }
  return { text: `Due ${shortDate(deadline)}`, urgent: false }
}

/** "4/6" for a known stage; the stage name itself stays the label. */
export function stageStep(stage: string): string | null {
  const index = (lifecycleStages as readonly string[]).indexOf(stage)
  return index < 0 ? null : `${index + 1}/${lifecycleStages.length}`
}

export const initials = (name: string | null) =>
  (name ?? '?').split(/\s+/).filter(Boolean).map(part => part[0]).join('').slice(0, 2).toUpperCase() || '?'

/** "1–20 of 34": the visible slice of the filtered list. */
export function pageLabel(page: Pick<ListPage, 'total' | 'offset' | 'items'>): string {
  if (!page.total) return '0 cases'
  return `${page.offset + 1}–${page.offset + page.items.length} of ${page.total}`
}

const STORAGE = (userId: string) => `donut.workspace.${userId}`

/** Remembered view for Back to workspace links that carry no settings. Storage may be blocked. */
export function loadSavedView(userId: string): ListView | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE(userId)) ?? 'null')
    if (!saved || typeof saved.search !== 'string') return null
    const search = saved.version !== 2 && !new URLSearchParams(saved.search).has('show') ? `${saved.search}&show=all` : saved.search
    return parseView(search)
  } catch { return null }
}

export function saveView(userId: string, view: ListView) {
  try { sessionStorage.setItem(STORAGE(userId), JSON.stringify({ version: 2, search: viewSearch(view) })) } catch { /* The address still holds the view. */ }
}

const PAYMENT_REASONS: readonly string[] = ['payment_review', 'payment_verification', 'finance_follow_up', 'late_payment']

/**
 * The reasons as a person should read them for this stage. Before payroll is processing,
 * payment checks cannot be acted on yet, so the work that can be done now leads.
 */
export function orderedReasons(row: Pick<ListRow, 'reasons' | 'stage'>) {
  const early = (lifecycleStages as readonly string[]).indexOf(row.stage) < (lifecycleStages as readonly string[]).indexOf('Payroll Processing')
  const rank = (code: string) => REASONS.findIndex(r => r.code === code) + (early && PAYMENT_REASONS.includes(code) ? REASONS.length : 0)
  return row.reasons.map((reason, index) => ({ ...reasonMeta(reason.code), text: reason.text, index }))
    .sort((a, b) => rank(a.code) - rank(b.code))
}

/** Offer a concrete next step from the open finding. Recorded follow-ups take precedence in the row. */
export function suggestedFollowUp(row: ListRow, leadingCode?: string): string | undefined {
  const assessment = row.payment_assessment
  const findings = assessment?.reasons.filter(item => item.kind === 'action') ?? []
  if (leadingCode === 'reapproval_required') return 'Ask the approver to confirm the revised hours and rate after recalculation.'
  if (leadingCode === 'blocked' || leadingCode === 'inactive_owner' || leadingCode === 'action_due') return
  if (findings.some(item => item.code === 'FINANCE_FOLLOW_UP')) return 'Follow up on the open Finance investigation and record the response.'
  if (findings.some(item => item.code === 'PS_CODE_REQUIRED' || item.code.startsWith('ATTRIBUTION_'))) return 'Check the PS code, project and payment reference against the request and the payment source.'
  if (findings.some(item => item.code === 'AMOUNT_DIFFERENCE')) return 'Check the approved Above EA amount against the individual Payroll entries, including any instalments.'
  if (row.stage === 'Requested' && leadingCode === 'payroll_risk') return 'Check the current hours and rate with the approver before the payroll cut-off.'
  if (row.stage === 'Approved') return 'Send the approved request to HR and record the submission reference.'
  if (row.stage === 'Submitted to HR') return 'Ask HR whether the approved request reached Salaries and record the ticket reference.'
  if (row.stage === 'Payroll Processing' && assessment?.state === 'pending_verification' && !assessment.actual) {
    return assessment.freshness === 'stale' ? 'Compare the updated evidence before following up with Salaries.' : 'Check the payment reference and processing date with Salaries.'
  }
}

/** The Difference column always says something: a signed difference, a match, or what is still missing. */
export function differenceView(row: Pick<ListRow, 'payment_assessment'>, money: (value: { amount: string; currency: string }, signed?: boolean) => string):
  { text: string; note?: string; tone: 'neg' | 'pos' | 'ok' | 'muted' } {
  const assessment = row.payment_assessment
  const variance = assessment?.variance
  if (variance && /^-?\d+(?:\.\d+)?$/.test(variance.amount)) {
    if (!/[1-9]/.test(variance.amount)) return { text: 'Amounts match', tone: 'ok' }
    return { text: money(variance, true), note: 'vs expected', tone: variance.amount.startsWith('-') ? 'neg' : 'pos' }
  }
  if (assessment?.expected && !assessment.actual) return { text: money(assessment.expected), note: 'Expected · actual unverified', tone: 'muted' }
  if (assessment?.expected) return { text: 'Not compared', tone: 'muted' }
  if (assessment?.actual) return { text: money(assessment.actual), note: 'Actual · expected unverified', tone: 'muted' }
  if (assessment?.freshness === 'stale') return { text: 'Comparison out of date', tone: 'muted' }
  return { text: 'No verified comparison', tone: 'muted' }
}

/** Show the earliest sourced deadline used to rank the Case, without hiding payroll behind an action. */
export function dueView(row: Pick<ListRow, 'next_action_deadline' | 'next_action_due_state' | 'deadline_priority' | 'deadline' | 'deadline_label'>, today: string):
  { text: string; note?: string; urgent: boolean; none?: boolean } {
  const action = dueText(row, today)
  if (action && (!row.deadline || row.deadline_label === 'Next action')) return { ...action, note: 'Next action' }
  const priority = priorityLabel(row)
  if (priority) return { text: priority, note: row.deadline_label ?? undefined, urgent: true }
  if (row.deadline) return { text: formatDeadline(row.deadline), note: row.deadline_label ?? 'Deadline', urgent: false }
  return { text: 'No deadline', urgent: false, none: true }
}
