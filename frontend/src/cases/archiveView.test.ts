import assert from 'node:assert/strict'
import { test } from 'vitest'
import { archiveFacts, historyMode } from './archiveView.ts'
import type { CaseRecord } from '../api/caseDetails.ts'

const record = { id: 1 } as CaseRecord
const lateDefaults = { expected_payment_date_source: 'Synthetic HR schedule', follow_up_after_days: 1, day_basis: 'sydney_calendar_days' as const, policy_version: 1 }

test('the Phase 2 history address opens the Archived list', () => {
  assert.equal(historyMode('deprecated'), 'archived')
  assert.equal(historyMode('archived'), 'archived')
  assert.equal(historyMode('completed'), 'completed')
  assert.equal(historyMode('other'), null)
  assert.equal(historyMode(null), null)
})

test('archive facts prefer the Phase 3 names and fall back to the Phase 2 names', () => {
  const both = archiveFacts({ ...record, archived_at: 'a', archive_reason: 'new', archived_by_display_name: 'Sam', deprecated_at: 'd', deprecation_reason: 'old', deprecated_by_display_name: 'Lee' })
  assert.deepEqual([both.at, both.reason, both.by], ['a', 'new', 'Sam'])
  const legacy = archiveFacts({ ...record, deprecated_at: 'd', deprecation_reason: 'old', deprecated_by_display_name: 'Lee' })
  assert.deepEqual([legacy.at, legacy.reason, legacy.by], ['d', 'old', 'Lee'])
  const none = archiveFacts(record)
  assert.deepEqual([none.at, none.reason, none.by, none.needsAssignment, none.late], [null, null, null, false, null])
})

test('a missing owner assignment and a late payment are reported, never invented', () => {
  assert.equal(archiveFacts({ ...record, owner_needs_assignment: true }).needsAssignment, true)
  assert.equal(archiveFacts({ ...record, late_payment: { ...lateDefaults, state: 'late', elapsed_days: 1, expected_payment_date: '2026-10-01' } }).late, 'Payment is 1 day past the expected date')
  assert.equal(archiveFacts({ ...record, late_payment: { ...lateDefaults, state: 'late', elapsed_days: 9, expected_payment_date: '2026-10-01' } }).late, 'Payment is 9 days past the expected date')
  assert.equal(archiveFacts({ ...record, late_payment: { ...lateDefaults, state: 'paid_late', elapsed_days: 3, expected_payment_date: '2026-10-01' } }).late, 'Paid after the expected date')
  assert.equal(archiveFacts({ ...record, late_payment: { ...lateDefaults, state: 'not_late', elapsed_days: 0, expected_payment_date: '2026-10-01' } }).late, null)
  assert.equal(archiveFacts({ ...record, late_payment: { ...lateDefaults, state: 'late', elapsed_days: null, expected_payment_date: null } }).late, null)
})
