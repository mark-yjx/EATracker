import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { PaymentRow } from '../api/paymentIntake.ts'
import { outcomeLabel, rowFacts } from './paymentRowView.ts'

const row = (values: Record<string, string | null>, decision: string | null = null) => ({ values, decision }) as PaymentRow

test('the payee and the payment date are shown, the date in the Australian form', () => {
  const facts = rowFacts(row({ recipient_zid: 'z1234567', payment_date: '2026-10-20', amount: '100.00', currency: 'AUD', transaction_id: 'TX-1', chartfield: null, payment_reference: 'PR-1' }))
  assert.deepEqual(facts, [
    { label: 'Employee zID', value: 'z1234567' }, { label: 'Payment Reference', value: 'PR-1' }, { label: 'Transaction ID', value: 'TX-1' },
    { label: 'Amount', value: '100.00 AUD' }, { label: 'Payment Date', value: '20 Oct 2026' },
  ])
})

test('missing values are left out, not shown as blanks', () => {
  assert.deepEqual(rowFacts(row({ amount: '5.00', payment_date: null, recipient_zid: '' })), [{ label: 'Amount', value: '5.00' }])
})

test('each recorded outcome is named, and an unselected row is not recorded', () => {
  assert.equal(outcomeLabel(row({}, 'imported')), 'Recorded as new payment evidence')
  assert.equal(outcomeLabel(row({}, 'duplicate')), 'Already recorded; nothing was added')
  assert.equal(outcomeLabel(row({}, 'conflict')), 'Conflict kept for review')
  assert.equal(outcomeLabel(row({}, 'keep_separate')), 'Kept as a separate payment')
  assert.equal(outcomeLabel(row({})), 'Not recorded')
})
