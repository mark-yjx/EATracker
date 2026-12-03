import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { completeCaseAction, editCaseAction, getCase, getCaseActions, getCaseHistory, getTransferRecipients, recordCaseAction, transferCase } from '../api/caseDetails.ts'
import type { CaseAction, CaseRecord, HistoryEvent, TransferRecipient } from '../api/caseDetails.ts'
import { ownerLabel } from '../api/cases.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { formatDeadline, formatDateTimeSeconds } from '../ui/display.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { actionDeadlineState, businessTodayLabel, deadlineInput, deadlineInstant, viewerTimeZone } from '../dateTime.ts'
import { DraftReview, FieldError, fieldErrorProps, responseFields, valuesMatch, writeFailure, type WriteFailure } from '../ui/formRecovery.tsx'
import TimeInputZoneHint from '../ui/TimeInputZoneHint.tsx'
import './coordination.css'

type Props = { record: CaseRecord; locked: boolean; onRecord: (record: CaseRecord) => void }
type ActionAttempt = { mode: 'action' | 'complete' | 'transfer'; actionId: number | null; version: number; description: string; deadline: string | null; deadline_source: string | null; recipient: string; reason: string; baseline: CaseAction | null }
export default function CaseCoordination({ record, locked, onRecord }: Props) {
  const auth = useOptionalAuth()
  const identity = auth?.identity
  const canOperate = auth === null || !!identity?.capabilities.includes('operations')
  const canTransfer = !!identity?.capabilities.includes('case_supervisor') && identity.capabilities.includes('operations')
  const [recipients, setRecipients] = useState<TransferRecipient[]>([])
  const [actions, setActions] = useState<CaseAction[]>([])
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [editZone, setEditZone] = useState(viewerTimeZone)
  const [notice, setNotice] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [mode, setMode] = useState<'action' | 'complete' | 'transfer' | null>(null)
  const [description, setDescription] = useState('')
  const [deadline, setDeadline] = useState('')
  const [source, setSource] = useState('')
  const [recipient, setRecipient] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [needsReview, setNeedsReview] = useState<WriteFailure | null>(null)
  const [reviewData, setReviewData] = useState<{ record: CaseRecord; actions: CaseAction[]; history: HistoryEvent[] } | null>(null)
  const pending = useRef<ActionAttempt | null>(null)
  const [formActionId, setFormActionId] = useState<number | null>(null)
  const [formVersion, setFormVersion] = useState(record.version)
  const [clockTick, setClockTick] = useState(() => performance.now())
  useEffect(() => { const timer = setInterval(() => setClockTick(performance.now()), 15_000); return () => clearInterval(timer) }, [])
  const savedAction = record.current_action
  // Advance from the server's evaluation, not the laptop's wall clock. The
  // monotonic timer also avoids jumps if the user adjusts the device clock.
  const clockAnchor = useMemo(() => {
    const serverTime = Date.parse(savedAction?.due_evaluation?.evaluated_at ?? '')
    return { time: Number.isFinite(serverTime) ? serverTime : Date.now(), received: performance.now() }
  }, [savedAction?.due_evaluation?.evaluated_at, savedAction?.id])
  const now = clockAnchor.time + Math.max(0, clockTick - clockAnchor.received)
  const dueState = savedAction?.deadline?.includes('T') ? actionDeadlineState(savedAction.deadline, new Date(now)) ?? savedAction.due_state : savedAction?.due_state
  const active = savedAction ? { ...savedAction, due_state: dueState ?? null } : null
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => { if (mode) formRef.current?.querySelector<HTMLElement>('.note-field-trigger,input,select')?.focus() }, [mode])
  const epoch = useRef(0)
  useEffect(() => () => { ++epoch.current }, [])
  useUnsavedChanges(mode !== null)
  useEffect(() => {
    const controller = new AbortController()
    setLoadError('')
    Promise.all([getCaseActions(record.id, controller.signal), canTransfer ? getTransferRecipients(controller.signal) : Promise.resolve([])])
      .then(([history, users]) => { if (!controller.signal.aborted) { setActions(history); setRecipients(users) } })
      .catch(cause => { if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : 'Could not load handover information.') })
    return () => controller.abort()
  }, [record.id, record.version, canTransfer, attempt])
  const open = (next: typeof mode) => {
    if (pending.current && needsReview) { setMode(pending.current.mode); setError('Review the previous save outcome before starting another change. Your draft is kept.'); return }
    const zone = viewerTimeZone()
    setMode(next); setError(''); setFields({}); setNotice(''); setNeedsReview(null); setReviewData(null); pending.current = null; setFormVersion(record.version); setFormActionId(active?.id ?? null); setEditZone(zone)
    setDescription(active?.description ?? ''); setDeadline(deadlineInput(active?.deadline ?? '', zone)); setSource(active?.deadline_source ?? '')
    setRecipient(''); setReason('')
  }
  const refresh = async () => {
    if (busy || locked) return
    setBusy(true); setReviewData(null)
    const generation = epoch.current
    try {
      const [latest, actionRows, historyRows] = await Promise.all([getCase(record.id), getCaseActions(record.id), getCaseHistory(record.id)])
      if (generation !== epoch.current) return
      if (actionRows.some(item => item.case_version > latest.version) || historyRows.some(item => item.case_version > latest.version)) throw new Error('The Case changed while loading. Review the latest Case again; your draft is kept.')
      onRecord(latest); setActions(actionRows); setReviewData({ record: latest, actions: actionRows, history: historyRows }); setNeedsReview(previous => previous ?? 'conflict'); setError('')
    } catch (cause) { if (generation === epoch.current) setError(cause instanceof Error ? cause.message : 'Could not refresh the Case.') }
    finally { if (generation === epoch.current) setBusy(false) }
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!mode || !canOperate || busy || locked || needsReview || formVersion !== record.version || mode === 'transfer' && !canTransfer) return
    const invalid: Record<string, string> = {}
    if (mode === 'action') {
      if (!description.trim()) invalid.description = 'Enter the next action.'
      if (deadline && !source.trim()) invalid.deadline_source = 'Say where this deadline comes from.'
      if (!deadline && source.trim()) invalid.deadline = 'Enter the deadline this source refers to.'
    }
    if (mode === 'transfer') {
      if (!recipient) invalid.new_owner_user_id = 'Choose an active Operations colleague.'
      if (!reason.trim()) invalid.reason = 'Explain the handover.'
    }
    let deadlineValue: string | null = null
    try { if (mode === 'action') deadlineValue = deadline ? deadlineInstant(deadline, editZone) : null } catch (cause) { invalid.deadline = (cause as Error).message }
    if (Object.keys(invalid).length) { setFields(invalid); setError('Check the highlighted fields. Your draft has been kept.'); return }
    setBusy(true); setError(''); setFields({})
    const generation = epoch.current
    let writeConfirmed = false
    pending.current = { mode, actionId: formActionId, version: formVersion, description: description.trim(), deadline: deadlineValue, deadline_source: source.trim() || null, recipient, reason: reason.trim(), baseline: active }
    try {
      if (mode === 'transfer') await transferCase(record.id, { expected_version: formVersion, new_owner_user_id: recipient, reason: reason.trim() })
      else if (mode === 'complete' && formActionId !== null) await completeCaseAction(record.id, formActionId, { expected_version: formVersion, note: reason.trim() || null })
      else if (mode === 'action') {
        const body = { expected_version: formVersion, description: description.trim(), deadline: deadlineValue, deadline_source: source.trim() || null }
        if (formActionId !== null) await editCaseAction(record.id, formActionId, body)
        else await recordCaseAction(record.id, body)
      }
      writeConfirmed = true
      const latest = await getCase(record.id)
      if (generation !== epoch.current) return
      onRecord(latest); setMode(null); setNotice('Change recorded. The Case stage and payment difference are unchanged.'); setAttempt(n => n + 1)
    } catch (cause) {
      if (generation !== epoch.current) return
      setError(cause instanceof Error ? cause.message : 'Could not confirm the change.')
      const kind = writeConfirmed ? 'uncertain' : writeFailure(cause)
      setFields(writeConfirmed ? {} : responseFields(cause)); setNeedsReview(kind === 'rejected' ? null : kind); setReviewData(null)
      if (kind === 'rejected') pending.current = null
    } finally { if (generation === epoch.current) setBusy(false) }
  }
  const clearField = (name: string) => setFields(previous => { const next = { ...previous }; delete next[name]; return next })
  const intent = pending.current
  const intentValues = intent ? { description: intent.description, deadline: intent.deadline, deadline_source: intent.deadline_source } : null
  const matched = !!(intent && reviewData && (
    intent.mode === 'transfer' ? reviewData.record.owner_user_id === intent.recipient || reviewData.history.some(entry => entry.event_type === 'case.owner_transferred' && entry.case_version === intent.version + 1 && entry.actor_user_id === identity?.user.id && entry.changes.owner_user_id?.new === intent.recipient && entry.reason === intent.reason)
      : intent.mode === 'complete' ? reviewData.actions.some(item => item.id === intent.actionId && item.status === 'completed' && (item.completion_note ?? '') === intent.reason)
        : (intent.actionId === null ? !!reviewData.record.current_action && valuesMatch({ ...reviewData.record.current_action }, intentValues!) : reviewData.actions.some(item => item.id === intent.actionId && valuesMatch({ ...item }, intentValues!))) || reviewData.history.some(entry => {
          if (entry.case_version !== intent.version + 1 || entry.actor_user_id !== identity?.user.id || entry.event_type !== (intent.actionId === null ? 'case.action_recorded' : 'case.action_updated') || intent.actionId !== null && entry.details.action_id !== intent.actionId) return false
          const after = { description: intent.baseline?.description ?? null, deadline: intent.baseline?.deadline ?? null, deadline_source: intent.baseline?.deadline_source ?? null } as Record<string, unknown>
          for (const key of ['description', 'deadline', 'deadline_source']) if (entry.changes[`action_${key}`]) after[key] = entry.changes[`action_${key}`].new
          return valuesMatch(after, intentValues!)
        })
  ))
  const canResume = canOperate && !!reviewData && reviewData.record.version === record.version && needsReview !== 'authorization' && (mode !== 'transfer' || canTransfer) && (mode !== 'complete' || reviewData.record.current_action?.id === formActionId)
  const resumeDraft = () => {
    if (!reviewData || !canResume || matched) return
    setFormVersion(reviewData.record.version); setFormActionId(reviewData.record.current_action?.id ?? null)
    setNeedsReview(null); setReviewData(null); setError(''); setFields({}); pending.current = null
  }
  const frozen = !canOperate || locked || busy || !!needsReview || record.version !== formVersion || mode === 'transfer' && !canTransfer
  return <section id="case-coordination" className={`surface padded case-section coordination current-task ${active?.due_state === 'overdue' ? 'is-overdue' : ''}`} tabIndex={-1} aria-label="Ownership and next action">
    <div className="current-task-heading"><h2>Next step</h2><span className={`task-deadline ${active?.due_state ?? ''}`}>{active?.deadline ? `${active.due_state === 'overdue' ? 'Overdue' : active.due_state === 'due_today' ? businessTodayLabel() : 'Due'} · ${formatDeadline(active.deadline)}` : 'No deadline set'}</span></div>
    <div key={active?.id ?? 'empty'} className="current-task-description"><NoteContent value={active?.description ?? 'Set the next action for this case'} format="markdown" caseId={record.id} /></div>
    <p className="task-owner">Responsible · <strong>{ownerLabel(record)}</strong></p>
    {active?.deadline_source && <details className="task-source"><summary>Deadline source</summary><p>{active.deadline_source}</p></details>}
    {locked && <p>Save or cancel the Case edits before changing its owner or next action.</p>}
    {notice && <p className="management-notice" role="status">{notice}</p>}
    {loadError && <p role="alert">{loadError} <button className="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>Retry action history</button></p>}
    {!mode ? <div className="coordination-buttons">
      <button className={`button ${active ? '' : 'primary'}`} disabled={locked || busy} onClick={() => open('action')}>{active ? 'Edit next action' : 'Record next action'}</button>
      {active && <button className="button primary" disabled={locked || busy} onClick={() => open('complete')}>Complete next action</button>}
      {canTransfer && <button className="button" disabled={locked || busy || !!loadError} onClick={() => open('transfer')}>Transfer case</button>}
    </div> : <form noValidate ref={formRef} onSubmit={submit} aria-label={mode === 'action' ? 'Next action' : mode === 'transfer' ? 'Case handover' : 'Complete action'}>
      {error && <p role="alert">{error}</p>}
      {(needsReview || record.version !== formVersion) && <p role="alert">{needsReview === 'authorization' ? 'Your access changed. Your draft is kept while you check access.' : 'Read the latest saved state before another change. Your draft is kept.'} <button type="button" className="button" disabled={busy || locked} onClick={refresh}>Review latest Case</button></p>}
      {reviewData && <DraftReview rows={mode === 'transfer' ? [{ label: 'Owner', saved: ownerLabel(reviewData.record), draft: recipients.find(item => item.user_id === recipient)?.display_name ?? recipient }, { label: 'Reason', saved: reviewData.history.find(item => item.event_type === 'case.owner_transferred')?.reason ?? '—', draft: reason }] : mode === 'complete' ? [{ label: 'Action', saved: reviewData.actions.find(item => item.id === formActionId)?.description ?? 'Not found', draft: description }, { label: 'Status', saved: reviewData.actions.find(item => item.id === formActionId)?.status ?? 'Not found', draft: 'completed' }, { label: 'Completion note', saved: reviewData.actions.find(item => item.id === formActionId)?.completion_note ?? '—', draft: reason }] : [{ label: 'Next action', saved: reviewData.record.current_action?.description ?? 'No current action', draft: description }, { label: 'Deadline', saved: reviewData.record.current_action?.deadline ? formatDeadline(reviewData.record.current_action.deadline, editZone) : 'None', draft: deadline.replace('T', ' ') || 'None' }, { label: 'Deadline source', saved: reviewData.record.current_action?.deadline_source ?? 'None', draft: source || 'None' }]} matched={matched} canResume={canResume && !locked} onResume={resumeDraft} onClose={() => { setMode(null); setNeedsReview(null); setReviewData(null); pending.current = null }} busy={busy} historyCount={reviewData.history.length} />}
      <fieldset disabled={frozen}><legend>{mode === 'action' ? 'Next action' : mode === 'transfer' ? 'Transfer responsibility' : 'Complete current action'}</legend>
        {mode === 'action' && <>
          <p className="coordination-hint">Record who to contact and what needs to happen. The Case owner is responsible for this follow-up.</p>
          <NoteField label="Action description" placeholder="For example: Ask the Payroll team to confirm the missing payment reference." caseId={record.id} value={description} onChange={value => { setDescription(value); clearField('description') }} required disabled={frozen} maxLength={500} error={fields.description} />
          <div className="coordination-grid"><div><label>Action deadline<input type="datetime-local" lang="en-GB" step={60} value={deadline} onChange={e => { setDeadline(e.target.value); clearField('deadline') }} {...fieldErrorProps('coordination', 'deadline', fields, 'action-input-zone')} /></label><FieldError prefix="coordination" name="deadline" errors={fields} /></div><div><label>Deadline source<input maxLength={500} value={source} onChange={e => { setSource(e.target.value); clearField('deadline_source') }} placeholder="e.g. agreed follow-up email" {...fieldErrorProps('coordination', 'deadline_source', fields)} /></label><FieldError prefix="coordination" name="deadline_source" errors={fields} /></div></div>
          <TimeInputZoneHint id="action-input-zone" value={deadline} zone={editZone} />
        </>}
        {mode === 'transfer' && <><label>New owner<select required value={recipient} onChange={e => { setRecipient(e.target.value); clearField('new_owner_user_id') }} {...fieldErrorProps('coordination', 'new_owner_user_id', fields)}><option value="">Choose an active Operations colleague</option>{recipients.filter(u => u.active && u.user_id !== record.owner_user_id).map(u => <option key={u.user_id} value={u.user_id}>{u.display_name ?? 'Operations colleague'}</option>)}</select></label><FieldError prefix="coordination" name="new_owner_user_id" errors={fields} /></>}
        {mode !== 'action' && <NoteField label={mode === 'transfer' ? 'Handover reason' : 'Completion note'} caseId={record.id} value={reason} onChange={value => { setReason(value); clearField(mode === 'complete' ? 'note' : 'reason') }} required={mode === 'transfer'} disabled={frozen} error={fields[mode === 'complete' ? 'note' : 'reason']} />}
        {mode === 'complete' && <p>Completing this action keeps its history. It does not resolve a payment discrepancy or change the Case stage.</p>}
        <button className="button primary" type="submit">{busy ? 'Saving…' : mode === 'action' ? 'Save next action' : mode === 'transfer' ? 'Confirm handover' : 'Confirm action completed'}</button>
      </fieldset>
      <button className="button" type="button" disabled={busy} onClick={() => setMode(null)}>Cancel</button>
    </form>}
    <details><summary>Completed action history ({actions.filter(a => a.status === 'completed').length})</summary>
      <ol>{actions.filter(a => a.status === 'completed').map(a => <li key={a.id}><NoteContent value={a.description} format="markdown" caseId={record.id} /><p>Responsible at completion: {a.responsible_display_name ?? 'Former colleague'}{a.completed_at && <> · {formatDateTimeSeconds(a.completed_at)}</>}</p>{a.completion_note && <NoteContent value={a.completion_note} format="markdown" caseId={record.id} />}</li>)}</ol>
    </details>
  </section>
}
