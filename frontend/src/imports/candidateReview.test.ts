import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { ExtractedField, ExtractionCandidate } from '../api/emailIntake.ts'
import { ambiguousFields, caseDraft, locationText, matchText, paymentDraft, previewBlocker, reviewedValues, routeOf } from './candidateReview.ts'

const source = { part_id: 'p', filename: 'mail.pdf', page: 2, row: null, line: 7, cell: null, snippet: 's' }
const field = (suggested: string | null, alternatives: string[] = []): ExtractedField => ({ raw: suggested ?? '', suggested, alternatives, source, issues: [] })
const candidate = (extra: Partial<ExtractionCandidate> = {}): ExtractionCandidate => ({
  id: 'c1', part_id: 'p', classification: 'expected_request', classification_reason: 'r', fields: {}, issues: [], match_status: 'no_match', matches: [], proposed_case_values: {}, ...extra,
})

test('requests and payments take different routes; nothing else is routed', () => {
  assert.equal(routeOf(candidate()), 'case')
  assert.equal(routeOf(candidate({ classification: 'actual_payment' })), 'payment')
  assert.equal(routeOf(candidate({ classification: 'supporting_evidence' })), 'none')
  assert.equal(routeOf(candidate({ classification: 'unknown' })), 'none')
})

test('the Case form starts from the extractor proposal and leaves the rest empty', () => {
  const draft = caseDraft(candidate({ proposed_case_values: { subject: 'Tutor pay', agreed_rate: null } }))
  assert.equal(draft.subject, 'Tutor pay')
  assert.equal(draft.agreed_rate, '')
  assert.equal(draft.description, '')
})

test('the payment form maps extracted names onto the payment template, first suggestion only', () => {
  const draft = paymentDraft(candidate({ classification: 'actual_payment', fields: { unclassified_amount: [field(null), field('1200.00')], source_transaction_id: [field('TX-9')], employee_zid: [field('z1234567')], noise: [field('x')] } }))
  assert.equal(draft.amount, '1200.00')
  assert.equal(draft.transaction_id, 'TX-9')
  assert.equal(draft.recipient_zid, 'z1234567')
  assert.equal('noise' in draft, false)
  assert.equal(draft.payment_date, '')
})

test('a field with several different values is flagged for the person to choose', () => {
  const c = candidate({ fields: { amount: [field('10', ['12'])], subject: [field('a'), field('a')], rate: [field('5'), field('6')], empty: [field(null)] } })
  assert.deepEqual(ambiguousFields(c).sort(), ['amount', 'rate'])
})

test('blank review values are sent as null, not as empty text', () => {
  assert.deepEqual(reviewedValues({ a: ' x ', b: '  ', c: '' }), { a: 'x', b: null, c: null })
})

test('previewing needs the person to confirm the kind, explain it and give at least one value', () => {
  const some = { subject: 'x' }
  assert.match(previewBlocker('none', true, 'n', some) ?? '', /not previewed/)
  assert.match(previewBlocker('case', false, 'n', some) ?? '', /expected payment request/)
  assert.match(previewBlocker('payment', false, 'n', some) ?? '', /actual payment evidence/)
  assert.match(previewBlocker('case', true, '  ', some) ?? '', /Explain/)
  assert.match(previewBlocker('case', true, 'n', { subject: null }) ?? '', /at least one field/)
  assert.equal(previewBlocker('case', true, 'n', some), null)
})

test('source locations and match states are readable', () => {
  assert.equal(locationText(field('a')), 'mail.pdf (page 2, line 7)')
  assert.equal(locationText({ ...field('a'), source: { ...source, page: null, line: null } }), 'mail.pdf')
  assert.match(matchText(candidate({ match_status: 'identity_conflict' })), /different Cases/)
})
