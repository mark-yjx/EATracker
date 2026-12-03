import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useRef, useState } from 'react'
import type { CaseAvailability, Phase2Services } from './contracts.ts'
import { formatTimestamp } from '../dateTime.ts'
import './phase2.css'

export default function CaseAvailabilityPanel({ value, services, onChange, onAcknowledged, locked = false }: {
  value: CaseAvailability; services: Phase2Services; onChange: (value: CaseAvailability) => void; locked?: boolean; onAcknowledged?: () => void
}) {
  const [acknowledged, setAcknowledged] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [restoring, setRestoring] = useState(false)
  async function restore(event: React.FormEvent) {
    event.preventDefault()
    if (inFlight.current || locked || uncertain || !services.restore || !value.permissions.canRestore || value.state !== 'deprecated') return
    if (!reason.trim()) { setError('Provide a reason for Restore.'); return }
    inFlight.current = true; setBusy(true); setError('')
    try {
      const saved = await services.restore(value.caseId, { expectedVersion: value.version, submissionId: crypto.randomUUID(), reason: reason.trim() })
      if (saved.caseId !== value.caseId || saved.state !== 'active' || saved.version <= value.version) throw new Error('The restored Case could not be confirmed.')
      onChange(saved); setRestoring(false); setNotice('Case restored. Reload to revalidate current deadlines, ownership and financial checks. No allocations or approvals were changed.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Restore could not be confirmed.'); setUncertain(true) }
    finally { inFlight.current = false; setBusy(false) }
  }
  const inFlight = useRef(false)
  const submission = useRef('')
  async function refresh() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      const latest = await services.getAvailability(value.caseId, new AbortController().signal)
      if (latest.caseId !== value.caseId) throw new Error('The response belongs to another Case.')
      onChange(latest)
      setNotice(latest.state === 'deprecated' ? 'The Case is Archived. Its original stage, evidence and Update history are retained.' : 'Latest status loaded. Review it before submitting again.')
      setUncertain(false); submission.current = ''
      if (latest.state === 'deprecated') setConfirming(false)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The latest status could not be loaded.') }
    finally { inFlight.current = false; setBusy(false) }
  }
  async function submit(event: React.FormEvent, retry = false) {
    event.preventDefault()
    if (inFlight.current || (uncertain && !retry) || locked || !value.permissions.canDeprecate || value.state !== 'active') return
    if (!reason.trim() || reason.trim().length > 1000) { setError('Provide a reason within 1,000 characters.'); return }
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    submission.current ||= crypto.randomUUID()
    try {
      const saved = await services.deprecate(value.caseId, { expectedVersion: value.version, submissionId: submission.current, reason: reason.trim() })
      if ('deprecated' in saved) {
        if (saved.id !== value.caseId || saved.deprecated !== true) throw new Error('The archiving receipt could not be confirmed.')
        setAcknowledged(true); setConfirming(false); onAcknowledged?.(); return
      }
      if (saved.caseId !== value.caseId || saved.state !== 'deprecated' || saved.version <= value.version) throw new Error('The updated Case status could not be confirmed.')
      onChange(saved); setConfirming(false)
      setNotice('Case marked Archived. Its original stage, evidence and Update history are retained.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The change could not be confirmed.')
      // A lost reply, access denial or version conflict always requires a new authoritative read.
      setUncertain(true)
    } finally { inFlight.current = false; setBusy(false) }
  }
  if (acknowledged) return <section className="surface phase2-panel" role="status"><h2>Case marked Archived</h2><p>The original stage, evidence and Update history are permanently retained.</p><a className="button" href="/?view=workspace">Back to workspace</a></section>
  return <section className="surface phase2-panel" aria-label="Case availability">
    <div className="phase2-panel-heading"><h2>Case availability</h2><span className="phase2-state">{value.state === 'deprecated' ? 'Archived' : 'Active'}</span></div>
    <p>Original business stage: <strong>{value.originalStage}</strong></p>
    {value.state === 'deprecated' ? <>
      <p>This Case is retained for reference and excluded from ordinary work queues. Evidence and Update history remain available.</p>
      <dl className="phase2-facts"><div><dt>Archived by</dt><dd>{value.deprecatedBy ?? 'Not supplied'}</dd></div><div><dt>Archived at</dt><dd>{value.deprecatedAt ? formatTimestamp(value.deprecatedAt) : 'Not supplied'}</dd></div><div><dt>Reason</dt><dd><NoteContent value={value.reason ?? 'Not supplied'} format="markdown" /></dd></div></dl>
      <p>Archive preserves allocated money, original deadlines, pending corrections and history. It does not approve a correction or complete payment.</p>
      {value.permissions.canRestore && services.restore && !restoring && <button className="button" disabled={locked || busy || uncertain} onClick={() => { setRestoring(true); setReason('') }}>Restore Case</button>}
      {restoring && <form onSubmit={restore} aria-label="Confirm Case Restore"><p>Restore does not reset deadlines, assign you as owner or approve financial changes. Current eligibility will be checked again.</p><NoteField label="Reason for Restore" value={reason} onChange={setReason} required disabled={busy || uncertain || locked} /><button className="button primary" disabled={busy || uncertain || locked}>Confirm Restore</button><button className="button" type="button" disabled={busy || uncertain} onClick={() => setRestoring(false)}>Cancel</button></form>}
    </> : <>
      {!value.permissions.canDeprecate && <p>Your current permissions do not allow marking this Case Archived.</p>}
      {value.permissions.canDeprecate && !confirming && <button className="button" disabled={locked || busy} onClick={() => { setConfirming(true); setNotice('') }}>Mark as archived</button>}
      {confirming && <form onSubmit={submit} aria-label="Confirm Case archiving">
        <p>Marking this Case Archived removes it from ordinary work queues. The Case, original stage, evidence and Update history are permanently retained.</p>
        {!value.permissions.canRestore && <p role="alert">After archiving you can no longer open this Case. Only a Supervisor can view or restore it.</p>}
        <NoteField label="Reason for archiving" value={reason} onChange={setReason} required disabled={busy || uncertain || locked} />
        <div className="phase2-actions"><button className="button primary" disabled={busy || uncertain || locked || !value.permissions.canDeprecate}>{busy ? 'Saving…' : 'Confirm Archived'}</button><button type="button" className="button" disabled={busy || uncertain} onClick={() => { setConfirming(false); setError('') }}>Cancel</button></div>
      </form>}
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {uncertain && <p>The result is unconfirmed. Your reason is kept. <button className="button" disabled={busy} onClick={() => void refresh()}>Check latest status</button> <button className="button" disabled={busy || locked} onClick={() => void submit({ preventDefault() {} } as React.FormEvent, true)}>Retry same archiving</button></p>}
  </section>
}
