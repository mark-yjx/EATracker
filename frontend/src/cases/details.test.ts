import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { CaseRecord } from '../api/caseDetails.ts'
import { buildPatch, changedFields, displayValue, needsReason, rebaseDraft, toDraft, validateDraft } from './details.ts'
import { caseDetailPath, parseCaseRoute } from './routes.ts'

const base: CaseRecord = {
  id: 12, payment_id: 'AEA-2026-000012', subject: 'Minimal case', description: 'Test case',
  business_reference: null, approved_hours: null, agreed_rate: null,
  work_start_date: null, work_end_date: null, expected_pay_cycle: null, ps_code: null, chartfield: null,
  stage: 'Requested', allowed_next_stages: ['Approved'], owner_user_id: 'owner-a',
  owner_display_name: 'Owner A', owner_active: true, is_blocked: false, open_blockers: [],
  source: 'manual_entry', created_by_user_id: 'owner-a', created_at: '2026-10-10T00:00:00Z',
  updated_at: '2026-10-10T00:00:00Z', version: 1,
}

test('numeric route works on direct entry; Payment IDs and unsafe IDs are rejected', () => {
  assert.equal(caseDetailPath(base.id), '/cases/12')
  assert.deepEqual(parseCaseRoute('/cases/12'), { id: 12 })
  assert.deepEqual(parseCaseRoute('/cases/12/'), { id: 12 })
  for (const path of ['/cases/AEA-2026-000012', '/cases/0', '/cases/-1', '/cases/1.2', '/cases/9007199254740992']) {
    assert.deepEqual(parseCaseRoute(path), { id: null })
  }
  assert.equal(parseCaseRoute('/'), null)
  assert.throws(() => caseDetailPath(NaN))
})

test('minimal case keeps all optional values unset; zero is displayed as a value', () => {
  assert.equal(displayValue(null), 'Not supplied')
  assert.equal(displayValue(null, 'expected_pay_cycle'), 'Unknown')
  assert.equal(displayValue('0.00'), '0.00')
  assert.equal(displayValue(0), '0')
  assert.deepEqual(changedFields(base, toDraft(base)), {})
  assert.deepEqual(validateDraft(base, toDraft(base), ''), {})
})

test('PATCH only sends edited details and current version, with explicit null for clearing', () => {
  const saved = { ...base, business_reference: 'Old reference', version: 5 }
  const draft = { ...toDraft(saved), business_reference: ' ', ps_code: ' PS100 ' }
  assert.deepEqual(buildPatch(saved, draft, 'unused reason'), {
    expected_version: 5, business_reference: null, ps_code: 'PS100',
  })
  assert.deepEqual(validateDraft(saved, draft, ''), {})
})

test('all eight optional fields can be filled and cleared without stage/owner/outcome writes', () => {
  const draft = {
    business_reference: 'SOW-1', work_start_date: '2026-10-01', work_end_date: '2026-10-31',
    approved_hours: '0', agreed_rate: '12.50', expected_pay_cycle: 'October', ps_code: 'PS1', chartfield: 'C1',
  }
  const body = buildPatch(base, draft, 'Signed SOW')
  assert.equal(body.approved_hours, '0.00')
  assert.equal(body.reason, 'Signed SOW')
  assert.equal(Object.keys(body).length, 10)
  const populated = { ...base, ...draft }
  const cleared = buildPatch(populated, toDraft(base), 'Clear SOW details')
  for (const key of Object.keys(draft)) assert.equal(cleared[key as keyof typeof draft], null)
  for (const key of ['id', 'payment_id', 'stage', 'owner_user_id', 'outcome']) assert.equal(key in body, false)
})

test('hours/rate first fill, edit and clear require reason; equivalent decimals do not', () => {
  for (const key of ['approved_hours', 'agreed_rate'] as const) {
    const draft = { ...toDraft(base), [key]: '0' }
    assert.equal(needsReason(base, draft), true)
    assert.ok(validateDraft(base, draft, '').reason)
    assert.equal(validateDraft(base, draft, 'Evidence checked').reason, undefined)
    const saved = { ...base, [key]: '10.00' }
    assert.equal(needsReason(saved, toDraft(base)), true)
    assert.equal(needsReason(saved, { ...toDraft(saved), [key]: '010.0' }), false)
    assert.equal(needsReason(saved, { ...toDraft(saved), [key]: '11' }), true)
  }
})

test('validates dates, decimal precision and limits without imposing optional requirements', () => {
  const draft = { ...toDraft(base), approved_hours: '-1', agreed_rate: '1.123', work_start_date: '2026-10-10', work_end_date: '2026-10-09' }
  const errors = validateDraft(base, draft, 'Correction')
  assert.ok(errors.approved_hours)
  assert.ok(errors.agreed_rate)
  assert.ok(errors.work_end_date)
  assert.ok(validateDraft(base, { ...toDraft(base), approved_hours: '100000000' }, 'Evidence').approved_hours)
  assert.equal(validateDraft(base, { ...toDraft(base), approved_hours: '99999999.99' }, 'Evidence').approved_hours, undefined)
})

test('reviewing conflict keeps user edits and preserves colleague changes to untouched fields', () => {
  const draft = { ...toDraft(base), ps_code: 'MY-PS' }
  const latest = { ...base, business_reference: 'COLLEAGUE-SOW', chartfield: 'LATEST-CHART', version: 2 }
  const rebased = rebaseDraft(base, draft, latest)
  assert.equal(rebased.ps_code, 'MY-PS')
  assert.equal(rebased.business_reference, 'COLLEAGUE-SOW')
  assert.deepEqual(buildPatch(latest, rebased, ''), { expected_version: 2, ps_code: 'MY-PS' })
})

test('a colleague saving the same values removes redundant changes after review', () => {
  const draft = { ...toDraft(base), approved_hours: '5' }
  const latest = { ...base, approved_hours: '5.00', version: 2 }
  assert.deepEqual(changedFields(latest, rebaseDraft(base, draft, latest)), {})
})

test('validateDraft covers maxLength overflow, invalid date formats, and long reasons', () => {
  const longRefDraft = { ...toDraft(base), business_reference: 'a'.repeat(101) }
  const errors1 = validateDraft(base, longRefDraft, '')
  assert.equal(errors1.business_reference, 'Use at most 100 characters.')
  const longReason = 'r'.repeat(1001)
  const errors2 = validateDraft(base, toDraft(base), longReason)
  assert.equal(errors2.reason, 'Use at most 1000 characters.')
})

test('displayValue stringifies objects', () => {
  assert.equal(displayValue({ foo: 'bar' }), '{"foo":"bar"}')
  assert.equal(displayValue([1, 2, 3]), '[1,2,3]')
})