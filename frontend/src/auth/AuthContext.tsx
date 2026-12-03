import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fetchIdentity, login, logout, type Identity } from '../api/auth.ts'
import { ApiError, NetworkError, setUnauthenticatedHandler, setForbiddenHandler } from '../api/http.ts'
import { capabilityKey } from './access.ts'
import SessionExpiryWarning from './SessionExpiryWarning.tsx'
import { shouldPing } from '../activity.ts'
import { clearDraft, loadDraft } from '../drafts.ts'
import { clearResume, loadResume } from '../resume.ts'
import { clearPaymentSelections, retainPaymentSelectionsForOwner } from '../imports/paymentSelectionStore.ts'
import { clearWorkspaceViews, retainWorkspaceViewForUser } from '../cases/workspaceView.ts'
import { clearDetailDrafts, retainDetailDraftsForUser } from '../cases/drafts.ts'
import { clearWorkflowDrafts, retainWorkflowDraftsForUser } from '../cases/workflowDrafts.ts'
import { clearCommentDrafts, retainCommentDraftsForUser } from '../cases/commentDrafts.ts'

// Session state for S01. The server owns identity: the browser keeps only what GET /api/me returned
// and never sends a role, team or actor of its own (docs/auth-api.md).

export type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated'
/** Why the sign-in screen is showing: a session that ended, or a deliberate sign-out. */
export type SignInNotice = 'expired' | 'signed-out' | null
/** Outcome of a failed sign-in. The wording shown for each is chosen by the screen. */
export type SignInFailure = 'invalid' | 'unavailable' | 'blocked' | 'other'

type AuthValue = {
  status: AuthStatus
  identity: Identity | null
  notice: SignInNotice
  /** True when the first identity check could not reach the service (as opposed to "not signed in"). */
  serviceDown: boolean
  accessNotice: string
  refreshAccess: () => Promise<void>
  signIn: (username: string, password: string) => Promise<SignInFailure | null>
  /** Resolves true once the session is gone. Resolves false if the server could not be asked. */
  signOut: () => Promise<boolean>
  /** The server ended this session for us, for example after disabling our own account. */
  sessionEnded: () => void
  retryCheck: () => void
}

const AuthContext = createContext<AuthValue | null>(null)
const ACCESS_CHECK_FAILED = 'Your access could not be checked. Check your connection and use Check my access in the account menu. A denied operation has not been retried.'

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>.')
  return value
}

/** Like useAuth, but returns null when there is no provider (design-review builds run without a backend). */
export function useOptionalAuth(): AuthValue | null {
  return useContext(AuthContext)
}

/** Display name of the signed-in user, tolerant of design-review mode where no provider exists. */
export function useMe(fallback = 'Jamie Davis'): string {
  return useContext(AuthContext)?.identity?.user.display_name ?? fallback
}

