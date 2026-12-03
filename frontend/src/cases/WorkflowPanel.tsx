import { markdownText } from './Markdown.tsx'
import NoteField from '../ui/NoteField.tsx'
import type { CaseRecord } from '../api/caseDetails.ts'
import Icon from '../ui/Icon.tsx'
import { formatDate } from '../ui/display.tsx'
import { lifecycleStages, stageProgress } from './lifecycle.ts'
import { stageColors, stageStyle } from './stageStyle.ts'
import { useState, type CSSProperties } from 'react'
import './stage-style.css'
import { StageProgress } from './StageProgress.tsx'
import type { Workflow } from './useCaseActions.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import RichNote, { NoteContent, safeNoteLink } from '../ui/RichNote.tsx'
import EvidencePicker, { EvidenceList } from '../ui/EvidencePicker.tsx'
import BlockerReviewHistory from './BlockerReviewHistory.tsx'

const shortText = (text: string) => text.length > 48 ? `${text.slice(0, 47)}…` : text
const index = (stage: string) => lifecycleStages.indexOf(stage as typeof lifecycleStages[number])

/** Explains why actions are paused and offers the way back, instead of a dead grey button. */
export function LockNote({ onUnlock }: { onUnlock: () => void }) {
  return <p className="lock-note"><Icon name="info" size={15} /><span>Finish editing the case details first.</span><button className="link" type="button" onClick={onUnlock}>Go to details</button></p>
}

