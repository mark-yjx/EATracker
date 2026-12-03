import { test } from 'vitest'
import assert from 'node:assert/strict'
import { displayVariance, reconciliationMoney } from '../reconciliation/view.ts'
import { reviewState } from '../reconciliation/reviewFixtures.ts'

test('comparison amounts preserve cents beyond Number precision and distinguish zero from unknown', () => {
  assert.equal(reconciliationMoney(null), 'Not available')
  assert.equal(reconciliationMoney({ amount: '0.00', currency: 'AUD' }), '$0.00')
  assert.equal(reconciliationMoney({ amount: '-0.00', currency: 'AUD' }, true), '$0.00')
  assert.equal(reconciliationMoney({ amount: '9007199254740993.01', currency: 'AUD' }), '$9,007,199,254,740,993.01')
  assert.equal(reconciliationMoney({ amount: '-10.00', currency: 'AUD' }, true), '−$10.00')
  assert.equal(reconciliationMoney({ amount: '10.00', currency: 'AUD' }, true), '+$10.00')
  assert.equal(reconciliationMoney({ amount: '1000.00', currency: 'USD' }), 'USD 1,000.00')
  assert.equal(reconciliationMoney({ amount: '', currency: 'AUD' }), 'Not available')
  assert.equal(reconciliationMoney({ amount: 'NaN', currency: 'AUD' }), 'Not available')
})

test('incomplete, ambiguous and unconfirmed-basis data cannot display a definitive variance', () => {
  for (const scenario of ['unknown', 'basis', 'partial', 'ambiguous'] as const) {
    const state = reviewState(scenario)
    assert.equal(state.kind, 'ready')
    if (state.kind !== 'ready') throw new Error('Fixture must be ready')
    state.snapshot.comparison.variance = { amount: '-200.00', currency: 'AUD' }
    assert.equal(displayVariance(state.snapshot), null, scenario)
  }
})

test('the display uses a supplied variance only for comparable currencies and complete coverage', () => {
  const state = reviewState('under')
  if (state.kind !== 'ready') throw new Error('Fixture must be ready')
  assert.deepEqual(displayVariance(state.snapshot), { amount: '-10.00', currency: 'AUD' })
  state.snapshot.actual.amount = { amount: '390.00', currency: 'USD' }
  assert.equal(displayVariance(state.snapshot), null)
  state.snapshot.actual.amount = { amount: '390.00', currency: 'AUD' }
  state.snapshot.actual.basis = 'agreed_amount'
  assert.equal(displayVariance(state.snapshot), null)
  state.snapshot.actual.basis = 'above_ea'
  state.snapshot.coverage.status = 'unknown'
  assert.equal(displayVariance(state.snapshot), null)
})

test('rejects ambiguous comparisons even with complete amounts, and malformed retained amounts', () => {
  const state = reviewState('under')
  assert.ok(state.kind === 'ready')
  for (const kind of ['unknown', 'partial', 'ambiguous'] as const) {
    assert.equal(displayVariance({ ...state.snapshot, comparison: { ...state.snapshot.comparison, kind } }), null)
  }
  assert.equal(reconciliationMoney({ amount: '1.001', currency: 'AUD' }), '$1.001')
  state.snapshot.expected.amount = { amount: 'not a number', currency: 'AUD' }
  assert.equal(displayVariance(state.snapshot), null)
})
