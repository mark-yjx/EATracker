import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'vitest'
import { ApiError, NetworkError, formFieldErrors, readCsrfToken, request, requestFull, setUnauthenticatedHandler, setForbiddenHandler } from './http.ts'
import { createCase, creationPayload, newSubmissionId, ownerLabel } from './cases.ts'
import { fetchIdentity, hasCapability } from './auth.ts'
import { setAccountStatus } from './accounts.ts'

type Call = { url: string; init: RequestInit }
const calls: Call[] = []

function stubFetch(status: number, body?: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) {
  calls.length = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers })
  }) as typeof fetch
}

const setCookie = (cookie: string | undefined) => {
  if (cookie === undefined) Reflect.deleteProperty(globalThis, 'document')
  else Object.assign(globalThis, { document: { cookie } })
}
const header = (call: Call, name: string) => (call.init.headers as Record<string, string>)[name]

afterEach(() => { setCookie(undefined); setUnauthenticatedHandler(undefined); setForbiddenHandler(undefined) })

describe('readCsrfToken', () => {
  it('reads the development and production cookie names', () => {
    assert.equal(readCsrfToken('a=1; donut-dev-csrf=tok1; b=2'), 'tok1')
    assert.equal(readCsrfToken('__Host-donut-csrf=tok2'), 'tok2')
  })
  it('ignores unrelated cookies and the HttpOnly session cookie name', () => {
    assert.equal(readCsrfToken('donut-dev-session=secret; other=1'), undefined)
    assert.equal(readCsrfToken(''), undefined)
  })
})

describe('requestFull', () => {
  it('sends same-origin credentials and no CSRF header on reads', async () => {
    setCookie('donut-dev-csrf=tok')
    stubFetch(200, { ok: true })
    await request('GET', '/api/me')
    assert.equal(calls[0].init.credentials, 'same-origin')
    assert.equal(header(calls[0], 'X-CSRF-Token'), undefined)
  })

  it('adds the CSRF proof to writes and serialises the JSON body', async () => {
    setCookie('donut-dev-csrf=tok')
    stubFetch(201, { id: 1 })
    await request('POST', '/api/cases', { body: { subject: 's' }, headers: { 'Idempotency-Key': 'k' } })
    assert.equal(header(calls[0], 'X-CSRF-Token'), 'tok')
    assert.equal(header(calls[0], 'Idempotency-Key'), 'k')
    assert.equal(header(calls[0], 'Content-Type'), 'application/json')
    assert.equal(calls[0].init.body, '{"subject":"s"}')
  })

  it('returns undefined for 204 responses', async () => {
    stubFetch(204)
    assert.equal(await request('POST', '/api/auth/logout'), undefined)
  })

  it('turns the error envelope into an ApiError', async () => {
    stubFetch(409, { error: { code: 'CASE_VERSION_CONFLICT', message: 'changed', current: { version: 3 } }, request_id: 'r1' })
    await assert.rejects(request('PATCH', '/api/cases/1', { body: {} }), (e: unknown) => {
      assert.ok(e instanceof ApiError)
      assert.equal(e.status, 409)
      assert.equal(e.code, 'CASE_VERSION_CONFLICT')
      assert.equal(e.requestId, 'r1')
      assert.deepEqual(e.extra.current, { version: 3 })
      return true
    })
  })

  it('survives an error response that is not JSON', async () => {
    stubFetch(502, undefined, { 'content-type': 'text/html' })
    await assert.rejects(request('GET', '/api/me'), (e: unknown) => e instanceof ApiError && e.status === 502 && e.code === 'UNKNOWN')
  })

  it('maps a failed fetch to NetworkError', async () => {
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    await assert.rejects(request('GET', '/api/me'), NetworkError)
  })

  it('calls the unauthenticated handler for 401 UNAUTHENTICATED only', async () => {
    let called = 0
    setUnauthenticatedHandler(() => { called++ })
    stubFetch(401, { error: { code: 'INVALID_CREDENTIALS', message: 'no' } })
    await assert.rejects(requestFull('POST', '/api/auth/login', { body: {} }))
    assert.equal(called, 0)
    stubFetch(401, { error: { code: 'UNAUTHENTICATED', message: 'expired' } })
    await assert.rejects(requestFull('GET', '/api/cases'))
    assert.equal(called, 1)
  })
})

