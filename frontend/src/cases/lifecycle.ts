// One definition of the payment-case lifecycle for every view (workspace rows, case header, workflow).
// The order mirrors backend/app/modules/cases/workflow.py; which moves are allowed always comes from the
// server's allowed_next_stages, never from this file.

export const lifecycleStages = ['Requested', 'Approved', 'Submitted to HR', 'Payroll Processing', 'Paid', 'Reconciled'] as const
export type LifecycleStage = typeof lifecycleStages[number]

/** What has to happen for a case to reach a stage, phrased as the action a person records. */
const arrivalAction: Record<LifecycleStage, string> = {
  'Requested': 'Create the request',
  'Approved': 'Record the approval',
  'Submitted to HR': 'Submit to HR',
  'Payroll Processing': 'Confirm payroll processing',
  'Paid': 'Confirm payment',
  'Reconciled': 'Reconcile the payment',
}

export type StepState = 'complete' | 'current' | 'upcoming'
export type NextStep =
  | { kind: 'action'; label: string; target: LifecycleStage }
  | { kind: 'waiting'; label: string }
  | { kind: 'done'; label: string }
  | { kind: 'unknown'; label: string }

export type StageProgress = {
  /** -1 when the server reports a stage this page does not know. */
  index: number
  known: boolean
  steps: { stage: LifecycleStage; state: StepState }[]
  complete: boolean
  next: NextStep
}

const isStage = (value: string): value is LifecycleStage => (lifecycleStages as readonly string[]).includes(value)

export function stageProgress(stage: string, allowedNext: readonly string[] = []): StageProgress {
  const index = isStage(stage) ? lifecycleStages.indexOf(stage) : -1
  const known = index >= 0
  const last = lifecycleStages.length - 1
  const steps = lifecycleStages.map((name, position) => ({
    stage: name,
    state: (!known ? 'upcoming' : position < index || (index === last && position === last) ? 'complete' : position === index ? 'current' : 'upcoming') as StepState,
  }))
  const complete = index === last
  let next: NextStep
  if (!known) next = { kind: 'unknown', label: 'Check the change history before updating' }
  else if (complete) next = { kind: 'done', label: 'Complete. No further steps.' }
  else {
    const forward = lifecycleStages[index + 1]
    next = allowedNext.includes(forward)
      ? { kind: 'action', label: arrivalAction[forward], target: forward }
      // Reconciliation is controlled by its own process (cases-api.md §6), so it is awaited, not selected.
      : forward === 'Reconciled' ? { kind: 'waiting', label: 'Awaiting reconciliation' }
      : { kind: 'waiting', label: `Awaiting ${forward}` }
  }
  return { index, known, steps, complete, next }
}

type BlockerLike = { id?: number; description?: unknown }
export type BlockerSummary = { count: number; first: string | null; more: number }

/** The list API types blockers loosely; read only what is safely a string. */
export function blockerSummary(isBlocked: boolean, blockers: readonly unknown[] | null | undefined): BlockerSummary {
  const list = (blockers ?? []) as BlockerLike[]
  const count = Math.max(list.length, isBlocked ? 1 : 0)
  const text = list.map(item => typeof item?.description === 'string' ? item.description.trim() : '').find(Boolean) ?? null
  return { count, first: text, more: Math.max(0, count - 1) }
}

const eventLabels: Record<string, string> = {
  'case.archived': 'Case archived — stage and financial evidence retained',
  'case.deprecated': 'Case archived (legacy event)',
  'case.restored': 'Case restored — current checks still apply',
  'case.payment_completed': 'Final payment execution confirmed with evidence',
  'case.reconciliation_completed': 'Reconciliation explicitly completed',
  'case.created': 'Case created',
  'case.updated': 'Details updated',
  'case.stage_changed': 'Stage changed',
  'case.outcome_recorded': 'External outcome recorded',
  'case.blocker_added': 'Blocker added',
  'case.blocker_updated': 'Blocker updated',
  'case.blocker_resolved': 'Blocker resolved',
}

/** A readable title for a history event; a stage move names where the case went. */
export function historyTitle(eventType: string, changes: Record<string, { old: unknown; new: unknown }>): string {
  const move = changes.stage
  if (move && typeof move.new === 'string') {
    const from = typeof move.old === 'string' && isStage(move.old) ? lifecycleStages.indexOf(move.old) : -1
    const to = isStage(move.new) ? lifecycleStages.indexOf(move.new) : -1
    const verb = from >= 0 && to >= 0 && to < from ? 'Moved back to' : 'Moved to'
    return eventType === 'case.outcome_recorded' ? `Outcome recorded · ${verb.toLowerCase()} ${move.new}` : `${verb} ${move.new}`
  }
  if (eventLabels[eventType]) return eventLabels[eventType]
  const text = eventType.replace(/^case\./, '').replace(/[_.]/g, ' ').trim()
  return text ? text[0].toUpperCase() + text.slice(1) : 'Case activity'
}

