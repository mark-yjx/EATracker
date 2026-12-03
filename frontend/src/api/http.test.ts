import assert from 'node:assert/strict'
import { test } from 'vitest'
import { 
  request, requestBlob, setUnauthenticatedHandler, 
  readCsrfToken, formFieldErrors, ApiError, NetworkError 
} from './http.ts'

test('readCsrfToken and formFieldErrors parse correctly', () => {
  assert.equal(readCsrfToken('__Host-donut-csrf=abc'), 'abc')
  assert.equal(readCsrfToken('donut-dev-csrf=xyz'), 'xyz')
  assert.equal(readCsrfToken('other=123'), undefined)
  
  const apiErr = new ApiError(400, 'BAD_REQUEST', 'Error', { 'body.subject': 'Required', 'other': 'Test' }, 'req-1', { extra: true })
  assert.deepEqual(formFieldErrors(apiErr), { subject: 'Required', other: 'Test' })
})

test('requestFull handles 204, invalid JSON, and successful responses', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch
  const originalDocument = globalAny.document
  globalAny.document = { cookie: 'donut-dev-csrf=token' } 

  try {
    globalAny.fetch = async () => ({ status: 204, ok: true } as any)
    assert.equal(await request('GET', '/path'), undefined)
    globalAny.fetch = async () => ({
      status: 200, ok: true, headers: { get: () => 'text/plain' }
    } as any)
    await assert.rejects(() => request('GET', '/path'), /invalid JSON response/)
    globalAny.fetch = async () => ({
      status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => { throw new Error() }
    } as any)
    await assert.rejects(() => request('GET', '/path'), /invalid JSON response/)
    globalAny.fetch = async () => ({
      status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({ success: true })
    } as any)
    assert.deepEqual(await request('GET', '/path'), { success: true })
  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
    if (originalDocument === undefined) delete globalAny.document
    else globalAny.document = originalDocument
  }
})

test('requestFull handles network exceptions and 401 hooks', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch
  
  try {
    globalAny.fetch = async () => { throw new Error('Network Down') }
    await assert.rejects(() => request('GET', '/path'), NetworkError)
    globalAny.fetch = async () => { throw new DOMException('Aborted', 'AbortError') }
    await assert.rejects(() => request('GET', '/path'), DOMException)
    let hookCalled = false
    setUnauthenticatedHandler(() => { hookCalled = true })
    globalAny.fetch = async () => ({
      ok: false, status: 401, 
      headers: { get: () => 'application/json' },
      json: async () => ({ error: { code: 'UNAUTHENTICATED', message: 'Unauthorized' } })
    } as any)
    await assert.rejects(() => request('GET', '/path'), /Unauthorized/)
    assert.equal(hookCalled, true)
  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
  }
})

test('requestBlob handles success, network exceptions, and failures', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch
  
  try {
    globalAny.fetch = async () => ({ ok: true, blob: async () => 'fake-blob' } as any)
    assert.equal(await requestBlob('/path'), 'fake-blob')
    globalAny.fetch = async () => { throw new Error('Network fail') }
    await assert.rejects(() => requestBlob('/path'), NetworkError)
    globalAny.fetch = async () => { throw new DOMException('Aborted', 'AbortError') }
    await assert.rejects(() => requestBlob('/path'), DOMException)
    globalAny.fetch = async () => ({ ok: false, status: 500, headers: { get: () => 'text/plain' } } as any)
    await assert.rejects(() => requestBlob('/path'), ApiError)
    globalAny.fetch = async () => ({
      ok: false, status: 500, headers: { get: () => 'application/json' }, json: async () => { throw new Error('Invalid JSON') }
    } as any)
    await assert.rejects(() => requestBlob('/path'), ApiError)
    globalAny.fetch = async () => ({
      ok: false, status: 400, headers: { get: () => 'application/json' }, json: async () => ({ error: { code: 'BAD' } })
    } as any)
    await assert.rejects(() => requestBlob('/path'), ApiError)
  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
  }
})

test('http.ts handles missing content-type headers', async () => {
  const globalAny = globalThis as any
  const originalFetch = globalAny.fetch

  try {
    globalAny.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => undefined }, 
      json: async () => ({})
    } as any)
    await assert.rejects(() => request('GET', '/path'), /NetworkError/)
    globalAny.fetch = async () => ({
      ok: false,
      status: 500,
      headers: { get: () => undefined }, 
    } as any)
    await assert.rejects(() => requestBlob('/path'))

  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
  }
})