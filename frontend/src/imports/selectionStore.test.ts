import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { ImportBatch } from '../api/imports.ts'
import { clearSelection, loadSelection, saveSelection } from './selectionStore.ts'

const memory = () => {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } }
}
const batch = {
  id: 'b-1',
  rows: [{ row_id: 'r1', status: 'ready' }, { row_id: 'r2', status: 'ready' }, { row_id: 'r3', status: 'choice_required' }, { row_id: 'r4', status: 'choice_required' }],
  conflict_groups: [{ group_id: 'g1', payment_reference: 'X', row_ids: ['r3', 'r4'], row_numbers: [3, 4] }],
} as unknown as ImportBatch

test('ticks and choices come back after a refresh', () => {
  const store = memory()
  saveSelection('b-1', { excluded: ['r2'], choices: { g1: 'r4' } }, store)
  assert.deepEqual(loadSelection(batch, store), { excluded: ['r2'], choices: { g1: 'r4' } })
})

test('leaving a group out is remembered as null, an undecided group stays missing', () => {
  const store = memory()
  saveSelection('b-1', { excluded: [], choices: { g1: null } }, store)
  assert.deepEqual(loadSelection(batch, store)?.choices, { g1: null })
  saveSelection('b-1', { excluded: [], choices: {} }, store)
  assert.deepEqual(loadSelection(batch, store)?.choices, {})
})

test('ids that do not belong to this batch are dropped', () => {
  const store = memory()
  saveSelection('b-1', { excluded: ['r2', 'r3', 'foreign'], choices: { g1: 'foreign', g9: 'r3' } }, store)
  assert.deepEqual(loadSelection(batch, store), { excluded: ['r2'], choices: {} })
})

test('damaged, missing or cleared storage gives nothing', () => {
  const store = memory()
  assert.equal(loadSelection(batch, store), null)
  store.setItem('donut.import.selection.v1.b-1', '{oops')
  assert.equal(loadSelection(batch, store), null)
  store.setItem('donut.import.selection.v1.b-1', JSON.stringify({ excluded: 'x', choices: {} }))
  assert.equal(loadSelection(batch, store), null)
  saveSelection('b-1', { excluded: [], choices: {} }, store)
  clearSelection('b-1', store)
  assert.equal(loadSelection(batch, store), null)
})

test('blocked storage does not throw', () => {
  const blocked = { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') }, removeItem: () => { throw new Error('blocked') } }
  assert.doesNotThrow(() => saveSelection('b-1', { excluded: [], choices: {} }, blocked))
  assert.equal(loadSelection(batch, blocked), null)
  assert.doesNotThrow(() => clearSelection('b-1', blocked))
})
