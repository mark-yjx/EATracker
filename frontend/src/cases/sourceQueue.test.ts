import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { PaymentSource, SourceCase } from '../api/paymentSources.ts'
import { caseNeeds, caseStates, cents, isActionable, restoreRequired, sourceOutcome, unallocatedText } from './sourceQueue.ts'

const item = (id: number, extra: Partial<SourceCase> = {}): SourceCase => ({
  case_id: id, payment_id: `P-${id}`, subject: `Case ${id}`, stage: 'Paid', allocated_amount: '100.00', matching: 'matched', amount: 'agrees', handling: 'none', reconciled: false,
  archived: false, owner_display_name: 'Sam', owner_needs_assignment: false, original_due_date: null, ...extra,
})
const source = (cases: SourceCase[], extra: Partial<PaymentSource> = {}): PaymentSource => ({
  id: 's1', source_name: 'Ledger', source_context: 'October', amount_basis: 'total_pay', coverage_status: 'complete', currency: 'AUD', payment_date: '2026-10-20',
  total_amount: '300.00', allocated_amount: '300.00', unallocated_amount: '0.00', usable: true, issues: [], cases, ...extra,
})

test('money is compared exactly in cents', () => {
  assert.equal(cents('0.1'), 10n)
  assert.equal(cents('10'), 1000n)
  assert.equal(cents('-1.05'), -105n)
  assert.equal(cents('0.00'), 0n)
  assert.equal(cents('1.234'), null)
  assert.equal(cents('abc'), null)
  assert.equal(cents(null), null)
})

test('A21: one Case finishing does not finish the source', () => {
  const s = source([item(1, { reconciled: true }), item(2, { amount: 'differs', handling: 'in_review' }), item(3, { matching: 'missing_data', handling: 'needs_evidence' })])
  assert.deepEqual(sourceOutcome(s), { reconciled: false, label: 'In progress · 1 of 3 Cases reconciled' })
  assert.equal(isActionable(s), true)
})

test('all money allocated is not reconciled', () => {
  const s = source([item(1), item(2), item(3)])
  assert.equal(s.unallocated_amount, '0.00')
  assert.equal(sourceOutcome(s).reconciled, false)
})

test('a source is reconciled only when every condition holds', () => {
  const done = [item(1, { reconciled: true }), item(2, { reconciled: true })]
  assert.deepEqual(sourceOutcome(source(done)), { reconciled: true, label: 'Reconciled · all 2 Cases' })
  assert.equal(isActionable(source(done)), false)
  assert.equal(sourceOutcome(source(done, { unallocated_amount: '0.01' })).reconciled, false)
  assert.equal(sourceOutcome(source(done, { unallocated_amount: null })).reconciled, false)
  assert.equal(sourceOutcome(source(done, { coverage_status: 'partial' })).reconciled, false)
  assert.equal(sourceOutcome(source(done, { usable: false })).label, 'Source cannot be used yet')
  assert.equal(sourceOutcome(source([])).label, 'No Case is linked yet')
})

test('unresolved archived work keeps the source open and requires Restore', () => {
  const s = source([item(1, { reconciled: true }), item(2, { archived: true })])
  assert.equal(sourceOutcome(s).reconciled, false)
  assert.deepEqual(restoreRequired(s).map(c => c.case_id), [2])
  assert.equal(isActionable(s), true)
  assert.match(caseNeeds(s.cases[1]).join(' | '), /Supervisor must Restore/)
})

test('an archived Case that was already reconciled needs no Restore', () => {
  const s = source([item(1, { reconciled: true, archived: true })])
  assert.deepEqual(restoreRequired(s), [])
  assert.equal(sourceOutcome(s).reconciled, true)
})

test('a raw due date never invents policy-based payment lateness', () => {
  assert.deepEqual(caseNeeds(item(1, { owner_needs_assignment: true, owner_display_name: null })), ['Needs assignment'])
  assert.deepEqual(caseNeeds(item(1, { original_due_date: '2026-10-01' })), [])
  assert.deepEqual(caseNeeds(item(1, { original_due_date: '2026-12-01' })), [])
  assert.deepEqual(caseNeeds(item(1, { original_due_date: '2026-10-01', reconciled: true })), [])
  assert.deepEqual(caseNeeds(item(1)), [])
})

test('matching, amount and handling are separate; an accepted difference keeps its amount result', () => {
  assert.deepEqual(caseStates(item(1, { matching: 'matched', amount: 'accepted_difference', handling: 'accepted' })), { matching: 'Matched', amount: 'Difference accepted', handling: 'Accepted' })
  assert.deepEqual(caseStates(item(1, { matching: 'missing_data', amount: 'agrees' })), { matching: 'Data missing', amount: 'Amount agrees', handling: 'No handling needed' })
})

test('unallocated money is stated exactly', () => {
  assert.equal(unallocatedText(source([], { unallocated_amount: '0.00' })), 'Fully allocated')
  assert.equal(unallocatedText(source([], { unallocated_amount: '12.50' })), '12.50 AUD unallocated')
  assert.equal(unallocatedText(source([], { unallocated_amount: null })), 'Unallocated amount unknown')
})

test('a current normal assessment leaves the exception queue without completing the Case', () => {
  const s = source([item(1)], { assessment: { state: 'no_open_exception', reasons: [] } })
  assert.equal(isActionable(s), false)
  assert.equal(sourceOutcome(s).reconciled, false)
  assert.equal(isActionable({ ...s, assessment: { state: 'pending_verification', reasons: [] } }), true)
  assert.equal(isActionable({ ...s, cases: [item(1, { archived: true })] }), true)
  assert.equal(isActionable({ ...s, cases: [item(1, { owner_needs_assignment: true })] }), true)
})
