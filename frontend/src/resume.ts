// Remembers which page the signed-in user was on, so signing in again after an expired session (or
// reloading the tab) returns there instead of the start page (EA-20: preserve user navigation).
// sessionStorage only, one user only, and removed on a deliberate sign-out. It stores the page name and
// nothing from the page's content. Reopening a specific case needs a case route, which does not exist yet.

const KEY = 'donut.resume.v1'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}

export function saveResume(userId: string, page: string, store: Store | undefined = defaultStore()): void {
  try { store?.setItem(KEY, JSON.stringify({ userId, page })) } catch { /* storage blocked: navigation still works */ }
}

/** The page name saved for this user, or null. The caller checks it against what the account may open. */
export function loadResume(userId: string, store: Store | undefined = defaultStore()): string | null {
  try {
    const raw = store?.getItem(KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const { userId: owner, page } = parsed as Record<string, unknown>
    return owner === userId && typeof page === 'string' ? page : null
  } catch { return null }
}

export function clearResume(store: Store | undefined = defaultStore()): void {
  try { store?.removeItem(KEY) } catch { /* ignore */ }
}
