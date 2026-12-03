import { emptyFilters, type WorkspaceFilters } from '../api/workspace.ts'

export function retainWorkspaceViewForUser(userId: string) {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith('donut.workspace.') && key !== `donut.workspace.${userId}`) sessionStorage.removeItem(key)
    }
  } catch { /* Storage isolation must also work when storage is blocked. */ }
}

export function clearWorkspaceViews() {
  try { for (const key of Object.keys(sessionStorage)) if (key.startsWith('donut.workspace.')) sessionStorage.removeItem(key) } catch { /* ignore */ }
}
export function loadWorkspaceView(userId: string): { filters: WorkspaceFilters; offset: number } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(`donut.workspace.${userId}`) ?? 'null')
    if (saved && Object.keys(emptyFilters).every(key => typeof saved.filters?.[key] === 'string') && Number.isSafeInteger(saved.offset) && saved.offset >= 0) return saved
  } catch { /* A blocked storage area must not block the workspace. */ }
  return { filters: emptyFilters, offset: 0 }
}
export function saveWorkspaceView(userId: string, filters: WorkspaceFilters, offset: number) {
  try { sessionStorage.setItem(`donut.workspace.${userId}`, JSON.stringify({ filters, offset })) } catch { /* In-memory navigation still works. */ }
}
