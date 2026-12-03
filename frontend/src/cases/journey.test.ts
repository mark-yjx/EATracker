import { describe, expect, it } from 'vitest'
import type { Calculation } from '../api/calculations.ts'
import type { ReconciliationRead } from '../api/reconciliation.ts'
import { caseRecord, reconciliation } from '../test/fixtures.ts'
import { reviewState, type ReviewScenario } from '../reconciliation/reviewFixtures.ts'
import { nextJourneyStep } from './journey.ts'

const record = { ...caseRecord(), stage: 'Requested', allowed_next_stages: ['Approved'] }
const calculation: Calculation = {
  id: 1, case_id: record.id, case_version: 1, calculation_version: 1, inputs: record,
  rule: null, amounts: { agreed_amount: '1000.00', base_ea: '600.00', above_ea: '400.00' },
  formula: { version: 'test', expression: '' }, rounding: { mode: 'half_up', scale: 2 }, steps: [],
  validation: { status: 'valid', issues: [] }, calculated_by_user_id: 'owner', calculated_at: '2026-10-20T00:00:00Z',
}
const base = { record, calculation, payroll: { ready: true, selected: false }, payment: reviewState('unavailable'), reconciliation: null as ReconciliationRead | null }
const financial = (stage: string, scenario: ReviewScenario) => ({ ...base, record: { ...record, stage }, payment: reviewState(scenario), reconciliation: reconciliation(record.id, scenario) })

describe('the next actual task in one Case journey', () => {
  it('requires saved inputs and a valid calculation of those same inputs before approval', () => {
    expect(nextJourneyStep({ ...base, record: { ...record, work_end_date: null } }).task).toBe('details')
    expect(nextJourneyStep({ ...base, calculation: null }).task).toBe('calculation')
    expect(nextJourneyStep({ ...base, record: { ...record, agreed_rate: '90' } }).task).toBe('calculation')
    expect(nextJourneyStep({ ...base, calculation: { ...calculation, validation: { status: 'review_required', issues: [] } } }).task).toBe('calculation')
    expect(nextJourneyStep(base).task).toBe('approval')
  })
  it('requires a saved payroll cycle before HR, then guides processing', () => {
    const approved = { ...base, record: { ...record, stage: 'Approved' } }
    expect(nextJourneyStep(approved).task).toBe('payroll')
    expect(nextJourneyStep({ ...approved, payroll: { ready: false, selected: true } }).task).toBe('payroll')
    expect(nextJourneyStep({ ...approved, payroll: { ready: true, selected: true } }).task).toBe('hr')
    expect(nextJourneyStep({ ...base, record: { ...record, stage: 'Submitted to HR' } }).task).toBe('processing')
  })
  it('does not treat a candidate or an unknown amount as an allocated payment', () => {
    expect(nextJourneyStep(financial('Payroll Processing', 'ambiguous')).task).toBe('allocate')
    expect(nextJourneyStep(financial('Payroll Processing', 'unknown')).task).toBe('allocate')
  })
  it.each(['loading', 'error', 'stale', 'partial', 'basis'] as ReviewScenario[])('keeps %s evidence away from completion', scenario => {
    expect(nextJourneyStep(financial('Paid', scenario)).task).toBe('evidence')
  })
  it('guides a real difference to investigation and reads the newest review entry', () => {
    const input = financial('Payroll Processing', 'under')
    expect(nextJourneyStep(input).task).toBe('investigation')
    input.reconciliation.investigation.entries = [
      { id: 'a', status: 'investigating' }, { id: 'b', status: 'pending_review' },
    ] as ReconciliationRead['investigation']['entries']
    expect(nextJourneyStep(input).title).toBe('Supervisor review needed')
    input.reconciliation.investigation.entries.push({ id: 'c', status: 'changes_requested' } as ReconciliationRead['investigation']['entries'][number])
    expect(nextJourneyStep(input).title).toBe('Resolve the payment difference')
  })
  it('distinguishes recording final payment from explicit reconciliation completion', () => {
    expect(nextJourneyStep(financial('Payroll Processing', 'equal')).task).toBe('payment')
    expect(nextJourneyStep(financial('Paid', 'equal')).task).toBe('reconcile')
    expect(nextJourneyStep(financial('Reconciled', 'equal')).task).toBe('complete')
  })
  it('keeps the reason a completed Case was reopened in front of the completion step', () => {
    const input = financial('Paid', 'equal')
    const reopened = nextJourneyStep({ ...input, record: { ...input.record, financial_recheck_reason: 'Hours were questioned.' } })
    expect(reopened).toMatchObject({ task: 'reconcile', title: 'Recheck before completing reconciliation', why: 'Reopened: Hours were questioned.', alert: true })
    expect(nextJourneyStep(input)).toMatchObject({ title: 'Complete reconciliation', why: '' })
  })
  it('marks blocking reasons and errors as alerts so they are never collapsed', () => {
    expect(nextJourneyStep(base).alert).toBeFalsy()
    expect(nextJourneyStep({ ...base, record: { ...record, is_blocked: true } }).alert).toBe(true)
    expect(nextJourneyStep({ ...base, record: { ...record, owner_active: false } }).alert).toBe(true)
    expect(nextJourneyStep(financial('Paid', 'error')).alert).toBe(true)
    expect(nextJourneyStep(financial('Paid', 'loading')).alert).toBeFalsy()
  })
  it('prioritises active ownership and open blockers over advancing', () => {
    expect(nextJourneyStep({ ...base, record: { ...record, owner_needs_assignment: true } }).task).toBe('ownership')
    expect(nextJourneyStep({ ...base, record: { ...record, owner_active: false } }).task).toBe('ownership')
    expect(nextJourneyStep({ ...base, record: { ...record, is_blocked: true } }).task).toBe('blockers')
    expect(nextJourneyStep({ ...base, record: { ...record, stage: 'Unrecognised' } }).task).toBe('unavailable')
  })
})

it('keeps allocation pending when no comparison exists and prioritises explicit finance follow-up', () => {
  const missing = { ...financial('Paid', 'equal'), reconciliation: null }
  expect(nextJourneyStep(missing).task).toBe('allocate')
  const input = financial('Paid', 'equal')
  input.reconciliation.assessment = { ...input.reconciliation.assessment!, reasons: [{ code: 'FINANCE_FOLLOW_UP', kind: 'action', message: 'Ask Finance to verify the payslip' }] }
  expect(nextJourneyStep(input)).toMatchObject({ task: 'investigation', title: 'Follow up the payment', why: 'Ask Finance to verify the payslip', alert: true })
})
