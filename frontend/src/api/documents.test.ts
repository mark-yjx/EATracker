import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  isAcceptedFile,
  listDocuments,
  listDocumentVersions,
  uploadDocument,
  documentPage,
} from './documents.ts'

test('isAcceptedFile validates extensions and mime types', () => {
  assert.equal(isAcceptedFile({ name: 'test.PDF', type: '' } as File), true)
  assert.equal(isAcceptedFile({ name: 'test.jpeg', type: '' } as File), true)
  assert.equal(isAcceptedFile({ name: 'test.txt', type: '' } as File), false)
  assert.equal(isAcceptedFile({ name: 'no-ext', type: 'application/pdf' } as File), true)
  assert.equal(isAcceptedFile({ name: 'no-ext', type: 'image/jpeg' } as File), true)
  assert.equal(isAcceptedFile({ name: 'no-ext', type: 'text/plain' } as File), false)
})

test('documents API endpoints send correct requests', async () => {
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
      capturedBody = init.body
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
      json: async () => ([]), 
      blob: async () => new Blob(['fake image'], { type: 'image/png' }), // 新增
      text: async () => '{}'
    } as any
  }

  try {
    await listDocuments(123, 50, 10)
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/cases/123/documents?limit=50&offset=10')
    await listDocumentVersions(123, 'doc-id-1')
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/cases/123/documents/doc-id-1/versions?limit=200&offset=0')
    const mockFile = new File(['dummy content'], 'test.pdf', { type: 'application/pdf' })
    await uploadDocument(123, mockFile)
    
    assert.equal(capturedMethod, 'POST')
    assert.equal(capturedUrl, '/api/cases/123/documents')
    assert.equal(capturedBody instanceof FormData, true)
    
    const fileInForm = capturedBody.get('file') as File
    assert.equal(fileInForm.name, 'test.pdf')
    await documentPage(123, 'doc-id-1', 1, 2)
    assert.equal(capturedMethod, 'GET')
    assert.equal(capturedUrl, '/api/cases/123/documents/doc-id-1/versions/1/pages/2')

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