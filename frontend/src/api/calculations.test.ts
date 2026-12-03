import assert from 'node:assert/strict'
import { test } from 'vitest'
import { moneyText, listRules, listCalculations, calculateCase } from './calculations.ts'

test('calculation display preserves large decimal strings and does not turn missing amounts into zero', () => {
  assert.equal(moneyText(null), 'Not available')
  assert.equal(moneyText('0.00'), '$0.00')
  assert.equal(moneyText('999999999999999999.99'), '$999,999,999,999,999,999.99')
  assert.equal(moneyText('3600.00'), '$3,600.00')
  assert.equal(moneyText('45.0000'), '$45.0000')
  assert.equal(moneyText('-12.34'), '−$12.34')
})

test('calculations API endpoints send correct requests', async () => {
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
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
      json: async () => ({}), 
      text: async () => '{}'
    } as any
  }

  try {
    await listRules()
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/calculation-rules')

    await listCalculations(123)
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/cases/123/calculations')

    await calculateCase(123, 5)
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedUrl, '/api/cases/123/calculations')

    assert.deepEqual(capturedBody, { expected_version: 5 })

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
