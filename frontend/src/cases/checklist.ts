import { inputsChanged, stageProgress, type BlockerSummary, type LifecycleStage } from './lifecycle.ts'
import { displayVariance, reconciliationMoney, type ReconciliationViewState } from '../reconciliation/view.ts'

// The case page leads with the steps that move this Case to its next stage (agreed 22 Oct).
// The server enforces only the transitions; this order is the team's way of working, so it
// guides rather than forbids: an unfinished step can be skipped with a recorded reason.

export type StepId = 'blocker' | 'inputs' | 'calculate' | 'payroll' | 'compare' | 'settle' | 'move'
/** Where the work for a step happens on the page. */
export type SectionKey = 'blockers' | 'details' | 'calculation' | 'payroll' | 'payment'
export type Step = { id: StepId; title: string; summary: string; done: boolean; section?: SectionKey }

export type Checklist =
  | { kind: 'steps'; target: LifecycleStage; steps: Step[]; current: number; ready: boolean }
  | { kind: 'waiting'; title: string; detail: string }
  | { kind: 'complete' }
  | { kind: 'unknown'; stage: string }

type Inputs = { approved_hours: string | null; agreed_rate: string | null; work_start_date: string | null; work_end_date: string | null }
type CalculationLike = { inputs: Inputs; validation: { status: string }; aboveEa: string | null }
export type PayrollFact = { state: 'loading' } | { state: 'error' } | { state: 'ready'; cycle: string | null }
export type PaymentFact = { state: 'loading' | 'none' | 'stale' | 'error' } | { state: 'ready'; settled: boolean; summary: string }

/** What the final step records, with examples of the evidence it asks for. */
export const MOVE_COPY: Record<Exclude<LifecycleStage, 'Requested' | 'Reconciled'>, { title: string; source: string; reference: string }> = {
  Approved: { title: 'Record the approval', source: 'e.g. Approver email', reference: 'e.g. email date or ID' },
  'Submitted to HR': { title: 'Record the HR submission', source: 'e.g. HR ticket', reference: 'e.g. ticket number' },
  'Payroll Processing': { title: 'Record that payroll is processing it', source: 'e.g. Payroll confirmation', reference: 'e.g. pay run' },
  Paid: { title: 'Record the payment', source: 'e.g. Payroll export', reference: 'e.g. export or payslip reference' },
}

export function buildChecklist({ stage, allowedNext, blockers, missing, inputsSummary, calculation, saved, payroll, payment }: {
  stage: string; allowedNext: readonly string[]; blockers: BlockerSummary
  /** Missing calculation inputs, named for people. */
  missing: readonly string[]; inputsSummary: string
  /** undefined while results load; null when nothing has been calculated. */
  calculation: CalculationLike | null | undefined; saved: Inputs
  payroll: PayrollFact; payment: PaymentFact
}): Checklist {
  const progress = stageProgress(stage, allowedNext)
  if (!progress.known) return { kind: 'unknown', stage }
  if (stage === 'Reconciled') return { kind: 'complete' }
  if (stage === 'Paid') return { kind: 'waiting', title: 'Waiting for reconciliation', detail: 'Reconciliation sets the final stage. There is nothing to do on this Case now.' }
  const target = progress.next.kind === 'action' ? progress.next.target : null
  if (!target || target === 'Requested' || target === 'Reconciled') return { kind: 'waiting', title: progress.next.label, detail: '' }

  const steps: Step[] = []
  if (blockers.count) steps.push({
    id: 'blocker', section: 'blockers', done: false,
    title: blockers.count === 1 ? 'Resolve the blocker' : `Resolve ${blockers.count} blockers`,
    summary: blockers.first ?? 'A blocker is open on this Case.',
  })
  if (stage === 'Requested') {
    steps.push({ id: 'inputs', section: 'details', done: !missing.length, title: 'Add hours, rate and work dates', summary: missing.length ? `Missing ${missing.join(', ')}` : inputsSummary })
    const current = calculation && !inputsChanged(calculation.inputs, saved)
    const valid = !!current && calculation.validation.status === 'valid'
    steps.push({
      id: 'calculate', section: 'calculation', done: valid, title: 'Calculate the Above EA amount',
      summary: calculation === undefined ? 'Checking the saved result…'
        : calculation === null ? 'Not calculated yet'
        : !current ? 'Hours, rate or dates changed since the last result'
        : !valid ? 'The last result needs review'
        : `Above EA ${calculation.aboveEa ?? 'calculated'} · checks passed`,
    })
  }
  if (stage === 'Approved') steps.push({
    id: 'payroll', section: 'payroll', done: payroll.state === 'ready' && !!payroll.cycle, title: 'Choose the payroll cycle',
    summary: payroll.state === 'loading' ? 'Checking…' : payroll.state === 'error' ? 'Payroll information is unavailable' : payroll.cycle ?? 'No payroll cycle chosen',
  })
  if (stage === 'Payroll Processing') {
    const compared = payment.state === 'ready'
    steps.push({
      id: 'compare', section: 'payment', done: compared, title: 'Compare the payment with the expected amount',
      summary: compared ? 'Saved comparison is current' : payment.state === 'stale' ? 'The saved comparison is out of date' : payment.state === 'loading' ? 'Checking…' : payment.state === 'error' ? 'Payment comparison is unavailable' : 'No payment comparison yet',
    })
    steps.push({
      id: 'settle', section: 'payment', done: payment.state === 'ready' && payment.settled, title: 'Settle any difference',
      summary: payment.state === 'ready' ? payment.summary : 'Waiting for a current comparison',
    })
  }
  const copy = MOVE_COPY[target]
  steps.push({ id: 'move', done: false, title: `${copy.title} and move to ${target}`, summary: `Moves the Case to ${target} with the evidence you record.` })
  const current = steps.findIndex(step => !step.done)
  return { kind: 'steps', target, steps, current, ready: steps.every(step => step.done || step.id === 'move') }
}

/** The saved payment comparison, read as the checklist needs it. Unknown is never "settled". */
export function paymentFact(state: ReconciliationViewState): PaymentFact {
  if (state.kind === 'loading') return { state: 'loading' }
  if (state.kind === 'error') return { state: 'error' }
  if (state.kind === 'unavailable') return { state: 'none' }
  if (state.kind === 'stale') return { state: 'stale' }
  const snapshot = state.snapshot
  if (snapshot.difference_reviewed) return { state: 'ready', settled: true, summary: 'Difference accepted · amount kept' }
  const kind = snapshot.comparison.kind
  const variance = displayVariance(snapshot)
  if (kind === 'equal' && variance) return { state: 'ready', settled: true, summary: 'Paid as expected' }
  if ((kind === 'under' || kind === 'over') && variance) {
    const amount = reconciliationMoney({ ...variance, amount: variance.amount.replace(/^-/, '') })
    return { state: 'ready', settled: false, summary: `${amount} ${kind === 'under' ? 'below' : 'above'} expected` }
  }
  const summary = kind === 'partial' ? 'Payment coverage is incomplete' : kind === 'missing' ? 'No matching payment found' : kind === 'ambiguous' ? 'The payment match needs review' : 'The difference is not established yet'
  return { state: 'ready', settled: false, summary }
}
