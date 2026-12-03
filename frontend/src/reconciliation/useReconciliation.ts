import { useCallback, useEffect, useState } from 'react'
import { getReconciliation, type ReconciliationRead } from '../api/reconciliation.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import type { ReconciliationViewState } from './view.ts'

export function useReviewScope(): string {
  const identity = useOptionalAuth()?.identity
  return identity ? `${identity.user.id}:${identity.operations_team_id}:${[...identity.capabilities].sort().join(',')}` : 'anonymous'
}

/** No cross-Case cache. Cancellation and the scope key also reject late account/team replies. */
export function useReconciliation(caseId: number, revision: string | number) {
  const scope = useReviewScope()
  const key = `${scope}:${caseId}`
  const [attempt, setAttempt] = useState(0)
  const refresh = useCallback(() => setAttempt(n => n + 1), [])
  const [saved, setSaved] = useState<{ key: string; revision: string | number; data: ReconciliationRead } | null>(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setPending(true); setError('')
    getReconciliation(caseId, controller.signal).then(data => {
      if (!controller.signal.aborted) { setSaved({ key, revision, data }); setPending(false) }
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setSaved(null); setPending(false)
        setError(cause instanceof Error ? cause.message : 'Payment comparison is unavailable.')
      }
    })
    return () => controller.abort()
  }, [key, caseId, revision, attempt])
  const data = saved?.key === key ? saved.data : null
  const snapshot = data?.snapshot
  const state: ReconciliationViewState = pending || saved && (saved.key !== key || saved.revision !== revision)
    ? { kind: 'loading' }
    : error ? { kind: 'error', explanation: error }
    : !snapshot ? { kind: 'unavailable', explanation: 'No saved comparison is available. Actual payment and variance are unknown until source evidence has been compared.' }
    : snapshot.stale ? { kind: 'stale', snapshot, explanation: 'The Case, calculation, payroll rules or payment evidence changed after this saved comparison. Review a new comparison before recording follow-up.' }
    : { kind: 'ready', snapshot }
  return { data, state, pending, scope, refresh }
}
