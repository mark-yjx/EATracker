import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { CaseRecord } from '../api/caseDetails.ts'
import { attentionOf, keepVisible, missingInputs, toggleOpen } from './inlineReview.ts'

const base = {
  stage: 'Approved', is_blocked: false, open_blockers: [], approved_hours: '10', agreed_rate: '50.00',
  work_start_date: '2026-09-01', work_end_date: '2026-09-30', expected_pay_cycle: 'Oct 2026',
} satisfies Parameters<typeof attentionOf>[0]
const blocker = (description: string) => ({ id: 1, case_id: 1, description } as CaseRecord['open_blockers'][number])

test('toggling opens a row, closes it again, and never changes the old set', () => {
  const none = new Set<number>()
  const one = toggleOpen(none, 7)
  assert.deepEqual([...one], [7])
  assert.deepEqual([...none], [])
  assert.deepEqual([...toggleOpen(one, 7)], [])
  assert.deepEqual([...toggleOpen(one, 9)], [9])
})

test('rows that left the page are closed, and an unchanged set is returned as it was', () => {
  const open = new Set([1, 2, 3])
  assert.deepEqual([...keepVisible(open, [2, 3, 4])].sort(), [2, 3])
  assert.equal(keepVisible(open, [1, 2, 3, 4]), open)
})

test('a complete case has nothing to explain', () => {
  assert.deepEqual(attentionOf(base), [])
})

test('every open blocker is listed with its own reason', () => {
  const reasons = attentionOf({ ...base, is_blocked: true, open_blockers: [blocker('Waiting for the SOW'), blocker('  Rate unclear ')] })
  assert.deepEqual(reasons, [{ kind: 'blocker', text: 'Waiting for the SOW' }, { kind: 'blocker', text: 'Rate unclear' }])
})

test('a blocked case without a recorded reason says so instead of staying silent', () => {
  assert.deepEqual(attentionOf({ ...base, is_blocked: true }), [{ kind: 'blocker', text: 'Blocked. The reason is not recorded.' }])
})

test('missing calculation inputs are named, and work dates count as one input', () => {
  assert.deepEqual(missingInputs({ ...base, approved_hours: null, work_end_date: null }), ['hours', 'work dates'])
  assert.deepEqual(attentionOf({ ...base, agreed_rate: null }), [{ kind: 'missing', text: 'Missing agreed rate.' }])
})

test('zero is a supplied value, not a missing one', () => {
  assert.deepEqual(missingInputs({ ...base, approved_hours: '0', agreed_rate: '0.00' }), [])
})

test('paid and reconciled cases are not asked for inputs, but still show blockers', () => {
  assert.deepEqual(attentionOf({ ...base, stage: 'Paid', approved_hours: null }), [])
  assert.deepEqual(attentionOf({ ...base, stage: 'Reconciled', agreed_rate: null }), [])
  assert.equal(attentionOf({ ...base, stage: 'Paid', is_blocked: true, open_blockers: [blocker('Bank return')] }).length, 1)
})

test('an unrecognised stage is reported', () => {
  assert.deepEqual(attentionOf({ ...base, stage: 'On hold' }), [{ kind: 'stage', text: 'The stage “On hold” is not recognised.' }])
})