function failureOf(error: unknown): SignInFailure {
  if (error instanceof NetworkError) return 'unavailable'
  if (error instanceof ApiError) {
    if (error.status === 401) return 'invalid'
    if (error.status === 503 || error.code === 'SERVICE_UNAVAILABLE' || error.code === 'NOT_READY') return 'unavailable'
    if (error.code === 'ORIGIN_DENIED') return 'blocked'
  }
  return 'other'
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('checking')
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [notice, setNotice] = useState<SignInNotice>(null)
  const [serviceDown, setServiceDown] = useState(false)
  const statusRef = useRef<AuthStatus>('checking')
  statusRef.current = status
  const identityRef = useRef<Identity | null>(null)
  const epoch = useRef(0)
  const refreshing = useRef<number | null>(null)
  const [accessNotice, setAccessNotice] = useState('')

  const resetLocation = () => {
    window.history.replaceState(null, '', '/')
    window.dispatchEvent(new Event('popstate'))
  }

  const acceptIdentity = useCallback((next: Identity) => {
    const previous = identityRef.current
    if (previous && previous.user.id !== next.user.id) { resetLocation(); setAccessNotice('') }
    if (previous?.user.id === next.user.id && capabilityKey(previous) !== capabilityKey(next)) {
      setAccessNotice('Your account access has changed. Available areas have been updated.')
    }
    if (!loadDraft(next.user.id)) clearDraft()
    if (!loadResume(next.user.id)) clearResume()
    retainWorkspaceViewForUser(next.user.id)
    retainDetailDraftsForUser(next.user.id)
    retainWorkflowDraftsForUser(next.user.id)
    retainCommentDraftsForUser(next.user.id)
    retainPaymentSelectionsForOwner({ userId: next.user.id, teamId: next.operations_team_id })
    identityRef.current = next
    setIdentity(next)
    setStatus('authenticated')
  }, [])

  const refreshAccess = useCallback(async (userInitiated = false, confirm = true) => {
    const generation = epoch.current
    if (statusRef.current !== 'authenticated' || refreshing.current === generation) return
    refreshing.current = generation
    try {
      const next = await fetchIdentity(userInitiated)
      if (epoch.current === generation && statusRef.current === 'authenticated') {
        const unchanged = identityRef.current?.user.id === next.user.id && capabilityKey(identityRef.current) === capabilityKey(next)
        acceptIdentity(next)
        if (unchanged) setAccessNotice(current => confirm ? 'Your account access is up to date.' : current === ACCESS_CHECK_FAILED ? '' : current)
      }
    } catch (error) {
      if (epoch.current === generation && !(error instanceof ApiError && error.status === 401)) {
        setAccessNotice(ACCESS_CHECK_FAILED)
      }
    } finally { if (refreshing.current === generation) refreshing.current = null }
  }, [acceptIdentity])

  const check = useCallback(async () => {
    const generation = ++epoch.current
    setStatus('checking')
    setServiceDown(false)
    try {
      const identity = await fetchIdentity()
      if (generation === epoch.current) acceptIdentity(identity)
    } catch (error) {
      if (generation !== epoch.current) return
      setIdentity(null)
      setStatus('unauthenticated')
      if (!(error instanceof ApiError && error.status === 401)) setServiceDown(true)
    }
  }, [acceptIdentity])

  useEffect(() => { void check() }, [check])

  // Any protected call that comes back 401 UNAUTHENTICATED means the session is over (S01 AC3).
  // A 401 during the very first check is simply "not signed in", not an expiry.
  useEffect(() => {
    const generation = epoch.current
    setUnauthenticatedHandler(() => {
      if (statusRef.current !== 'authenticated' || generation !== epoch.current) return
      ++epoch.current
      setIdentity(null)
      setNotice('expired')
      setStatus('unauthenticated')
    })
    setForbiddenHandler(() => {
      if (statusRef.current !== 'authenticated' || generation !== epoch.current) return
      setAccessNotice('This action is not permitted for your account. Checking your current access; the action will not be retried automatically.')
      void refreshAccess(false, false)
    })
    return () => { setUnauthenticatedHandler(undefined); setForbiddenHandler(undefined) }
  }, [status, identity, refreshAccess])

  // Deliberate activity (a click or key press) extends the idle expiry, at most every few minutes.
  // A 401 from this call is handled like any other: the session is over and sign-in is shown.
  useEffect(() => {
    if (status !== 'authenticated') return
    let lastPing = Date.now()
    const onActivity = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('dialog')?.querySelector('[data-session-warning]')) return
      const now = Date.now()
      if (!shouldPing(lastPing, now)) return
      lastPing = now
      void refreshAccess(true, false)
    }
    const events = ['pointerdown', 'keydown'] as const
    for (const name of events) window.addEventListener(name, onActivity, { passive: true })
    return () => { for (const name of events) window.removeEventListener(name, onActivity) }
  }, [status, refreshAccess])

  const signIn = useCallback(async (username: string, password: string) => {
    const generation = ++epoch.current
    try {
      const identity = await login(username, password)
      if (generation !== epoch.current) return 'other'
      acceptIdentity(identity)
      setAccessNotice('')
      setNotice(null)
      setServiceDown(false)
      return null
    } catch (error) {
      return failureOf(error)
    }
  }, [acceptIdentity])

  const signOut = useCallback(async () => {
    try {
      await logout()
    } catch (error) {
      // Already revoked on the server counts as signed out; anything else leaves the session alone.
      if (!(error instanceof ApiError && error.status === 401)) return false
    }
    clearDraft() // a deliberate sign-out must not leave unsaved case text behind
    clearDetailDrafts()
    clearWorkflowDrafts()
    clearCommentDrafts()
    clearPaymentSelections()
    clearResume()
    clearWorkspaceViews()
    ++epoch.current
    setAccessNotice('')
    resetLocation()
    setIdentity(null)
    setNotice('signed-out')
    setStatus('unauthenticated')
    return true
  }, [])

  const sessionEnded = useCallback(() => {
    ++epoch.current
    setIdentity(null)
    setNotice('expired')
    setStatus('unauthenticated')
  }, [])

  const value = useMemo<AuthValue>(
    () => ({ status, identity, notice, serviceDown, accessNotice, refreshAccess, signIn, signOut, sessionEnded, retryCheck: () => { void check() } }),
    [status, identity, notice, serviceDown, accessNotice, refreshAccess, signIn, signOut, sessionEnded, check],
  )
  return <AuthContext.Provider value={value}>{children}
    {status === 'authenticated' && identity?.session_timing && <SessionExpiryWarning
      key={identity.user.id} identity={identity} timing={identity.session_timing}
      extend={async () => {
        const generation = epoch.current
        const updated = await fetchIdentity(true)
        if (generation === epoch.current && statusRef.current === 'authenticated') acceptIdentity(updated)
      }}
      renew={async password => {
        const generation = epoch.current
        try {
          const updated = await login(identity.user.username, password)
          if (generation === epoch.current && statusRef.current === 'authenticated') acceptIdentity(updated)
          return null
        } catch (error) { return failureOf(error) }
      }}
    />}
  </AuthContext.Provider>
}
