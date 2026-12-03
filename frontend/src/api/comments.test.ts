import assert from 'node:assert/strict'
import { afterEach, it } from 'vitest'
import { addComment, editComment, listComments, listCommentVersions, withdrawComment, setReaction } from './comments.ts'

const originalFetch = globalThis.fetch
const calls: { url: string; init: RequestInit }[] = []
function stub() {
  calls.length = 0
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ items: [], total: 0, limit: 25, offset: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}
afterEach(() => { globalThis.fetch = originalFetch })

it('reads case-scoped comments and retained versions with pagination', async () => {
  stub()
  await listComments(7, 25, 50)
  await listCommentVersions(7, 12)
  assert.equal(calls[0].url, '/api/cases/7/comments?limit=25&offset=50')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[1].url, '/api/cases/7/comments/12/versions')
})

it('uses server identity and versioned writes without rewriting earlier comments', async () => {
  stub()
  await addComment(7, 'For the team')
  await addComment(7, 'Correction', 12)
  await editComment(7, 12, 2, 'Updated text')
  await withdrawComment(7, 12, 3)
  assert.deepEqual(calls.map(call => JSON.parse(String(call.init.body))), [
    { body: 'For the team' },
    { body: 'Correction', replaces_comment_id: 12 },
    { expected_version: 2, body: 'Updated text' },
    { expected_version: 3, withdrawn: true },
  ])
  assert.deepEqual(calls.map(call => call.init.method), ['POST', 'POST', 'PATCH', 'PATCH'])
  assert.ok(calls.every(call => call.init.credentials === 'same-origin'))
})

it('setReaction sends PUT when on=true and DELETE when on=false', async () => {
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

  globalAny.fetch = async (url: string, init: any) => {
    capturedUrl = url
    capturedMethod = init?.method || 'GET'
    return {
      ok: true,
      status: 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
      json: async () => ({}),
      text: async () => '{}'
    } as any
  }

  try {
    await setReaction(1, 2, 'heart', true)
    assert.equal(capturedMethod, 'PUT')
    assert.equal(capturedUrl, '/api/cases/1/comments/2/reactions/heart')

    await setReaction(1, 2, 'heart', false)
    assert.equal(capturedMethod, 'DELETE')
    assert.equal(capturedUrl, '/api/cases/1/comments/2/reactions/heart')
  } finally {
    if (originalFetch === undefined) delete globalAny.fetch
    else globalAny.fetch = originalFetch
  }
})