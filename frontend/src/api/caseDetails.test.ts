import assert from 'node:assert/strict'
import { test } from 'vitest'
import { getCase, getCaseHistory, patchCase, addBlocker, updateBlocker } from './caseDetails.ts'
import { ApiError, formFieldErrors, readCsrfToken } from './http.ts'

test('detail and history use numeric URLs; PATCH carries cookie CSRF and only supplied fields', async () => {
  const fetchBefore = globalThis.fetch
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const calls: { path: string; options: RequestInit }[] = []
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'donut-dev-csrf=proof%2Bvalue' } })
  globalThis.fetch = async (path, options = {}) => {
    calls.push({ path: String(path), options })
    return Response.json(String(path).endsWith('/history') ? [] : { id: 12, payment_id: 'AEA-2026-000012', version: 2 })
  }
  try {
    await getCase(12)
    await getCaseHistory(12)
    await patchCase(12, { expected_version: 1, business_reference: null })
    assert.deepEqual(calls.map(call => call.path), ['/api/cases/12', '/api/cases/12/history', '/api/cases/12'])
    assert.equal(calls[2].options.credentials, 'same-origin')
    assert.equal((calls[2].options.headers as Record<string, string>)['X-CSRF-Token'], 'proof+value')
    assert.deepEqual(JSON.parse(calls[2].options.body as string), { expected_version: 1, business_reference: null })
    assert.equal(readCsrfToken('__Host-donut-csrf=secure'), 'secure')
  } finally {
    globalThis.fetch = fetchBefore
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('422 field messages and complete 409 current record survive the API boundary', async () => {
  const fetchBefore = globalThis.fetch
  try {
    globalThis.fetch = async () => Response.json({ error: { code: 'VALIDATION_ERROR', message: 'Check fields.', fields: { 'body.ps_code': 'Invalid code.' } } }, { status: 422 })
    await assert.rejects(patchCase(12, { expected_version: 1, ps_code: 'test' }), error => {
      assert.ok(error instanceof ApiError)
      assert.deepEqual(formFieldErrors(error), { ps_code: 'Invalid code.' })
      return true
    })
    globalThis.fetch = async () => Response.json({ error: { code: 'CASE_VERSION_CONFLICT', message: 'Review latest.', current: { id: 12, version: 2, business_reference: null } } }, { status: 409 })
    await assert.rejects(patchCase(12, { expected_version: 1, ps_code: 'test' }), error => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 409)
      assert.deepEqual(error.extra.current, { id: 12, version: 2, business_reference: null })
      return true
    })
  } finally { globalThis.fetch = fetchBefore }
})

test('addBlocker sends correct POST request', async () => {
  const fetchBefore = globalThis.fetch
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const calls: { path: string; options: RequestInit }[] = []
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'donut-dev-csrf=proof%2Bvalue' } })
  
  globalThis.fetch = async (path, options = {}) => {
    calls.push({ path: String(path), options })
    return Response.json({ id: 1, description: 'blocker' }) 
  }
  
  try {
    await addBlocker(12, { expected_version: 1, description: 'Missing evidence' })
    
    assert.equal(calls[0].path, '/api/cases/12/blockers')
    assert.equal(calls[0].options.method, 'POST')
    assert.deepEqual(JSON.parse(calls[0].options.body as string), { expected_version: 1, description: 'Missing evidence' })
  } finally {
    globalThis.fetch = fetchBefore
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})

test('updateBlocker sends correct PATCH request', async () => {
  const fetchBefore = globalThis.fetch
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const calls: { path: string; options: RequestInit }[] = []
  
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: 'donut-dev-csrf=proof%2Bvalue' } })
  
  globalThis.fetch = async (path, options = {}) => {
    calls.push({ path: String(path), options })
    return Response.json({ id: 1, resolved: true })
  }
  
  try {
    await updateBlocker(12, 99, { expected_version: 1, resolved: true, resolution_note: 'Done' })
    
    assert.equal(calls[0].path, '/api/cases/12/blockers/99')
    assert.equal(calls[0].options.method, 'PATCH')
    assert.deepEqual(JSON.parse(calls[0].options.body as string), { expected_version: 1, resolved: true, resolution_note: 'Done' })
  } finally {
    globalThis.fetch = fetchBefore
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore)
    else Reflect.deleteProperty(globalThis, 'document')
  }
})