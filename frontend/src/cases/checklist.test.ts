import assert from 'node:assert/strict'
import { test } from 'vitest'
import { buildChecklist } from './checklist.ts'

const saved = { approved_hours: '8.00', agreed_rate: '100.00', work_start_date: '2026-10-16', work_end_date: '2026-10-17' }
const base = {
  stage: 'Requested', allowedNext: ['Approved'], blockers: { count: 0, first: null, more: 0 }, missing: [], inputsSummary: '8 hrs × $100/hr',
  calculation: { inputs: saved, validation: { status: 'valid' }, aboveEa: '$440.00' }, saved,
  payroll: { state: 'ready' as const, cycle: null }, payment: { state: 'none' as const },
}
const steps = (list: ReturnType<typeof buildChecklist>) => list.kind === 'steps' ? list.steps.map(step => [step.id, step.done]) : list.kind

test('requested: inputs, calculation, then record the approval', () => {
  const list = buildChecklist({ ...base, calculation: null, missing: ['hours', 'agreed rate'] })
  assert.deepEqual(steps(list), [['inputs', false], ['calculate', false], ['move', false]])
  assert.equal(list.kind === 'steps' && list.current, 0)
  assert.equal(list.kind === 'steps' && list.steps[0].summary, 'Missing hours, agreed rate')
  const ready = buildChecklist(base)
  assert.equal(ready.kind === 'steps' && ready.current, 2)
  assert.equal(ready.kind === 'steps' && ready.ready, true)
  assert.equal(ready.kind === 'steps' && ready.steps[2].title, 'Record the approval and move to Approved')
  assert.equal(ready.kind === 'steps' && ready.steps[1].summary, 'Above EA $440.00 · checks passed')
})

test('a result made from older inputs or needing review is not done', () => {
  const changed = buildChecklist({ ...base, saved: { ...saved, approved_hours: '9.00' } })
  assert.equal(changed.kind === 'steps' && changed.steps[1].done, false)
  assert.equal(changed.kind === 'steps' && changed.steps[1].summary, 'Hours, rate or dates changed since the last result')
  const invalid = buildChecklist({ ...base, calculation: { ...base.calculation, validation: { status: 'review_required' } } })
  assert.equal(invalid.kind === 'steps' && invalid.current, 1)
})

test('a blocker comes first on every stage', () => {
  const list = buildChecklist({ ...base, stage: 'Approved', allowedNext: ['Submitted to HR', 'Requested'], blockers: { count: 1, first: 'Letter missing', more: 0 }, payroll: { state: 'ready', cycle: 'October · current run' } })
  assert.deepEqual(steps(list), [['blocker', false], ['payroll', true], ['move', false]])
  assert.equal(list.kind === 'steps' && list.current, 0)
  assert.equal(list.kind === 'steps' && list.ready, false)
})

test('approved needs a payroll cycle; submitted needs only the record', () => {
  const approved = buildChecklist({ ...base, stage: 'Approved', allowedNext: ['Submitted to HR', 'Requested'] })
  assert.deepEqual(steps(approved), [['payroll', false], ['move', false]])
  assert.equal(approved.kind === 'steps' && approved.steps[0].summary, 'No payroll cycle chosen')
  const submitted = buildChecklist({ ...base, stage: 'Submitted to HR', allowedNext: ['Payroll Processing', 'Approved'] })
  assert.deepEqual(steps(submitted), [['move', false]])
  assert.equal(submitted.kind === 'steps' && submitted.target, 'Payroll Processing')
})

test('payroll processing: compare, settle the difference, then record the payment', () => {
  const none = buildChecklist({ ...base, stage: 'Payroll Processing', allowedNext: ['Paid', 'Submitted to HR'] })
  assert.deepEqual(steps(none), [['compare', false], ['settle', false], ['move', false]])
  const open = buildChecklist({ ...base, stage: 'Payroll Processing', allowedNext: ['Paid'], payment: { state: 'ready', settled: false, summary: '$30.00 below expected' } })
  assert.deepEqual(steps(open), [['compare', true], ['settle', false], ['move', false]])
  assert.equal(open.kind === 'steps' && open.steps[1].summary, '$30.00 below expected')
  const stale = buildChecklist({ ...base, stage: 'Payroll Processing', allowedNext: ['Paid'], payment: { state: 'stale' } })
  assert.equal(stale.kind === 'steps' && stale.steps[0].summary, 'The saved comparison is out of date')
  const settled = buildChecklist({ ...base, stage: 'Payroll Processing', allowedNext: ['Paid'], payment: { state: 'ready', settled: true, summary: 'Difference accepted' } })
  assert.equal(settled.kind === 'steps' && settled.ready, true)
})