describe('authorization feedback', () => {
  it('reports capability denials without retrying, and leaves CSRF/origin errors separate', async () => {
    let forbidden = 0
    setForbiddenHandler(() => { forbidden++ })
    for (const code of ['ORIGIN_DENIED', 'CSRF_FAILED', 'FORBIDDEN']) {
      stubFetch(403, { error: { code, message: 'Denied.' } })
      await assert.rejects(request('PATCH', '/api/accounts/1/status', { body: { active: false } }), ApiError)
      assert.equal(calls.length, 1)
    }
    assert.equal(forbidden, 1)
  })
  it('keeps an in-flight response bound to the auth handlers present when its request started', async () => {
    let old = 0, current = 0
    let finish!: (response: Response) => void
    globalThis.fetch = (() => new Promise<Response>(resolve => { finish = resolve })) as typeof fetch
    setUnauthenticatedHandler(() => { old++ })
    const pending = request('GET', '/api/cases')
    setUnauthenticatedHandler(() => { current++ })
    finish(new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401, headers: { 'content-type': 'application/json' } }))
    await assert.rejects(pending, ApiError)
    assert.equal(old, 1)
    assert.equal(current, 0)
  })
})

describe('formFieldErrors', () => {
  it('strips the body. prefix and keeps the first message per field', () => {
    const error = new ApiError(422, 'VALIDATION_ERROR', 'x', { 'body.subject': 'Required.', 'body.approved_hours': 'Enter a value of 0 or more.', 'header.idempotency-key': 'bad' }, undefined, {})
    assert.deepEqual(formFieldErrors(error), { subject: 'Required.', approved_hours: 'Enter a value of 0 or more.', 'header.idempotency-key': 'bad' })
  })
})

describe('auth', () => {
  it('marks only deliberate identity checks as user activity', async () => {
    stubFetch(200, { user: {}, operations_team_id: null, capabilities: [] })
    await fetchIdentity()
    assert.equal(header(calls[0], 'X-User-Activity'), undefined)
    await fetchIdentity(true)
    assert.equal(header(calls[1], 'X-User-Activity'), '1')
  })
  it('checks capabilities without implying other ones', () => {
    const admin = { user: { id: '1', username: 'a', display_name: 'A', active: true }, operations_team_id: null, capabilities: ['account_admin'] }
    assert.equal(hasCapability(admin, 'account_admin'), true)
    assert.equal(hasCapability(admin, 'operations'), false)
    assert.equal(hasCapability(null, 'operations'), false)
  })
})

describe('cases', () => {
  it('leaves blank optional values out instead of sending 0 or empty strings', () => {
    assert.deepEqual(
      creationPayload({ subject: ' S ', description: 'D', business_reference: 'SOW-1', approved_hours: '', agreed_rate: '0', work_start_date: '  ' }),
      { subject: 'S', description: 'D', business_reference: 'SOW-1', agreed_rate: '0' },
    )
  })

  it('sends only the title and description when nothing else is filled in', () => {
    assert.deepEqual(
      creationPayload({ subject: 'S', description: 'D', business_reference: '  ', approved_hours: '', agreed_rate: '', ps_code: '', chartfield: '' }),
      { subject: 'S', description: 'D' },
    )
  })

  it('creates a case with the submission ID as Idempotency-Key and reports replays', async () => {
    stubFetch(201, { id: 1, payment_id: 'AEA-2026-000001' })
    const first = await createCase({ subject: 'S', description: 'D' }, 'sub-12345')
    assert.equal(first.replayed, false)
    assert.equal(first.record.payment_id, 'AEA-2026-000001')
    assert.equal(header(calls[0], 'Idempotency-Key'), 'sub-12345')
    stubFetch(200, { id: 1, payment_id: 'AEA-2026-000001' })
    assert.equal((await createCase({ subject: 'S', description: 'D', business_reference: 'R' }, 'sub-12345')).replayed, true)
  })

  it('creates submission IDs inside the 8 to 100 character range, one per call', () => {
    const a = newSubmissionId()
    const b = newSubmissionId()
    assert.ok(a.length >= 8 && a.length <= 100)
    assert.notEqual(a, b)
  })

  it('marks a disabled owner', () => {
    assert.equal(ownerLabel({ owner_display_name: 'A. Patel', owner_active: false }), 'A. Patel (inactive)')
    assert.equal(ownerLabel({ owner_display_name: 'A. Patel', owner_active: true }), 'A. Patel')
    assert.equal(ownerLabel({ owner_display_name: 'A. Patel' }), 'A. Patel')
  })
})

describe('accounts', () => {
  it('sends the expected version and reason when changing status', async () => {
    stubFetch(200, { id: 'u1', active: false, version: 2 })
    await setAccountStatus('u1', { active: false, expected_version: 1, reason: 'left the team' })
    assert.equal(calls[0].url, '/api/accounts/u1/status')
    assert.equal(calls[0].init.method, 'PATCH')
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { active: false, expected_version: 1, reason: 'left the team' })
  })
})
