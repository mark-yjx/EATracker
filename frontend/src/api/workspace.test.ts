import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { emptyFilters, loadWorkspace, workspaceQuery } from './workspace.ts'
import { ApiError } from './http.ts'

test('authentication and list failures still reject workspace loading', async () => {
  for (const failedPath of ['/api/cases/summary', '/api/cases?']) {
    vi.stubGlobal('fetch', async (path: string) => path.startsWith(failedPath)
      ? Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in again.' } }, { status: 401 })
      : Response.json(path === '/api/cases/owners' ? [] : { items: [], total: 0 }))
    await assert.rejects(loadWorkspace(emptyFilters, 0, new AbortController().signal), (error: unknown) => error instanceof ApiError && error.status === 401)
    vi.unstubAllGlobals()
  }
})

test('summary outage preserves the actual list, pagination and owners', async () => {
  const list = { items: [{ id: 42 }], total: 21, limit: 20, offset: 20 }
  const owners = [{ user_id: 'owner-id', display_name: 'Owner', active: false }]
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.startsWith('/api/cases/summary')) return Response.json({ error: { code: 'UNAVAILABLE', message: 'Statistics unavailable' } }, { status: 503 })
    return Response.json(path === '/api/cases/owners' ? owners : list)
  })
  const result = await loadWorkspace(emptyFilters, 20, new AbortController().signal)
  assert.deepEqual(result.list, list)
  assert.deepEqual(result.owners, owners)
  assert.equal(result.summary, null)
  assert.equal(result.summaryError, 'Statistics unavailable')
})

test('workspace sends literal search and false blocker filter with the same summary filters', () => {
  assert.equal(workspaceQuery(emptyFilters).toString(), '')
  const query = workspaceQuery({ q: '  100% & payroll  ', stage: 'Submitted to HR', owner: 'owner-id', blocked: 'false' })
  assert.deepEqual(Object.fromEntries(query), { q: '100% & payroll', stage: 'Submitted to HR', owner_user_id: 'owner-id', blocked: 'false' })
})
