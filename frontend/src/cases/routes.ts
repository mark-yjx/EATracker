export const CASE_ROUTE_EVENT = 'donut:case-route'

export function parseCaseRoute(path: string): { id: number | null } | null {
  if (path !== '/cases' && !path.startsWith('/cases/')) return null
  const match = /^\/cases\/([1-9]\d*)\/?$/.exec(path)
  const id = match ? Number(match[1]) : NaN
  return { id: Number.isSafeInteger(id) ? id : null }
}

export function caseDetailPath(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('A positive numeric case id is required.')
  return `/cases/${id}`
}

/** Creation owner calls this with the POST response's id, never payment_id. */
export function navigateToCase(id: number): void {
  window.history.pushState(null, '', caseDetailPath(id))
  window.dispatchEvent(new Event(CASE_ROUTE_EVENT))
}

/** Only return to the local Workspace; never treat a query string as an external redirect. */
export function workspaceReturnPath(search = window.location.search): string {
  const raw = new URLSearchParams(search).get('return')
  if (!raw?.startsWith('/?')) return '/?view=workspace'
  const url = new URL(raw, 'https://workspace.invalid')
  if (url.origin !== 'https://workspace.invalid' || url.pathname !== '/' || url.searchParams.get('view') !== 'workspace') return '/?view=workspace'
  const safe = new URLSearchParams({ view: 'workspace' })
  for (const key of ['history', 'queue', 'source_view', 'q', 'paid_from', 'paid_to', 'offset']) {
    const value = url.searchParams.get(key)
    if (value) safe.set(key, value)
  }
  return `/?${safe}`
}
