import assert from 'node:assert/strict'
import { test } from 'vitest'
import { login, logout } from './auth.ts'

test('auth endpoints send correct requests', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch
  const originalStorage = globalAny.localStorage
  const originalSession = globalAny.sessionStorage
  const originalDocument = globalAny.document
  const originalWindow = globalAny.window

  globalAny.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  globalAny.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  globalAny.document = { cookie: '' }
  globalAny.window = { location: { href: 'http://localhost:5173/', origin: 'http://localhost:5173' } }

  let capturedUrl = ''
  let capturedMethod = ''
  let capturedBody: any = null
  globalAny.fetch = async (url: string, init: any) => {
    capturedUrl = url
    capturedMethod = init?.method || 'GET'
    if (init?.body) {
      capturedBody = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    }
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null
      },
      json: async () => ({ user: { id: '1' } }), 
      text: async () => '{}'
    } as any
  }

  try {
    await login('my-username', 'my-password')
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedUrl, '/api/auth/login')
    assert.equal(capturedBody.username, 'my-username')
    assert.equal(capturedBody.password, 'my-password')
    capturedUrl = ''
    capturedMethod = ''
    capturedBody = null
    await logout()
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedUrl, '/api/auth/logout')

  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch

    if (originalStorage === undefined) delete globalAny.localStorage
    else globalAny.localStorage = originalStorage

    if (originalSession === undefined) delete globalAny.sessionStorage
    else globalAny.sessionStorage = originalSession

    if (originalDocument === undefined) delete globalAny.document
    else globalAny.document = originalDocument

    if (originalWindow === undefined) delete globalAny.window
    else globalAny.window = originalWindow
  }
})