test('paid waits for reconciliation; reconciled and unknown stages are not guided', () => {
  assert.equal(buildChecklist({ ...base, stage: 'Paid', allowedNext: ['Payroll Processing'] }).kind, 'waiting')
  assert.equal(buildChecklist({ ...base, stage: 'Reconciled', allowedNext: [] }).kind, 'complete')
  assert.equal(buildChecklist({ ...base, stage: 'On hold', allowedNext: [] }).kind, 'unknown')
})

test('payment facts: accepted or equal is settled; a difference names its size', async () => {
  const { paymentFact } = await import('./checklist.ts')
  const { reviewState } = await import('../reconciliation/reviewFixtures.ts')
  assert.deepEqual(paymentFact({ kind: 'unavailable', explanation: '' }), { state: 'none' })
  assert.deepEqual(paymentFact({ kind: 'loading' }), { state: 'loading' })
  const under = reviewState('under')
  assert.ok(under.kind === 'ready')
  assert.deepEqual(paymentFact(under), { state: 'ready', settled: false, summary: '$10.00 below expected' })
  if (under.kind === 'ready') {
    assert.equal((paymentFact({ kind: 'ready', snapshot: { ...under.snapshot, difference_reviewed: true } }) as { settled: boolean }).settled, true)
    assert.deepEqual(paymentFact({ kind: 'stale', snapshot: under.snapshot, explanation: '' }), { state: 'stale' })
  }
})

test('loading and unavailable step data stay distinct from a completed check', () => {
  const summary = (input: Parameters<typeof buildChecklist>[0], id: string) => {
    const result = buildChecklist(input)
    assert.ok(result.kind === 'steps')
    return result.steps.find(step => step.id === id)?.summary
  }
  assert.equal(summary({ ...base, calculation: undefined }, 'calculate'), 'Checking the saved result…')
  assert.equal(summary({ ...base, calculation: { ...base.calculation, aboveEa: null } }, 'calculate'), 'Above EA calculated · checks passed')
  for (const [state, expected] of [['loading', 'Checking…'], ['error', 'Payroll information is unavailable']] as const) {
    assert.equal(summary({ ...base, stage: 'Approved', allowedNext: ['Submitted to HR'], payroll: { state } }, 'payroll'), expected)
  }
  for (const [state, expected] of [['loading', 'Checking…'], ['error', 'Payment comparison is unavailable']] as const) {
    assert.equal(summary({ ...base, stage: 'Payroll Processing', allowedNext: ['Paid'], payment: { state } }, 'compare'), expected)
  }
  const blocked = buildChecklist({ ...base, blockers: { count: 2, first: null, more: 1 } })
  assert.ok(blocked.kind === 'steps')
  assert.deepEqual(blocked.steps[0], { id: 'blocker', section: 'blockers', done: false, title: 'Resolve 2 blockers', summary: 'A blocker is open on this Case.' })
})

test('failed comparisons and positive or incomplete variances never masquerade as settled', async () => {
  const { paymentFact } = await import('./checklist.ts')
  const { reviewState } = await import('../reconciliation/reviewFixtures.ts')
  assert.deepEqual(paymentFact({ kind: 'error', explanation: 'Offline' }), { state: 'error' })
  for (const [scenario, summary] of [['over', '$10.00 above expected'], ['partial', 'Payment coverage is incomplete'], ['ambiguous', 'The payment match needs review']] as const) {
    assert.deepEqual(paymentFact(reviewState(scenario)), { state: 'ready', settled: false, summary })
  }
})
