import { expect, test } from 'vitest'
import { selectPaymentOption } from './assessment.ts'

test('source choice needs explicit selection or exactly one evidenced allocation', () => {
  const options = [{ payment_id: 'unrelated-newest' }, { payment_id: 'linked' }, { payment_id: 'second-linked' }]
  expect(selectPaymentOption(options, [])).toBeUndefined()
  expect(selectPaymentOption(options, ['linked'])).toBe(options[1])
  expect(selectPaymentOption(options, ['linked', 'second-linked'])).toBeUndefined()
  expect(selectPaymentOption(options, ['linked'], 'unrelated-newest')).toBe(options[0])
  expect(selectPaymentOption(options, ['linked'], 'access-revoked')).toBeUndefined()
  expect(selectPaymentOption(options, ['linked'], '')).toBeUndefined()
})

test('only one reliable identifier match is preselected; names, order and amounts never are', () => {
  const reliable = { payment_id: 'by-id', relation: 'identifier', reliable: true, issues: [] }
  const newest = { payment_id: 'newest', relation: 'none', reliable: false }
  const sowOnly = { payment_id: 'sow', relation: 'reference', reliable: false }
  expect(selectPaymentOption([newest, reliable, sowOnly], [])).toBe(reliable)
  expect(selectPaymentOption([newest, sowOnly], [])).toBeUndefined()
  expect(selectPaymentOption([reliable, { ...reliable, payment_id: 'second-id' }], [])).toBeUndefined()
  expect(selectPaymentOption([{ ...reliable, reliable: false, issues: ['Chartfield differs'] }], [])).toBeUndefined()
  // Choosing "another payment" clears the suggestion.
  expect(selectPaymentOption([reliable], [], '')).toBeUndefined()
})