export default function WorkflowPanel({ record, flow, locked, onUnlock, part = 'all' }: {
  record: CaseRecord; flow: Workflow; locked: boolean; onUnlock: () => void
  /** 'stage': corrections and outcomes only (forward moves happen in the checklist); 'blockers': blockers only. */
  part?: 'all' | 'stage' | 'blockers'
}) {
  const progress = stageProgress(record.stage, record.allowed_next_stages)
  const forward = progress.next.kind === 'action' ? progress.next.target : null
  const backward = ['Paid', 'Reconciled'].includes(record.stage) ? undefined : record.allowed_next_stages.find(stage => !['Paid', 'Reconciled'].includes(stage) && index(stage) >= 0 && index(stage) < index(record.stage))
  const [uploading, setUploading] = useState(false)
  const blocked = locked || flow.busy || flow.uncertain || uploading
  const { draft, errors } = flow
  const identity = useOptionalAuth()?.identity
  const supervisor = !!identity?.capabilities.includes('case_supervisor') && !!identity.capabilities.includes('operations')
  const field = (key: 'source' | 'reference' | 'reason' | 'note' | 'description', label: string, limit: number, multiline = false, required = false) =>
    multiline ? <NoteField label={label} caseId={record.id} className={`field-${key}`} value={draft[key]} onChange={value => flow.update({ [key]: value })} error={errors[key]} required={required} disabled={blocked || flow.review || flow.stale} maxLength={limit} />
      : <label className={`field field-${key}`}><span>{label}{required && <b className="required"> *</b>}</span>
        <input aria-label={label} aria-invalid={!!errors[key]} maxLength={limit} value={draft[key]} onChange={event => flow.update({ [key]: event.target.value })} />
        {errors[key] && <small className="field-error">{errors[key]}</small>}
      </label>
  const formActions = (submit: string) => <div className="inline-actions">
    <button className="button primary" type="submit" disabled={blocked || flow.review || flow.stale}>{flow.busy ? 'Saving…' : submit}</button>
    <button className="button subtle" type="button" disabled={flow.busy} onClick={flow.reset}>Cancel</button>
  </div>
  const pending = (flow.review || flow.stale) && !flow.uncertain

  return <section id={part === 'blockers' ? undefined : 'case-workflow'} className="surface case-section workflow-section" aria-label={part === 'blockers' ? 'Blockers' : part === 'stage' ? 'Stage corrections' : 'Case workflow'} tabIndex={-1}>
    {part === 'all' && <div className="section-head"><h2>Workflow</h2><a className="section-link" href="#case-history"><Icon name="history" size={15} />View change history</a></div>}
    {locked && <LockNote onUnlock={onUnlock} />}
    {flow.error && <p className="case-feedback" role="alert">{flow.error}</p>}
    {flow.uncertain && <div className="case-feedback" role="alert"><p>Couldn't confirm whether that was saved.</p><button className="button" disabled={flow.busy} onClick={() => void flow.readLatest()}>Check latest</button></div>}
    {pending && <div className="case-feedback"><p>This case changed after you started. Your draft is kept; check the case and history first.</p><div className="inline-actions"><button className="button" disabled={flow.busy} onClick={flow.keepDraft}>Keep my draft</button><button className="button subtle" disabled={flow.busy} onClick={flow.reset}>Discard</button></div></div>}

    {part !== 'blockers' && <>
    <div className="stage-row">
      <div className="workflow-stage"><p className="workflow-context">Current stage: <strong>{record.stage}</strong></p>
        <StageProgress variant="compact" stage={record.stage} allowedNext={record.allowed_next_stages} showLabel={false} /></div>
      <div className="stage-actions">
        {forward && part === 'all' && <button className={`button stage-action stage-tone ${stageStyle(forward).className}`} style={stageColors(forward) as CSSProperties} disabled={blocked} onClick={() => flow.moveTo(forward)}><Icon name="arrow" size={16} />Move to {stageStyle(forward).label}</button>}
        {!forward && part === 'all' && <span className="stage-waiting">{progress.next.label}</span>}
        {backward && <button className={`button stage-action stage-tone ${stageStyle(backward).className}`} style={stageColors(backward) as CSSProperties} disabled={blocked} onClick={() => flow.moveTo(backward)}>Move back to {stageStyle(backward).label}</button>}
        <button className="button subtle" disabled={blocked} onClick={() => flow.openForm('outcome')}><Icon name="comment" size={15} />Record outcome</button>
      </div>
    </div>
    {flow.open === 'stage' && <form className="inline-form" data-form="stage" onSubmit={flow.submit} aria-label="Move back" noValidate>
      <p>Moving back to <strong>{draft.stage}</strong> corrects the stage. Say why.</p>
      {field('reason', 'Reason for moving back', 1000, true, true)}
      {formActions(`Move back to ${draft.stage}`)}
    </form>}
    {flow.open === 'outcome' && <form className="inline-form" data-form="outcome" onSubmit={flow.submit} aria-label="Record outcome" noValidate>
      <p>A decision made outside this system. Recording it makes no payment.</p>
      <div className="inline-grid">{field('source', 'Outcome source', 120, false, true)}{field('reference', 'Outcome reference', 120)}</div>
      {field('note', 'Outcome note', 1000, true)}
      {formActions('Save outcome')}
    </form>}

    </>}
    {part !== 'stage' && <div id="case-blockers" className="blockers-block" tabIndex={-1}>
      <div className="blockers-head"><h3>Blockers</h3><span className={`badge ${record.open_blockers.length ? 'warning' : 'success'}`}>{record.open_blockers.length ? `${record.open_blockers.length} open` : <><Icon name="check" size={13} />None</>}</span></div>
      {record.open_blockers.length ? <ul className="open-blockers">{record.open_blockers.map(item => {
        const editing = flow.open === 'edit-blocker' && draft.blockerId === String(item.id)
        const resolving = flow.open === 'resolve-blocker' && draft.blockerId === String(item.id)
        const reviewing = flow.open === 'review-blocker' && draft.blockerId === String(item.id)
        const withdrawing = flow.open === 'withdraw-blocker' && draft.blockerId === String(item.id)
        const withdrawn = item.resolution_status === 'withdrawn'
        const mine = !!item.submitted_by_user_id && item.submitted_by_user_id === identity?.user.id
        const needsReview = item.kind === 'business_exception'
        const pendingReview = item.resolution_status === 'pending_review'
        const mayReview = supervisor && pendingReview && !!item.submitted_by_user_id && item.submitted_by_user_id !== identity?.user.id
        return <li key={item.id}>
          {editing ? <form data-form="edit-blocker" onSubmit={flow.submit} aria-label="Edit blocker" noValidate>{field('description', 'Blocker description', 1000, true, true)}{formActions('Save blocker')}</form>
            : <><NoteContent value={item.description} format="markdown" caseId={record.id} /><span className="blocker-added">Added {formatDate(item.created_at)}</span></>}
          <span className="status-label">{needsReview ? 'Business exception · Supervisor review required' : 'Routine issue · Operations resolution'}</span>
          {(pendingReview || withdrawn || item.resolution_status === 'changes_requested') && <div className="resolution-context">
            <strong>{pendingReview ? 'Awaiting supervisor review' : withdrawn ? 'Request withdrawn' : 'Changes requested'}</strong>
            {item.resolution_note && <NoteContent value={item.resolution_note} format={item.note_format} />}
            {item.evidence_reference && <p><strong>Evidence: </strong>{safeNoteLink(item.evidence_reference) ? <a href={safeNoteLink(item.evidence_reference)} target="_blank" rel="noopener noreferrer">{item.evidence_reference}</a> : item.evidence_reference}</p>}
            <EvidenceList caseId={record.id} ids={item.evidence_ids ?? []} />
            {item.review_note && <div><strong>Reviewer feedback: </strong><NoteContent value={item.review_note} format={item.resolution_entries?.at(-1)?.note_format} /></div>}
            <p>{pendingReview ? 'The blocker stays open until a different Supervisor approves this resolution.' : 'Update the note and evidence, then submit again. The previous submission stays in History.'}</p>
            {pendingReview && mine && <p>You submitted this resolution. Another Supervisor must review it, or you can withdraw it.</p>}
          </div>}
          {resolving && <form data-form="resolve-blocker" onSubmit={flow.submit} aria-label="Resolve blocker" noValidate>
            <p>{needsReview ? 'Explain the exception and provide supporting evidence for a Supervisor. This does not bypass calculation or payment checks.' : 'Describe what resolved this issue and link the supporting evidence.'}</p>
            <RichNote caseId={record.id} label="Resolution note" value={draft.note} onChange={note => flow.update({ note })} error={errors.note} disabled={blocked} />
            <EvidencePicker caseId={record.id} value={draft.evidenceIds} onChange={evidenceIds => flow.update({ evidenceIds })} disabled={locked || flow.busy || flow.uncertain} onBusyChange={setUploading} />
            <label className="resolution-evidence">Evidence reference{!draft.evidenceIds.length && <b className="required"> *</b>}<input aria-label="Resolution evidence reference" aria-required={!draft.evidenceIds.length} aria-invalid={!!errors.evidence} maxLength={500} value={draft.evidence} onChange={event => flow.update({ evidence: event.target.value })} disabled={blocked} placeholder="Document link, source row or correspondence reference" /><small>{errors.evidence || (draft.evidenceIds.length ? 'Optional supporting reference. Selected files will be attached to the resolution.' : 'Upload a file above or provide a reference your reviewer can locate.')}</small></label>
            {formActions(needsReview ? 'Submit for supervisor review' : 'Resolve blocker')}
          </form>}
          {reviewing && mayReview && <form className="resolution-review" data-form="review-blocker" onSubmit={flow.submit} aria-label="Review blocker resolution" noValidate>
            <h4>Review resolution and evidence</h4><p>Approve only after checking the evidence above. Request changes to return it to Operations.</p>
            <label className="field">Review decision<select aria-label="Blocker review decision" value={draft.decision} onChange={event => flow.update({ decision: event.target.value as 'approve' | 'request_changes' })} disabled={blocked}><option value="approve">Approve resolution</option><option value="request_changes">Request changes</option></select></label>
            <RichNote caseId={record.id} label="Supervisor review note" value={draft.note} onChange={note => flow.update({ note })} error={errors.note} disabled={blocked} />
            {formActions(draft.decision === 'approve' ? 'Approve resolution' : 'Request changes')}
          </form>}
          {withdrawing && pendingReview && mine && <form data-form="withdraw-blocker" onSubmit={flow.submit} aria-label="Withdraw resolution request" noValidate>
            <RichNote caseId={record.id} label="Reason for withdrawing" value={draft.note} onChange={note => flow.update({ note })} error={errors.note} disabled={blocked} />
            {formActions('Withdraw request')}
          </form>}
          {!editing && !resolving && !reviewing && !withdrawing && <div className="blocker-actions">
            {!pendingReview && <><button className="button" disabled={blocked} aria-label={`Edit blocker: ${shortText(markdownText(item.description))}`} onClick={() => flow.openForm('edit-blocker', { blockerId: String(item.id), description: item.description })}>Edit</button>
            <button className="button" disabled={blocked} aria-label={`Resolve blocker: ${shortText(markdownText(item.description))}`} onClick={() => flow.openForm('resolve-blocker', { blockerId: String(item.id) })}><Icon name="check" size={14} />{needsReview ? 'Propose resolution' : 'Resolve'}</button></>}
            {mayReview && <button className="button primary" disabled={blocked} onClick={() => flow.openForm('review-blocker', { blockerId: String(item.id) })}>Review resolution</button>}
            {pendingReview && mine && <button className="button" disabled={blocked} onClick={() => flow.openForm('withdraw-blocker', { blockerId: String(item.id) })}>Withdraw request</button>}
          </div>}
        </li>
      })}</ul> : <p className="blockers-clear"><Icon name="check" size={18} /><strong>No open blockers.</strong></p>}
      {flow.open === 'add-blocker'
        ? <form className="inline-form" data-form="add-blocker" onSubmit={flow.submit} aria-label="New blocker" noValidate>{field('description', 'Blocker description', 1000, true, true)}<label className="field">Blocker type<select aria-label="Blocker type" value={draft.blockerKind} onChange={event => flow.update({ blockerKind: event.target.value as 'ordinary' | 'business_exception' })}><option value="ordinary">Routine issue — Operations resolves with evidence</option><option value="business_exception">Business exception — Supervisor must review</option></select><small>Choose the type when creating the blocker. Business exceptions cannot be downgraded later.</small></label>{formActions('Add blocker')}</form>
        : <button className="button" disabled={blocked} onClick={() => flow.openForm('add-blocker')}><Icon name="plus" size={15} />New blocker</button>}
      <BlockerReviewHistory caseId={record.id} version={record.version} />
    </div>}
  </section>
}
