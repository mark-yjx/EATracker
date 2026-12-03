import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ApiError, NetworkError } from '../api/http.ts'
import { formatTimestamp as formatDateTimeSeconds } from '../dateTime.ts'
import Icon from '../ui/Icon.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import RichNote, { NoteContent, safeNoteLink } from '../ui/RichNote.tsx'
import type { ResolutionReview } from '../api/caseDetails.ts'
import EvidencePicker, { EvidenceList } from '../ui/EvidencePicker.tsx'
import ReviewTimeline from '../ui/ReviewTimeline.tsx'
import {
  emptyInvestigationDraft, investigationErrors, investigationStatuses, investigationLabel,
  type InvestigationDraft, type InvestigationRecord, type InvestigationSubmission,
} from './investigation.ts'

// The host binds these callbacks to the agreed service and keys this component
// by account + case. Run changes require another review and retain the draft.
// Preview callbacks never enter the live application.
export default function InvestigationPanel({ caseId, initial, run, canRecord, canAcceptDifference = false, acceptanceCurrent = false, canReviewDifference = false, currentUserId, onSave, onReview, onReload, historyOnly = false, compact = false }: {
  caseId?: number
  initial: InvestigationRecord
  run: { id: string; version: number }
  canRecord: boolean
  historyOnly?: boolean
  compact?: boolean
  canAcceptDifference?: boolean
  acceptanceCurrent?: boolean
  canReviewDifference?: boolean
  currentUserId?: string
  onReview?: (entryId: string, submission: ResolutionReview) => Promise<InvestigationRecord>
  onSave: (submission: InvestigationSubmission) => Promise<InvestigationRecord>
  onReload: () => Promise<InvestigationRecord>
}) {
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [record, setRecord] = useState(initial)
  const [draft, setDraft] = useState(emptyInvestigationDraft)
  const [errors, setErrors] = useState<ReturnType<typeof investigationErrors>>({})
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [recovery, setRecovery] = useState<'none' | 'reload' | 'review'>('none')
  const [denied, setDenied] = useState(false)
  const [reviewNote, setReviewNote] = useState('')
  const [reviewDecision, setReviewDecision] = useState<'approve' | 'request_changes'>('approve')
  const [reviewError, setReviewError] = useState('')
  const [uploading, setUploading] = useState(false)
  const pendingReview = useRef<{ entryId: string; submission: ResolutionReview } | null>(null)
  const pending = useRef<InvestigationSubmission | null>(null)
  const reviewedRun = useRef(run)
  const handledRunChange = useRef(run)
  const latestRun = useRef(run)
  latestRun.current = run
  const runChanged = reviewedRun.current.id !== run.id || reviewedRun.current.version !== run.version
  const frozen = !canRecord || denied || busy || recovery === 'reload' || runChanged
  useUnsavedChanges(Boolean(draft.note || draft.finance_contact || draft.evidence_reference || draft.evidence_ids?.length || reviewNote || uploading))
  useEffect(() => {
    if (reviewedRun.current.id === run.id && reviewedRun.current.version === run.version) return
    // Changing busy state while reloading must not replace the explicit review
    // step with another reload prompt for the very same comparison.
    if (handledRunChange.current.id === run.id && handledRunChange.current.version === run.version) return
    handledRunChange.current = run
    const hasEnteredWork = draft.status !== 'investigating' || draft.note || draft.finance_contact
      || draft.evidence_reference || draft.evidence_ids?.length || reviewNote || uploading
      || busy || pending.current || pendingReview.current
    if (!hasEnteredWork) {
      // An untouched form has no earlier user decision to protect. Adopt the
      // current read without claiming that anyone reviewed the new evidence.
      reviewedRun.current = run
      setRecord({ ...initial }); setRecovery('none'); setNotice('Current comparison loaded.')
      return
    }
    setRecovery('reload')
    setNotice('The comparison run changed. Your draft is kept. Load the latest investigation and review the new comparison before recording it.')
  }, [run.id, run.version, initial, draft, reviewNote, uploading, busy])

  useEffect(() => {
    if (initial.version <= record.version) return
    if (initial.entries.some(entry => entry.submission_id === pending.current?.submission_id || entry.submission_id === pendingReview.current?.submission.submission_id)) {
      saved(initial)
      return
    }
    setRecord(initial)
    if (draft.note || draft.finance_contact || draft.evidence_reference || draft.evidence_ids?.length || reviewNote) {
      setRecovery('review')
      setNotice('New investigation history is available. Review it alongside your draft before recording.')
    }
  }, [initial, record.version, draft.note, draft.finance_contact, draft.evidence_reference, draft.evidence_ids, reviewNote])

  const update = <K extends keyof InvestigationDraft>(key: K, value: InvestigationDraft[K]) => {
    setDraft(previous => ({ ...previous, [key]: value }))
    setErrors(previous => ({ ...previous, [key]: undefined }))
    pending.current = null
  }
  function saved(next: InvestigationRecord) {
    setRecord(next); setDraft(emptyInvestigationDraft()); setErrors({}); setReviewNote(''); setReviewError(''); pendingReview.current = null
    setRecovery('none'); pending.current = null
    reviewedRun.current = latestRun.current
    setNotice('Investigation recorded. The payment difference and case stage are unchanged.')
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (frozen || uploading || recovery !== 'none' || runChanged) return
    const validation = investigationErrors(draft)
    if (draft.status === 'pending_review' && !canAcceptDifference) validation.status = 'A resolution request needs a current complete comparison without unresolved evidence issues.'
    setErrors(validation)
    if (Object.keys(validation).length) {
      requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
      return
    }
    const submission = pending.current ?? {
      ...draft, note: draft.note.trim(), finance_contact: draft.finance_contact.trim(), evidence_reference: draft.evidence_reference.trim(),
      submission_id: crypto.randomUUID(), expected_version: record.version, run_id: run.id, run_version: run.version,
    }
    pending.current = submission
    setBusy(true); setNotice('')
    try {
      const next = await onSave(submission)
      if (latestRun.current.id !== submission.run_id || latestRun.current.version !== submission.run_version) {
        setRecovery('reload')
        setNotice('The comparison changed during recording. Check the latest history to confirm this entry before continuing; your draft is kept.')
        return
      }
      if (!next.entries.some(entry => entry.submission_id === submission.submission_id)) {
        throw new NetworkError('The returned history did not confirm this submission.')
      }
      saved(next)
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        setDenied(true)
        setNotice('Your access changed. This investigation was not recorded. Your draft remains visible for reference.')
      } else if (error instanceof ApiError && error.status === 409) {
        setRecovery('reload')
        setNotice('The investigation changed while you were editing. Load and review the latest history; your draft is kept.')
      } else if (error instanceof NetworkError || error instanceof ApiError && error.status >= 500) {
        setRecovery('reload')
        setNotice('The save outcome is not confirmed. Check the latest history before trying again; your draft is kept.')
      } else {
        setNotice(error instanceof Error ? error.message : 'The investigation could not be recorded.')
      }
    } finally { setBusy(false) }
  }
  const reload = async () => {
    const submissionToConfirm = pending.current?.submission_id ?? pendingReview.current?.submission.submission_id
    setBusy(true)
    try {
      const next = await onReload()
      if (submissionToConfirm && next.entries.some(entry => entry.submission_id === submissionToConfirm)) {
        saved(next)
      } else {
        setRecord(next); setRecovery('review')
        setNotice('Latest history loaded. Review it alongside your draft before recording a new entry.')
      }
    } catch {
      setNotice('The latest history could not be loaded. Your draft is kept; recording remains paused.')
    } finally { setBusy(false) }
  }
  const latestEntry = record.entries.at(-1)
  const latestDecision = [...record.entries].reverse().find(entry => ['pending_review', 'accepted_difference', 'changes_requested'].includes(entry.status))
  const pendingEntry = latestDecision?.status === 'pending_review' ? latestDecision : null
  const mayReview = !!pendingEntry && canReviewDifference && !!currentUserId && !!pendingEntry.actor_user_id && currentUserId !== pendingEntry.actor_user_id && !!onReview
  const saveReview = async (event: FormEvent) => {
    event.preventDefault()
    if (!pendingEntry || !mayReview || !onReview || busy || denied || recovery !== 'none' || runChanged) return
    if (!reviewNote.trim() || reviewNote.length > 2000) { setReviewError('Add a review note within 2,000 characters.'); return }
    const submission = pendingReview.current?.submission ?? { expected_version: record.version, submission_id: crypto.randomUUID(), decision: reviewDecision, note: reviewNote.trim(), note_format: 'markdown' as const }
    pendingReview.current = { entryId: pendingEntry.id, submission }
    setBusy(true); setNotice(''); setReviewError('')
    try {
      const result = await onReview(pendingEntry.id, submission)
      if (latestRun.current.id !== run.id || latestRun.current.version !== run.version || !result.entries.some(entry => entry.submission_id === submission.submission_id)) throw new NetworkError('Review outcome needs confirmation.')
      saved(result)
      setNotice(submission.decision === 'approve' ? 'Difference approved. The original amounts, difference and Case stage are retained.' : 'Changes requested. The difference still needs attention.')
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) { setDenied(true); setNotice('Your access changed. The review was not recorded. Your note is retained.') }
      else { setRecovery('reload'); setNotice('Check the latest comparison and investigation before continuing. Your review note is retained.'); }
    } finally { setBusy(false) }
  }
  const financeRequired = ['awaiting_finance', 'awaiting_payment'].includes(draft.status)
  const textField = (key: 'evidence_reference' | 'finance_contact', label: string, required: boolean, max: number) => <label className="field" key={key}>
    <span>{label}{required ? ' *' : ' (optional)'}</span>
    <input aria-label={label} aria-required={required} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? `${id}-${key}-error` : undefined}
      maxLength={max} value={draft[key]} onChange={event => update(key, event.target.value)} />
    {errors[key] && <small className="field-error" id={`${id}-${key}-error`}>{errors[key]}</small>}
  </label>
  return <section className={`reconciliation-panel reconciliation-investigation surface${compact ? ' investigation-form-focused' : ''}`} aria-labelledby={`${id}-heading`}>
    <header className="reconciliation-header"><div><h2 id={`${id}-heading`}>Investigation & finance follow-up</h2></div>
      <span className="reconciliation-tag is-pending">{latestEntry ? investigationLabel(latestEntry) : 'Not yet investigated'}</span></header>
    {!historyOnly && <p className="investigation-review-hint">This reviews a difference found after payment. The original Above EA request approval is recorded in the Approved stage.</p>}
    {notice && <p className="reconciliation-notice is-pending" role="status">{notice}</p>}
    {recovery === 'reload' && <button type="button" className="button" disabled={busy} onClick={() => void reload()}>Check latest investigation</button>}
    {recovery === 'review' && <div className="reconciliation-notice is-attention"><Icon name="history" /><div><p>Review the history below. Your draft will be recorded against investigation version {record.version}.</p>
      <button type="button" className="button" onClick={() => { setRecovery('none'); pending.current = null; pendingReview.current = null; reviewedRun.current = run; setNotice('Latest history and comparison reviewed. Check your draft, then record it when ready.') }}>I have reviewed the latest history</button></div></div>}
    {!canRecord && <p className="reconciliation-muted">You can read the investigation history. Recording requires current Operations permission, a current comparison and saved Case inputs.</p>}
    {!historyOnly && !mayReview && <form ref={form} onSubmit={save} noValidate aria-label="Record investigation">
      <fieldset disabled={frozen}><legend className="sr-only">Investigation details</legend>
        <div className="reconciliation-investigation-fields">
          <div className="investigation-status-field"><label className="field" htmlFor={`${id}-status`}>Follow-up status</label>
          <select id={`${id}-status`} value={draft.status} onChange={event => update('status', event.target.value as InvestigationDraft['status'])}>
            {Object.entries(investigationStatuses).filter(([value]) => !['accepted_difference', 'changes_requested'].includes(value) && (value !== 'pending_review' || canAcceptDifference)).map(([value, label]) => <option key={value} value={value}>{value === 'pending_review' ? 'Submit difference for supervisor review' : label}</option>)}
          </select>
          {errors.status && <p role="alert">{errors.status}</p>}
          </div>
          {!compact && <p>A follow-up needs a note and traceable evidence; waiting for finance or payment also needs a contact.</p>}
          {draft.status === 'pending_review' && <p className="investigation-review-hint">{compact ? 'The difference stays open until another Supervisor approves.' : 'Explain why the difference is understood and provide supporting evidence. It stays flagged until another Supervisor approves. Amounts and Case stage remain unchanged.'}</p>}
          <RichNote caseId={caseId} label="Investigation note" value={draft.note} onChange={note => update('note', note)} disabled={frozen} error={errors.note} maxLength={2000} compact={compact} />
          {textField('evidence_reference', 'Evidence reference', !draft.evidence_ids?.length, 500)}
          {(!compact || financeRequired) && textField('finance_contact', 'Finance contact or team', financeRequired, 200)}
          <details className={compact ? 'investigation-extras' : 'open-form-extras'} open={!compact || undefined}><summary>Attachments &amp; optional details{draft.evidence_ids?.length ? ` (${draft.evidence_ids.length})` : ''}</summary>
            {compact && !financeRequired && textField('finance_contact', 'Finance contact or team', false, 200)}
            {caseId !== undefined && <EvidencePicker caseId={caseId} value={draft.evidence_ids ?? []} onChange={ids => update('evidence_ids', ids)} disabled={frozen} onBusyChange={setUploading} />}
          </details>
        </div>
        <div className={`reconciliation-investigation-actions${compact ? ' case-form-actions' : ''}`}><button className="button primary" type="submit" disabled={frozen || uploading || recovery !== 'none' || runChanged}>{busy ? 'Working…' : draft.status === 'pending_review' ? 'Submit for supervisor review' : 'Record investigation'}</button></div>
      </fieldset>
    </form>}
    {pendingEntry && (!compact || !mayReview) && <div className="resolution-context"><strong>Awaiting supervisor review</strong><p>This difference is still open. Review the proposed explanation and evidence in the history below.</p>{pendingEntry.actor_user_id === currentUserId && <p>You submitted this request. Another Supervisor must review it.</p>}</div>}
    {mayReview && pendingEntry && <form className="resolution-review" aria-label="Supervisor difference review" onSubmit={saveReview} noValidate>
      <h3>Supervisor review</h3>
      <div className={`resolution-context${compact ? ' review-proposal-context' : ''}`} tabIndex={compact ? 0 : undefined} aria-label="Proposed explanation and evidence"><strong>Proposed resolution · {pendingEntry.actor_name}</strong><NoteContent value={pendingEntry.note} format={pendingEntry.note_format} /><p><strong>Evidence: </strong>{safeNoteLink(pendingEntry.evidence_reference) ? <a href={safeNoteLink(pendingEntry.evidence_reference)} target="_blank" rel="noopener noreferrer">{pendingEntry.evidence_reference}</a> : pendingEntry.evidence_reference}</p></div>
      {caseId !== undefined && <EvidenceList caseId={caseId} ids={pendingEntry.evidence_ids ?? []} />}
      <label className="field">Review decision<select aria-label="Difference review decision" value={reviewDecision} disabled={busy || denied || recovery !== 'none' || runChanged} onChange={event => { setReviewDecision(event.target.value as 'approve' | 'request_changes'); pendingReview.current = null }}><option value="approve">Approve difference</option><option value="request_changes">Request changes</option></select></label>
      <RichNote caseId={caseId} label="Supervisor review note" value={reviewNote} disabled={busy || denied} onChange={value => { setReviewNote(value); pendingReview.current = null; setReviewError('') }} error={reviewError} compact={compact} />
      <div className={compact ? 'case-form-actions' : undefined}><button className="button primary" type="submit" disabled={busy || denied || recovery !== 'none' || runChanged}>{reviewDecision === 'approve' ? 'Approve difference' : 'Request changes'}</button></div>
    </form>}
    <details className={compact ? 'investigation-history-details' : 'open-form-extras'} open={!compact || recovery !== 'none' || mayReview || undefined}><summary>Investigation history ({record.entries.length})</summary>
    <div className="reconciliation-subhead"><h3>Investigation history</h3><span>{record.entries.length} {record.entries.length === 1 ? 'entry' : 'entries'}</span></div>
    {!record.entries.length ? <p className="reconciliation-muted">No investigation has been recorded.</p> : caseId !== undefined ? <ReviewTimeline caseId={caseId} className="reconciliation-investigation-history" entries={record.entries.map(entry => ({ id: entry.id, state: entry.status, actor: entry.actor_name, at: entry.recorded_at, title: entry.status === 'accepted_difference' ? entry.review_of_id ? 'Approved by' : 'Earlier acceptance recorded by' : entry.status === 'pending_review' ? 'Review requested by' : entry.status === 'changes_requested' ? 'Changes requested by' : `${investigationStatuses[entry.status]} · recorded by`, note: entry.note, noteFormat: entry.note_format, evidenceReference: entry.evidence_reference, evidenceIds: entry.evidence_ids, historical: entry.status === 'accepted_difference' && (!entry.review_of_id || entry.run_id !== run.id || !acceptanceCurrent || entry.id !== latestDecision?.id), context: `Payment comparison v${entry.run_version}${entry.finance_contact ? ` · Finance: ${entry.finance_contact}` : ''}` }))} /> : <ol className="reconciliation-investigation-history">
      {[...record.entries].reverse().map(entry => <li key={entry.id}><div className="reconciliation-subhead"><strong>{entry.actor_name}</strong><time dateTime={entry.recorded_at}>{formatDateTimeSeconds(entry.recorded_at)}</time></div>
        <span className="reconciliation-tag is-pending">{investigationLabel(entry)}{entry.status === 'accepted_difference' && (entry.run_id !== run.id || !acceptanceCurrent || entry.id !== latestDecision?.id) ? ' · earlier review, no current acceptance' : ''}</span><NoteContent value={entry.note} format={entry.note_format} />
        <dl>{entry.finance_contact && <div><dt>Finance contact</dt><dd>{entry.finance_contact}</dd></div>}<div><dt>Evidence</dt><dd>{safeNoteLink(entry.evidence_reference) ? <a href={safeNoteLink(entry.evidence_reference)} target="_blank" rel="noopener noreferrer">{entry.evidence_reference}</a> : entry.evidence_reference}</dd></div>
          <div><dt>Comparison reviewed</dt><dd>{entry.run_id} · version {entry.run_version}</dd></div></dl>
      </li>)}
    </ol>}</details>
  </section>
}
