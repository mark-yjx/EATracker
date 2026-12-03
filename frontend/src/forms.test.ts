import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { clearDraft, hasContent, loadDraft, saveDraft } from './drafts.ts'
import { emptyCaseForm, hasErrors, hasOptionalContent, validateCaseForm, type CaseFormValues } from './validation.ts'

const valid: CaseFormValues = { ...emptyCaseForm, subject: 'Leadership short course', description: 'Delivery of the two-day programme' }

describe('validateCaseForm (S02 AC3)', () => {
  it('accepts the title and description alone; every other value stays unset', () => {
    assert.deepEqual(validateCaseForm(valid), {})
  })

  it('requires only the title and description, not the engagement or SOW reference', () => {
    const errors = validateCaseForm(emptyCaseForm)
    assert.ok(errors.subject && errors.description)
    assert.deepEqual(Object.keys(errors).sort(), ['description', 'subject'])
    assert.equal(hasErrors(errors), true)
  })

  it('treats a whitespace-only reference as not provided', () => {
    assert.deepEqual(validateCaseForm({ ...valid, business_reference: '   ' }), {})
  })

  it('still checks an optional value once it is filled in', () => {
    assert.ok(validateCaseForm({ ...valid, approved_hours: 'abc' }).approved_hours)
    assert.deepEqual(validateCaseForm({ ...valid, ps_code: 'PS-1', chartfield: 'CF-1', business_reference: 'SOW-2026-014' }), {})
  })

  it('knows whether the optional section holds anything', () => {
    assert.equal(hasOptionalContent(valid), false)
    assert.equal(hasOptionalContent({ ...valid, chartfield: ' ' }), false)
    assert.equal(hasOptionalContent({ ...valid, ps_code: 'PS-1' }), true)
  })

  it('treats whitespace-only required fields as missing', () => {
    const errors = validateCaseForm({ ...valid, description: '   ' })
    assert.ok(errors.description)
  })

  it('enforces the server length limits', () => {
    assert.ok(validateCaseForm({ ...valid, subject: 'x'.repeat(201) }).subject)
    assert.ok(validateCaseForm({ ...valid, subject: 'x'.repeat(200) }).subject === undefined)
    assert.ok(validateCaseForm({ ...valid, business_reference: 'x'.repeat(101) }).business_reference)
  })

  it('rejects negative, non-numeric and over-precise hours and rates', () => {
    for (const bad of ['-1', 'abc', '1.234', '1,5', '1e3']) {
      assert.ok(validateCaseForm({ ...valid, approved_hours: bad }).approved_hours, bad)
      assert.ok(validateCaseForm({ ...valid, agreed_rate: bad }).agreed_rate, bad)
    }
    for (const ok of ['0', '20', '20.5', '300.00']) {
      assert.equal(validateCaseForm({ ...valid, approved_hours: ok, agreed_rate: ok }).approved_hours, undefined, ok)
    }
  })

  it('rejects impossible dates and an end date before the start date', () => {
    assert.ok(validateCaseForm({ ...valid, work_start_date: '2026-02-30' }).work_start_date)
    assert.ok(validateCaseForm({ ...valid, work_start_date: '30/10/2026' }).work_start_date)
    const order = validateCaseForm({ ...valid, work_start_date: '2026-10-10', work_end_date: '2026-10-09' })
    assert.ok(order.work_end_date)
    assert.equal(validateCaseForm({ ...valid, work_start_date: '2026-10-10', work_end_date: '2026-10-10' }).work_end_date, undefined)
  })

  it('never repeats the entered value in a message', () => {
    const errors = validateCaseForm({ ...valid, approved_hours: 'SECRET-123' })
    assert.ok(!JSON.stringify(errors).includes('SECRET-123'))
  })
})

class FakeStore {
  data = new Map<string, string>()
  getItem(k: string) { return this.data.get(k) ?? null }
  setItem(k: string, v: string) { this.data.set(k, v) }
  removeItem(k: string) { this.data.delete(k) }
}

describe('draft storage', () => {
  it('restores a draft for the same user, including the submission ID', () => {
    const store = new FakeStore()
    saveDraft({ userId: 'u1', values: valid, submissionId: 'sub-1' }, store)
    const loaded = loadDraft('u1', store)
    assert.equal(loaded?.submissionId, 'sub-1')
    assert.equal(loaded?.values.subject, valid.subject)
  })

  it('never offers one user\'s draft to another account', () => {
    const store = new FakeStore()
    saveDraft({ userId: 'u1', values: valid, submissionId: 'sub-1' }, store)
    assert.equal(loadDraft('u2', store), null)
  })

  it('ignores corrupted or incomplete stored data', () => {
    const store = new FakeStore()
    store.setItem('donut.case-draft.v1', '{not json')
    assert.equal(loadDraft('u1', store), null)
    store.setItem('donut.case-draft.v1', JSON.stringify({ userId: 'u1', submissionId: 's', values: { subject: 'only' } }))
    assert.equal(loadDraft('u1', store), null)
  })

  it('clears the draft on request', () => {
    const store = new FakeStore()
    saveDraft({ userId: 'u1', values: valid, submissionId: 'sub-1' }, store)
    clearDraft(store)
    assert.equal(loadDraft('u1', store), null)
  })

  it('works when storage is unavailable', () => {
    assert.equal(loadDraft('u1', undefined), null)
    assert.doesNotThrow(() => saveDraft({ userId: 'u1', values: valid, submissionId: 's' }, undefined))
    assert.doesNotThrow(() => clearDraft(undefined))
  })

  it('only restores drafts that have content', () => {
    assert.equal(hasContent(emptyCaseForm), false)
    assert.equal(hasContent({ ...emptyCaseForm, subject: ' x ' }), true)
  })
})
