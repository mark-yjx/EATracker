import assert from 'node:assert/strict'
import { test } from 'vitest'
import { loadDraft, saveDraft, clearDraft } from './drafts.ts'

test('drafts handles corrupt data and storage failures', () => {
  const KEY = 'donut.case-draft.v1'
  const fakeStorage = new Map<string, string>()
  const mockStore = {
    getItem: (k: string) => fakeStorage.get(k) ?? null,
    setItem: (k: string, v: string) => fakeStorage.set(k, v),
    removeItem: (k: string) => fakeStorage.delete(k)
  }

  mockStore.setItem(KEY, 'null')
  assert.equal(loadDraft('user1', mockStore), null)
  
  mockStore.setItem(KEY, 'just-a-string') 
  assert.equal(loadDraft('user1', mockStore), null)

  mockStore.setItem(KEY, JSON.stringify({ userId: 'user1', values: {} })) // 缺 submissionId
  assert.equal(loadDraft('user1', mockStore), null)

  mockStore.setItem(KEY, JSON.stringify({ userId: 123, submissionId: 's1', values: {} })) // userId 类型错
  assert.equal(loadDraft('user1', mockStore), null)

  const otherUserDraft = { userId: 'user2', submissionId: 's1', values: {} }
  mockStore.setItem(KEY, JSON.stringify(otherUserDraft))
  assert.equal(loadDraft('user1', mockStore), null) 
  mockStore.setItem(KEY, 'invalid-json{')
  assert.equal(loadDraft('user1', mockStore), null)

  const throwingStore = {
    getItem: () => { throw new Error('Storage read fail') },
    setItem: () => { throw new Error('Storage write fail') },
    removeItem: () => { throw new Error('Storage remove fail') },
  }
  
  const validDraft = { userId: 'user1', submissionId: 's1', values: { subject: 'a' } as any }
  saveDraft(validDraft, throwingStore) 
  clearDraft(throwingStore)           
  assert.equal(loadDraft('user1', throwingStore), null) 

  const globalAny = globalThis as any
  const original = Object.getOwnPropertyDescriptor(globalAny, 'sessionStorage')
  Object.defineProperty(globalAny, 'sessionStorage', {
    get() { throw new Error('SecurityError') },
    configurable: true
  })

  try {
    assert.equal(loadDraft('user1', undefined), null)
  } finally {
    if (original) Object.defineProperty(globalAny, 'sessionStorage', original)
    else delete globalAny.sessionStorage
  }
})

test('defaultStore returns sessionStorage when it exists', () => {
  const globalAny = globalThis as any
  const original = Object.getOwnPropertyDescriptor(globalAny, 'sessionStorage')

  const fakeSession = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {}
  }
  Object.defineProperty(globalAny, 'sessionStorage', {
    value: fakeSession,
    configurable: true,
    writable: true
  })

  try {
    assert.equal(loadDraft('user1'), null)
  } finally {
    if (original) Object.defineProperty(globalAny, 'sessionStorage', original)
    else delete globalAny.sessionStorage
  }
})