import assert from 'node:assert/strict'
import { test } from 'vitest'
import { listAccounts } from './accounts.ts'

test('listAccounts builds correct URL', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch

  let capturedUrl = ''
  let capturedMethod = ''

  globalAny.fetch = async (url: string, init: any) => {
    capturedUrl = url
    capturedMethod = init?.method || 'GET'
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name: string) => 'application/json'
      },
      json: async () => []
    } as any
  }

  try {
    await listAccounts()
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/accounts?limit=100&offset=0')

    await listAccounts(50, 10)
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/accounts?limit=50&offset=10')

  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
  }
})