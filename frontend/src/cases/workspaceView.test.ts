import assert from 'node:assert/strict'
import { test } from 'vitest'
import { loadWorkspaceView, saveWorkspaceView } from './workspaceView.ts'
import { emptyFilters } from '../api/workspace.ts'

test('workspace view saves, loads and handles corrupt data', () => {
  const globalAny = globalThis as any
  const originalSessionStorage = globalAny.sessionStorage
  const mockStorage = new Map<string, string>()
  
  globalAny.sessionStorage = {
    getItem: (key: string) => mockStorage.get(key) ?? null,
    setItem: (key: string, value: string) => mockStorage.set(key, value),
    removeItem: (key: string) => mockStorage.delete(key)
  }

  const userId = 'user-123'
  const filters = { ...emptyFilters, search: 'test-case' }
  const offset = 10

  try {
    const defaultView = loadWorkspaceView(userId)
    assert.deepEqual(defaultView.filters, emptyFilters)
    assert.equal(defaultView.offset, 0)
    saveWorkspaceView(userId, filters, offset)
    const savedView = loadWorkspaceView(userId)
    assert.deepEqual(savedView.filters, filters)
    assert.equal(savedView.offset, offset)

    globalAny.sessionStorage.setItem(`donut.workspace.${userId}`, JSON.stringify({ filters: { invalid: 'type' }, offset: -5 }))
    const invalidView = loadWorkspaceView(userId)
    assert.deepEqual(invalidView.filters, emptyFilters) 
    assert.equal(invalidView.offset, 0)

    globalAny.sessionStorage.setItem(`donut.workspace.${userId}`, 'invalid-json{')
    const catchView = loadWorkspaceView(userId)
    assert.deepEqual(catchView.filters, emptyFilters)

  } finally {
    if (originalSessionStorage === undefined) {
      delete globalAny.sessionStorage
    } else {
      globalAny.sessionStorage = originalSessionStorage
    }
  }
})

test('workspace view handles storage write failures gracefully', () => {
  const globalAny = globalThis as any
  const originalSessionStorage = globalAny.sessionStorage
  globalAny.sessionStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('Storage is full or blocked') }, 
    removeItem: () => {}
  }

  try {
    saveWorkspaceView('user-err', { q: '', stage: '', owner: '', blocked: '' }, 0)
    assert.ok(true)
  } finally {
    if (originalSessionStorage === undefined) delete globalAny.sessionStorage
    else globalAny.sessionStorage = originalSessionStorage
  }
})