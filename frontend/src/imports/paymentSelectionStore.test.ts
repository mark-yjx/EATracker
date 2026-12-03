import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { PaymentPreview, PaymentRow } from '../api/paymentIntake.ts'
import { clearPaymentSelection, clearPaymentSelections, loadPaymentSelection, retainPaymentSelectionsForOwner, savePaymentSelection, type SelectionOwner } from './paymentSelectionStore.ts'

const row = (id: string, extra: Partial<PaymentRow> = {}) => ({ row_id: id, selectable: true, requires_decision: false, ...extra }) as PaymentRow
const batch = { id: 'b1', rows: [row('a'), row('dup', { requires_decision: true }), row('bad', { selectable: false })] } as PaymentPreview
const memory = () => {
  const data = new Map<string, string>()
  return {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k),
    key: (index: number) => [...data.keys()][index] ?? null, get length() { return data.size },
  }
}
const me: SelectionOwner = { userId: 'u1', teamId: 't1' }

test('ticks and keep-separate decisions survive a refresh', () => {
  const store = memory()
  savePaymentSelection(me, 'b1', { selected: ['a', 'dup'], keepSeparate: ['dup'] }, store)
  assert.deepEqual(loadPaymentSelection(me, batch, store), { selected: ['a', 'dup'], keepSeparate: ['dup'] })
  clearPaymentSelection(me, 'b1', store)
  assert.equal(loadPaymentSelection(me, batch, store), null)
})

test('stale, foreign or unselectable ids are dropped on the way back in', () => {
  const store = memory()
  savePaymentSelection(me, 'b1', { selected: ['a', 'bad', 'ghost', 'dup'], keepSeparate: ['a', 'dup', 'ghost'] }, store)
  assert.deepEqual(loadPaymentSelection(me, batch, store), { selected: ['a', 'dup'], keepSeparate: ['dup'] })
})

test('a keep-separate decision without its row selected is dropped', () => {
  const store = memory()
  savePaymentSelection(me, 'b1', { selected: ['a'], keepSeparate: ['dup'] }, store)
  assert.deepEqual(loadPaymentSelection(me, batch, store), { selected: ['a'], keepSeparate: [] })
})

test('damaged storage is ignored', () => {
  const store = memory()
  const name = 'donut.payment.selection.v2.u1.t1.b1'
  store.setItem(name, '{not json')
  assert.equal(loadPaymentSelection(me, batch, store), null)
  store.setItem(name, JSON.stringify({ selected: 'a' }))
  assert.equal(loadPaymentSelection(me, batch, store), null)
})

test('another user or team never reads a decision it did not make', () => {
  const store = memory()
  savePaymentSelection(me, 'b1', { selected: ['a', 'dup'], keepSeparate: ['dup'] }, store)
  assert.equal(loadPaymentSelection({ userId: 'u2', teamId: 't1' }, batch, store), null)
  assert.equal(loadPaymentSelection({ userId: 'u1', teamId: 't2' }, batch, store), null)
  assert.equal(loadPaymentSelection({ userId: 'u1', teamId: null }, batch, store), null)
})

test('sign-in keeps only this user and team, and drops entries from the un-owned format', () => {
  const store = memory()
  const other: SelectionOwner = { userId: 'u2', teamId: 't1' }
  savePaymentSelection(me, 'b1', { selected: ['a'], keepSeparate: [] }, store)
  savePaymentSelection(other, 'b1', { selected: ['dup'], keepSeparate: ['dup'] }, store)
  store.setItem('donut.payment.selection.v1.b1', JSON.stringify({ selected: ['dup'], keepSeparate: ['dup'] }))
  store.setItem('unrelated', 'kept')
  retainPaymentSelectionsForOwner(me, store)
  assert.deepEqual(loadPaymentSelection(me, batch, store), { selected: ['a'], keepSeparate: [] })
  assert.equal(loadPaymentSelection(other, batch, store), null)
  assert.equal(store.getItem('donut.payment.selection.v1.b1'), null)
  assert.equal(store.getItem('unrelated'), 'kept')
})

test('sign-out clears every payment decision and nothing else', () => {
  const store = memory()
  savePaymentSelection(me, 'b1', { selected: ['a'], keepSeparate: [] }, store)
  store.setItem('donut.payment.selection.v1.b1', '{}')
  store.setItem('unrelated', 'kept')
  clearPaymentSelections(store)
  assert.equal(loadPaymentSelection(me, batch, store), null)
  assert.equal(store.getItem('donut.payment.selection.v1.b1'), null)
  assert.equal(store.getItem('unrelated'), 'kept')
})
