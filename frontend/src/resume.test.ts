import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { clearResume, loadResume, saveResume } from './resume.ts'

class FakeStore {
  data = new Map<string, string>()
  getItem(k: string) { return this.data.get(k) ?? null }
  setItem(k: string, v: string) { this.data.set(k, v) }
  removeItem(k: string) { this.data.delete(k) }
}

describe('resume point', () => {
  it('returns the saved page to the same user', () => {
    const store = new FakeStore()
    saveResume('u1', 'Imports', store)
    assert.equal(loadResume('u1', store), 'Imports')
  })
  it('never returns one user\'s page to another account', () => {
    const store = new FakeStore()
    saveResume('u1', 'Accounts', store)
    assert.equal(loadResume('u2', store), null)
  })
  it('is removed on request, e.g. at a deliberate sign-out', () => {
    const store = new FakeStore()
    saveResume('u1', 'Imports', store)
    clearResume(store)
    assert.equal(loadResume('u1', store), null)
  })
  it('ignores corrupted data and works without storage', () => {
    const store = new FakeStore()
    store.setItem('donut.resume.v1', 'not json')
    assert.equal(loadResume('u1', store), null)
    store.setItem('donut.resume.v1', JSON.stringify({ userId: 'u1', page: 42 }))
    assert.equal(loadResume('u1', store), null)
    assert.equal(loadResume('u1', undefined), null)
    assert.doesNotThrow(() => saveResume('u1', 'Imports', undefined))
    assert.doesNotThrow(() => clearResume(undefined))
  })
})

class ThrowingStore {
  getItem(_k: string): never { throw new Error('Storage blocked') }
  setItem(_k: string, _v: string) { throw new Error('Storage blocked') }
  removeItem(_k: string) { throw new Error('Storage blocked') }
}

describe('resume point - storage exceptions', () => {
  it('handles exceptions thrown by the underlying store', () => {
    const throwingStore = new ThrowingStore()

    assert.doesNotThrow(() => saveResume('u1', 'Imports', throwingStore))

    assert.equal(loadResume('u1', throwingStore), null)

    assert.doesNotThrow(() => clearResume(throwingStore))
  })

  it('handles sessionStorage throwing an error', () => {
    const globalAny = globalThis as any
    const original = Object.getOwnPropertyDescriptor(globalAny, 'sessionStorage')
    Object.defineProperty(globalAny, 'sessionStorage', {
      get() { throw new Error('SecurityError: blocked') },
      configurable: true
    })

    try {
      assert.equal(loadResume('u1'), null)
    } finally {
      if (original) Object.defineProperty(globalAny, 'sessionStorage', original)
      else delete globalAny.sessionStorage
    }
  })
})

it('resume covers edge branches for storage and parsed types', () => {
  const KEY = 'donut.resume.v1'
  const globalAny = globalThis as any
  const originalSession = globalAny.sessionStorage
  globalAny.sessionStorage = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {}
  }
  try {
    saveResume('user1', 'page1') 
  } finally {
    if (originalSession === undefined) delete globalAny.sessionStorage
    else globalAny.sessionStorage = originalSession
  }

  const fakeStorage = new Map<string, string>()
  const mockStore = {
    getItem: (k: string) => fakeStorage.get(k) ?? null,
    setItem: (k: string, v: string) => fakeStorage.set(k, v),
    removeItem: (k: string) => fakeStorage.delete(k)
  }

  mockStore.setItem(KEY, JSON.stringify(false))
  assert.equal(loadResume('user1', mockStore), null)

  mockStore.setItem(KEY, JSON.stringify(123))
  assert.equal(loadResume('user1', mockStore), null)
})