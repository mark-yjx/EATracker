import { useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/http.ts'
import type { OperationResult, WorkflowServices } from './workflow.ts'

/** Persist recovery identity, never financial drafts/balances, under account/team/resource scope. */
export function useFinancialOperation(scope: string | null, services: Pick<WorkflowServices, 'operation'>, onSettled: () => void, onSucceeded?: (kind: string, result: OperationResult) => void) {
  const key = scope === null ? null : `donut.operation.v1:${scope}`
  const read = () => {
    if (!key) return ''
    try { return localStorage.getItem(key) ?? '' } catch { return 'storage-unavailable' }
  }
  const [stored, setStored] = useState(() => ({ key, id: read() }))
  const pending = stored.key === key ? stored.id : read()
  const update = (id: string) => {
    if (!key) return
    if (id) localStorage.setItem(key, id); else localStorage.removeItem(key)
    setStored({ key, id })
    // Keep all views of this payment in the same window in sync as well as tabs.
    window.dispatchEvent(new CustomEvent('donut-financial-operation', { detail: key }))
  }
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [retryable, setRetryable] = useState('')
  const original = useRef<{ id: string; kind: string; action: (id: string) => Promise<OperationResult> } | null>(null)
  const flight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    const refresh = () => setStored({ key, id: read() })
    refresh()
    window.addEventListener('storage', refresh)
    window.addEventListener('donut-financial-operation', refresh)
    return () => { window.removeEventListener('storage', refresh); window.removeEventListener('donut-financial-operation', refresh) }
  }, [key])
  const apply = (result: OperationResult, id: string) => {
    if (result.id !== id) throw new Error('The recovery response belongs to another operation.')
    if (!['pending', 'unknown', 'succeeded', 'failed'].includes(result.state)) throw new Error('The operation outcome is not recognised.')
    setMessage(result.message)
    if (result.state === 'pending' || result.state === 'unknown') return
    const kind = original.current?.id === id ? original.current.kind : storedKind()
    update(''); if (key) localStorage.removeItem(`${key}:action`); original.current = null; setRetryable('')
    if (result.state === 'succeeded' && kind) onSucceeded?.(kind, result)
    onSettled()
  }
  const canRetry = !!pending && retryable === `${key}:${pending}`
  const storedKind = () => { try { return key ? localStorage.getItem(`${key}:action`) : null } catch { return null } }
  const actionBlocked = (kind: string) => !!pending && (!canRetry || storedKind() !== kind)
  async function run(action: (id: string) => Promise<OperationResult>, kind: string) {
    const retained = read()
    if (!key || flight.current || retained && (!canRetry || retained !== pending || storedKind() !== kind)) return
    flight.current = true; setBusy(true); setError(''); setMessage('')
    let id = ''
    try {
      id = retained || crypto.randomUUID()
      localStorage.setItem(`${key}:action`, kind)
      update(id)
      original.current = { id, kind, action }
      setRetryable('')
      const result = await action(id)
      if (mounted.current) apply(result, id)
    } catch (cause) {
      if (!mounted.current) return
      if (!retained && cause instanceof ApiError && [400, 401, 403, 404, 409, 422].includes(cause.status)) {
        update(''); localStorage.removeItem(`${key}:action`); original.current = null; onSettled()
      }
      setError(cause instanceof Error ? cause.message : 'The operation result is unknown.')
    } finally { flight.current = false; if (mounted.current) setBusy(false) }
  }
  async function recover() {
    if (flight.current || !pending || pending === 'storage-unavailable') return
    flight.current = true; setBusy(true); setError('')
    try { const result = await services.operation(pending); if (mounted.current) apply(result, pending) }
    catch (cause) {
      if (mounted.current) {
        if (cause instanceof ApiError && cause.status === 404 && storedKind()) {
          setRetryable(`${key}:${pending}`)
          setMessage('No result is recorded yet. Retry the original action using its retained operation ID. If you reopened this page, repeat that same action; changed input is checked by the service and cannot replace an existing result.')
        }
        setError(cause instanceof Error ? cause.message : 'Could not recover the original operation.')
      }
    }
    finally { flight.current = false; if (mounted.current) setBusy(false) }
  }
  const retry = canRetry && original.current?.id === pending ? () => run(original.current!.action, original.current!.kind) : undefined
  return { run, recover, retry, pending, busy, error, message, actionBlocked, blocked: !key || busy || !!pending && !canRetry }
}