export type HistoryKind = 'created' | 'details' | 'stage' | 'outcome' | 'blocker' | 'resolved' | 'other'
export function historyKind(eventType: string, changes: Record<string, unknown>): HistoryKind {
  if (eventType === 'case.created') return 'created'
  if (eventType === 'case.blocker_resolved') return 'resolved'
  if (eventType.startsWith('case.blocker_')) return 'blocker'
  if (eventType === 'case.outcome_recorded') return 'outcome'
  if (eventType === 'case.stage_changed' || 'stage' in changes) return 'stage'
  if (eventType === 'case.updated') return 'details'
  return 'other'
}

export const validationLabels: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' }> = {
  valid: { label: 'Checks passed', tone: 'success' },
  review_required: { label: 'Needs review', tone: 'warning' },
  invalid: { label: 'Checks failed', tone: 'danger' },
}

/** Decimal strings compared without floating point: "10", "10.0" and "10.00" are equal. */
const decimal = (value: string | null) => {
  if (value === null) return null
  const text = value.trim()
  if (!/^\d+(\.\d+)?$/.test(text)) return text
  const [integer, fraction = ''] = text.split('.')
  return `${integer.replace(/^0+(?=\d)/, '')}.${fraction.replace(/0+$/, '')}`
}
type Inputs = { approved_hours: string | null; agreed_rate: string | null; work_start_date: string | null; work_end_date: string | null }
/** A result is out of date only when the inputs it used differ from the case's saved inputs. */
export const inputsChanged = (used: Inputs, saved: Inputs) =>
  decimal(used.approved_hours) !== decimal(saved.approved_hours) || decimal(used.agreed_rate) !== decimal(saved.agreed_rate)
  || used.work_start_date !== saved.work_start_date || used.work_end_date !== saved.work_end_date

export type NextAction = 'history' | 'resolve-blocker' | 'complete-inputs' | 'calculate' | 'review-calculation' | 'move'
export type Next = { action: NextAction | null; title: string; detail: string; button?: string; target?: LifecycleStage; tone: 'action' | 'attention' | 'done' | 'waiting' }
type CalculationLike = { inputs: Inputs; validation: { status: string } }

/** The single most useful thing to do next, decided from data the page already has. */
export function nextStep({ stage, allowedNext, blockers, missing, calculation, saved }: {
  stage: string; allowedNext: readonly string[]; blockers: BlockerSummary; missing: readonly string[]
  /** undefined while results load; null when there is no saved result. */
  calculation: CalculationLike | null | undefined; saved: Inputs
}): Next {
  const progress = stageProgress(stage, allowedNext)
  if (!progress.known) return { action: 'history', title: 'Check this case', detail: `The stage “${stage}” is not recognised. Review the history before changing anything.`, button: 'View history', tone: 'attention' }
  if (progress.complete) return { action: null, title: 'Case complete', detail: 'Reconciled. Nothing else to do.', tone: 'done' }
  if (blockers.count) return { action: 'resolve-blocker', title: blockers.count === 1 ? 'Resolve the blocker' : `Resolve ${blockers.count} blockers`, detail: blockers.first ?? 'A blocker is open on this case.', button: blockers.count === 1 ? 'Resolve blocker' : 'Review blockers', tone: 'attention' }
  if (stage === 'Paid') return { action: null, title: 'Awaiting reconciliation', detail: 'Reconciliation sets the final stage.', tone: 'waiting' }
  if (missing.length) return { action: 'complete-inputs', title: `Add ${missing.length} missing ${missing.length === 1 ? 'input' : 'inputs'}`, detail: missing.join(', '), button: 'Add missing details', tone: 'action' }
  if (calculation === undefined) return { action: null, title: 'Checking the calculation…', detail: '', tone: 'waiting' }
  if (calculation === null) return { action: 'calculate', title: 'Calculate the Above EA amount', detail: 'All four inputs are in place.', button: 'Calculate', tone: 'action' }
  if (inputsChanged(calculation.inputs, saved)) return { action: 'calculate', title: 'Recalculate', detail: 'Hours, rate or dates changed after the last result.', button: 'Recalculate', tone: 'action' }
  if (calculation.validation.status !== 'valid') return { action: 'review-calculation', title: 'Review the calculation', detail: 'The last result needs review before the case moves on.', button: 'View calculation', tone: 'attention' }
  if (progress.next.kind === 'action') return { action: 'move', title: `Move to ${progress.next.target}`, detail: `${progress.next.label} once it is done.`, button: `Move to ${progress.next.target}`, target: progress.next.target, tone: 'action' }
  return { action: null, title: progress.next.label, detail: '', tone: 'waiting' }
}
