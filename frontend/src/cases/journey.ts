import type { CaseRecord } from '../api/caseDetails.ts'
import type { Calculation } from '../api/calculations.ts'
import type { ReconciliationRead } from '../api/reconciliation.ts'
import type { ReconciliationViewState } from '../reconciliation/view.ts'
import { inputsChanged, lifecycleStages } from './lifecycle.ts'
import { paymentFact } from './checklist.ts'

export type JourneyTask = 'details' | 'calculation' | 'approval' | 'payroll' | 'hr' | 'processing' | 'allocate' | 'evidence' | 'investigation' | 'payment' | 'reconcile' | 'complete' | 'blockers' | 'ownership' | 'unavailable'
/** `alert`: `why` is a blocking reason or error, so it stays visible at every size. */
export type JourneyStep = { task: JourneyTask; title: string; why: string; next: string; alert?: boolean }
export const journeyCopy: Record<JourneyTask, Omit<JourneyStep, 'task'>> = {
  details: { title: 'Confirm the request details', why: '', next: 'Calculate the Above EA amount' },
  calculation: { title: 'Calculate the Above EA amount', why: '', next: 'Record the approval received' },
  approval: { title: 'Was this request approved?', why: '', next: 'Choose the payroll cycle' },
  payroll: { title: 'Choose the payroll cycle', why: '', next: 'Record submission to HR' },
  hr: { title: 'Has this request been submitted to HR?', why: '', next: 'Record Payroll’s processing confirmation' },
  processing: { title: 'Has Payroll confirmed processing?', why: '', next: 'Check this Case’s payment when payment evidence arrives' },
  allocate: { title: 'Check this Case’s payment', why: '', next: 'Check the final payment evidence' },
  evidence: { title: 'Check the payment evidence', why: '', next: 'Record payment when the evidence is ready' },
  investigation: { title: 'Resolve the payment difference', why: 'Explain what you checked, then record the follow-up or request an independent review.', next: 'Return to payment checks after the difference is resolved' },
  payment: { title: 'Record the final payment', why: 'Records payment only; no money is sent.', next: 'Complete reconciliation' },
  reconcile: { title: 'Complete reconciliation', why: '', next: 'View the completed Case and its history' },
  complete: { title: 'This Case is reconciled', why: '', next: 'Return to your workspace' },
  blockers: { title: 'Resolve the open blocker', why: 'Resolve the recorded issue with evidence. Reconciliation cannot be completed while a blocker is open.', next: 'Continue this Case from its saved stage', alert: true },
  ownership: { title: 'Assign an active owner', why: 'The recorded owner can no longer work on this Case. A Supervisor must transfer it to an active colleague.', next: 'Continue this Case from its saved stage', alert: true },
  unavailable: { title: 'Check the saved Case status', why: 'The current stage is not recognised. Review the record before changing it.', next: 'Resume after the status is confirmed', alert: true },
}

/** Presentation only: writes and their eligibility remain with the existing forms/API. */
export function nextJourneyStep(input: {
  record: CaseRecord; calculation: Calculation | null | undefined;
  payroll: { ready: boolean; selected: boolean };
  payment: ReconciliationViewState; reconciliation: ReconciliationRead | null;
}): JourneyStep {
  const { record, calculation, payroll, payment, reconciliation } = input
  const step = (task: JourneyTask, overrides: Partial<JourneyStep> = {}): JourneyStep => ({ task, ...journeyCopy[task], ...overrides })
  if (!lifecycleStages.includes(record.stage as typeof lifecycleStages[number])) return step('unavailable')
  if (record.stage === 'Reconciled') return step('complete')
  if (record.owner_needs_assignment || !record.owner_active) return step('ownership')
  if (record.is_blocked || record.open_blockers.length) return step('blockers')
  if (record.stage === 'Requested') {
    if (['approved_hours', 'agreed_rate', 'work_start_date', 'work_end_date'].some(key => record[key as keyof CaseRecord] === null)) return step('details')
    if (!calculation || inputsChanged(calculation.inputs, record) || calculation.validation.status !== 'valid') return step('calculation')
    return step('approval')
  }
  if (record.stage === 'Approved') return step(payroll.ready && payroll.selected ? 'hr' : 'payroll')
  if (record.stage === 'Submitted to HR') return step('processing')
  if (payment.kind === 'loading' || payment.kind === 'error') return step('evidence', payment.kind === 'loading' ? { why: 'Checking the latest saved payment evidence…' } : { why: payment.explanation, alert: true })
  const snapshot = reconciliation?.snapshot
  const hasAllocation = snapshot?.sources.some(source => source.allocation === 'included') ?? false
  if (!hasAllocation) return step('allocate')
  if (payment.kind !== 'ready') return step('evidence')
  const fact = paymentFact(payment)
  const latest = reconciliation?.investigation.entries.at(-1)
  const finance = reconciliation?.assessment?.reasons.find(reason => reason.code === 'FINANCE_FOLLOW_UP')
  if (finance) return step('investigation', { title: 'Follow up the payment', why: finance.message, alert: true })
  if (fact.state === 'ready' && !fact.settled && ['under', 'over'].includes(payment.snapshot.comparison.kind)) {
    return step('investigation', latest?.status === 'pending_review' ? { title: 'Supervisor review needed', why: 'A proposal has been submitted. A different Supervisor must review it before this Case can continue.', alert: true } : {})
  }
  if (fact.state !== 'ready' || !fact.settled) return step('evidence')
  if (record.stage !== 'Paid') return step('payment')
  // A reopened Case still passes every evidence check, so the recorded reason is the only signal.
  if (record.financial_recheck_reason) return step('reconcile', { title: 'Recheck before completing reconciliation', why: `Reopened: ${record.financial_recheck_reason}`, alert: true })
  return step('reconcile')
}

export const journeyStageLabels = [
  { stage: 'Requested', short: 'Request', description: 'Details, calculation and approval' },
  { stage: 'Approved', short: 'Approve', description: 'Payroll cycle and HR submission' },
  { stage: 'Submitted to HR', short: 'HR', description: 'Confirm payroll is processing' },
  { stage: 'Payroll Processing', short: 'Payroll', description: 'Payment evidence and allocation' },
  { stage: 'Paid', short: 'Paid', description: 'Final reconciliation checks' },
  { stage: 'Reconciled', short: 'Reconcile', description: 'Completed record and history' },
] as const
