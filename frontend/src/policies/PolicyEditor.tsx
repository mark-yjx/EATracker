import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { ApiError } from '../api/http.ts'
import { deadlineInstant, formatTimestamp, viewerTimeZone } from '../dateTime.ts'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import type { Kind, PolicyServices, Preview, Publication, PublishInput, Revision, Values } from './api.ts'
import { PolicyComparison, policyNames } from './PolicyValues.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import Icon from '../ui/Icon.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import TimeInputZoneHint from '../ui/TimeInputZoneHint.tsx'

type Pending = { previewId: string; input: PublishInput }
const stages = ['Requested', 'Approved', 'Submitted to HR', 'Payroll Processing', 'Paid', 'Reconciled']
export default function PolicyEditor({ current, latestVersion, scope, services, onPublished, onReload, locked = false, catalogRevision = 0, open = true, onClose, onDraftState }: { current: Revision; latestVersion: number; scope: string; services: PolicyServices; onPublished: () => void; onReload: () => Promise<void>; locked?: boolean; catalogRevision?: number; open?: boolean; onClose?: (keepDraft: boolean) => void; onDraftState?: (kind: Kind, dirty: boolean) => void }) {
  const kind: Kind = current.kind
  const [values, setValues] = useState<Values>(current.values)
  const [days, setDays] = useState(current.values.follow_up_after_days === null || current.values.follow_up_after_days === undefined ? '' : String(current.values.follow_up_after_days))
  const [reason, setReason] = useState('')
  const [scheduled, setScheduled] = useState(false)
  const [effective, setEffective] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewReadRevision, setPreviewReadRevision] = useState(catalogRevision)
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState<Publication | null>(null)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [mustReload, setMustReload] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [editZone] = useState(viewerTimeZone)
  const formId = useId()
  const flight = useRef(false)
  const previewElement = useRef<HTMLElement>(null)
  const draft = useRef({ id: crypto.randomUUID(), version: 0 })
  const key = `donut.policy-publication.v1:${scope}:${kind}`
  const [storageError, setStorageError] = useState(false)
  const [pending, setPending] = useState<Pending | null>(() => {
    try { const raw = localStorage.getItem(key); if (!raw) return null; const value = JSON.parse(raw) as Pending; if (!value.previewId || !value.input?.submission_id || !value.input.preview_sha256 || value.input.confirmed !== true) throw new Error('Invalid recovery record'); return value } catch { return null }
  })
  useEffect(() => { try { const raw = localStorage.getItem(key); if (raw && !pending) setStorageError(true) } catch { setStorageError(true) } }, [key, pending])
  useEffect(() => { if (!open || !preview) return; setNow(Date.now()); const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [open, preview?.id])
  useEffect(() => { setPreview(null); setChecked(false) }, [latestVersion, catalogRevision])
  useEffect(() => { if (open && preview) previewElement.current?.focus({ preventScroll: true }) }, [open, preview?.id])
  useEffect(() => { onDraftState?.(kind, dirty || !!pending || storageError || mustReload) }, [kind, dirty, pending, storageError, mustReload, onDraftState])
  useUnsavedChanges(dirty && !pending)
  const expired = !!preview && Date.parse(preview.expires_at) <= now
  const basisChanged = !!preview && (preview.expected_version !== latestVersion || previewReadRevision !== catalogRevision)
  function edited(patch?: Partial<Values>) { if (patch) setValues(value => ({ ...value, ...patch })); setDirty(true); setPreview(null); setChecked(false); setError(''); setReceipt(null) }
  async function inspect(event: FormEvent) {
    event.preventDefault()
    if (flight.current || pending || storageError || locked || mustReload) return
    if (!reason.trim()) { setError('A reason is required before checking a change.'); return }
    let submitted = values
    if (kind === 'review' && (!values.amount_basis || !values.boundary || !/^[A-Z]{3}$/.test(values.currency ?? '') || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(values.threshold ?? '') || !/[1-9]/.test(values.threshold ?? '') || !values.confirmation_reference?.trim())) { setError('Supply the authorised basis, positive exact threshold, currency, boundary and decision reference.'); return }
    if (kind === 'late_payment') { if (!/^\d{1,3}$/.test(days) || Number(days) > 365) { setError('Enter 0–365 Sydney calendar days.'); return }; submitted = { kind, follow_up_after_days: Number(days), ...(values.decision_reference?.trim() ? { decision_reference: values.decision_reference.trim() } : {}) } }
    if (kind === 'ps_code' && !values.decision_reference?.trim()) { setError('Record the authorised decision reference.'); return }
    let effectiveAt: string | null = null
    if (scheduled) {
      try {
        effectiveAt = deadlineInstant(effective, editZone)
        if (Date.parse(effectiveAt) <= Date.now()) throw new Error('Choose a future effective date and time.')
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Choose a valid future effective date and time.'); return }
    }
    flight.current = true; setBusy(true); setError(''); setPreview(null); setChecked(false)
    try {
      const value = await services.preview(draft.current.id, { expected_draft_version: draft.current.version, expected_policy_version: latestVersion, values: submitted, reason: reason.trim(), effective_at: effectiveAt })
      if (value.draft_id !== draft.current.id || value.policy_kind !== kind || value.expected_version !== latestVersion) throw new Error('The returned preview does not match this draft. Check the change again.')
      draft.current.version = value.draft_version; setPreviewReadRevision(catalogRevision); setPreview(value); setNow(Date.now())
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The impact could not be checked.'); draft.current = { id: crypto.randomUUID(), version: 0 } }
    finally { flight.current = false; setBusy(false) }
  }
  async function publish(recover = false) {
    if (flight.current || storageError || (!recover && (locked || !preview || !checked || expired || basisChanged || pending || mustReload))) return
    const operation = recover ? pending : { previewId: preview!.id, input: { submission_id: crypto.randomUUID(), preview_sha256: preview!.preview_sha256, confirmed: true as const } }
    if (!operation) return
    try { localStorage.setItem(key, JSON.stringify(operation)) } catch { setStorageError(true); setError('Recovery storage is unavailable. No publication was sent.'); return }
    setPending(operation); flight.current = true; setBusy(true); setError('')
    try {
      if (recover) {
        const original = await services.readPreview(operation.previewId)
        if (original.policy_kind !== kind || original.preview_sha256 !== operation.input.preview_sha256) throw new Error('Original confirmation identity could not be verified.')
        setPreview(original)
      }
      const result = await services.publish(operation.previewId, operation.input)
      if (result.preview_id !== operation.previewId || result.submission_id !== operation.input.submission_id || result.policy_kind !== kind) throw new Error('The publication receipt could not be verified.')
      localStorage.removeItem(key); setPending(null); setPreview(null); setChecked(false); setDirty(false)
      setReceipt(result)
      onPublished()
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 && cause.code !== 'IDEMPOTENCY_CONFLICT' && cause.code !== 'PREVIEW_ALREADY_PUBLISHED' && (!recover || cause.code === 'POLICY_PREVIEW_STALE')) {
        localStorage.removeItem(key); setPending(null); setPreview(null); setChecked(false); setMustReload(true)
        setError(`${cause.message} Reload current rules, then check a new preview before confirming.`)
      } else setError('The publication outcome is unknown. Recover the original confirmation before another change; do not submit a replacement.')
    } finally { flight.current = false; setBusy(false) }
  }
  const editLocked = busy || !!pending || storageError || locked || mustReload
  const confirmationLocked = editLocked || expired || basisChanged || !checked
  const close = () => { if (!flight.current) onClose?.(dirty || !!pending || storageError || mustReload) }
  const phase = receipt ? 2 : preview ? 1 : 0
  if (!open) return null
  return <ResponsiveDialog open title={'Change ' + policyNames[kind]} wide onClose={close} footer={<div className="policy-editor-actions">
    <span>{receipt ? 'Change recorded' : pending ? 'Original confirmation retained' : dirty ? 'Draft stays on this page when closed' : 'Based on the saved rule'}</span>
    {receipt ? <button type="button" className="button primary" onClick={close}>Done</button> : <>
      <button type="button" className="button" disabled={busy} onClick={close}>Close</button>
      {pending ? <button type="button" className="button primary" disabled={busy || storageError} onClick={() => void publish(true)}>{busy ? <><span className="mini-spinner" />Confirming…</> : <><Icon name="refresh" size={16} />Recover original confirmation</>}</button>
        : preview ? <><button type="button" className="button" disabled={busy} onClick={() => { setPreview(null); setChecked(false) }}>Back to draft</button><button type="button" className="button primary" disabled={confirmationLocked} onClick={() => void publish()}>{busy ? <><span className="mini-spinner" />Confirming…</> : <>Confirm change<Icon name="check" size={16} /></>}</button></>
          : <button type="submit" form={formId} className="button primary" disabled={editLocked}>{busy ? <><span className="mini-spinner" />Checking…</> : <>Check change<Icon name="arrow" size={16} /></>}</button>}
    </>}
  </div>}>
    <section className="policy-editor" aria-label="Policy draft">
      <ol className="policy-editor-progress" aria-label="Policy change steps">{['Draft rule', 'Review impact', 'Recorded'].map((label, index) => <li key={label} className={index === phase ? 'is-current' : index < phase ? 'is-complete' : ''} aria-current={index === phase ? 'step' : undefined}><span>{index < phase ? <Icon name="check" size={14} /> : index + 1}</span><strong>{label}</strong><Icon name="chevron" size={15} /></li>)}</ol>
      {error && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><p>{error}</p></div>}
      {storageError && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><p>Publication recovery storage is unavailable or invalid. Changes are disabled until storage is restored.</p></div>}
      {pending && !busy && <div className="policy-recovery" role="status"><Icon name="history" size={21} /><div><strong>Recover the original confirmation</strong><p>Its outcome is not yet confirmed. Editing is paused until it is recovered.</p></div></div>}
      {mustReload && <div className="policy-alert" role="status"><span aria-hidden="true">⚠️</span><p>Reload current rules and review a fresh impact before confirming again. Your entered values are retained.</p></div>}
      {receipt ? <div className="policy-recorded" role="status"><AnimatedCheck size={68} animate /><h3>Policy change recorded</h3><p>Version {receipt.version}</p><dl><div><dt>Effective</dt><dd>{formatTimestamp(receipt.effective_at)}</dd></div></dl><HelpPopover title="About this confirmation"><p>The service confirmed this policy version. External retention is not verified by this receipt.</p></HelpPopover></div> : <>
        <div className="policy-draft-context"><span><Icon name="rules" size={15} />Saved version {current.version}</span><button type="button" disabled={busy || !!pending} onClick={() => { void onReload().then(() => { setMustReload(false); setPreview(null); setChecked(false) }) }}><Icon name="refresh" size={15} />Reload current rules</button></div>
        {!preview && <form id={formId} aria-label="Edit policy draft" onSubmit={inspect}><fieldset disabled={editLocked}>
          <section className="policy-form-section"><h3>Rule values<HelpPopover title="About rule values"><p>Use the values and decision reference approved for this policy. The next step compares them with the saved version and checks the impact on open Cases.</p></HelpPopover></h3>
            {kind === 'review' && <div className="policy-form-grid">
              <FilterSelect label="Amount basis" value={values.amount_basis ?? ''} disabled={editLocked} onChange={value => edited({ amount_basis: value })} options={[{ value: '', label: 'Select authorised basis' }, { value: 'absolute_variance', label: 'Absolute payment difference' }, { value: 'actual_payment_amount', label: 'Actual Above EA payment amount' }]} />
              <FilterSelect label="Boundary" value={values.boundary ?? ''} disabled={editLocked} onChange={value => edited({ boundary: value })} options={[{ value: '', label: 'Select authorised boundary' }, { value: 'greater_than', label: 'Strictly above (>)' }, { value: 'greater_than_or_equal', label: 'At or above (≥)' }]} />
              <label>Currency<input value={values.currency ?? ''} maxLength={3} placeholder="e.g. AUD" onChange={e => edited({ currency: e.target.value.toUpperCase() })} /></label>
              <label>Threshold amount<input inputMode="decimal" value={values.threshold ?? ''} placeholder="0.00" onChange={e => edited({ threshold: e.target.value })} /></label>
            </div>}
            {kind === 'late_payment' && <div className="policy-days-field"><label>Follow-up after days<input inputMode="numeric" value={days} placeholder="0–365" onChange={e => { setDays(e.target.value); edited() }} /></label><HelpPopover title="How follow-up days are counted"><p>Follow-up starts when elapsed Sydney calendar days are strictly greater than the threshold. It uses the evidenced expected payment date, independently of the payroll cutoff.</p></HelpPopover><span>Sydney calendar days</span></div>}
            {kind === 'ps_code' && <FilterSelect label="Required from stage" value={values.required_from_stage ?? ''} disabled={editLocked} onChange={value => edited({ required_from_stage: value || null })} options={[{ value: '', label: 'Optional — no mandatory stage' }, ...stages.map((stage, index) => ({ value: stage, label: stage, description: 'Stage ' + (index + 1) + ' onwards' }))]} />}
          </section>
          <section className="policy-form-section"><h3>Decision &amp; reason</h3><label>Decision reference<input maxLength={kind === 'late_payment' ? 300 : 500} value={(kind === 'review' ? values.confirmation_reference : values.decision_reference) ?? ''} placeholder="Approved decision or document reference" onChange={e => edited(kind === 'review' ? { confirmation_reference: e.target.value } : { decision_reference: e.target.value })} /></label><NoteField label="Reason for change" value={reason} onChange={value => { setReason(value); edited() }} required disabled={editLocked} /></section>
          <section className="policy-form-section"><h3>Effective time</h3><div className="policy-effective-options" role="group" aria-label="When this policy takes effect"><button type="button" aria-pressed={!scheduled} onClick={() => { setScheduled(false); edited() }}><Icon name="check" size={18} /><span><strong>When confirmed</strong><small>Apply after the next review step</small></span></button><button type="button" aria-pressed={scheduled} onClick={() => { setScheduled(true); edited() }}><Icon name="clock" size={18} /><span><strong>Schedule for later</strong><small>Choose a future date and time</small></span></button></div>
            {scheduled && <div className="policy-effective-date"><label>Effective date and time<input type="datetime-local" lang="en-GB" step={60} required value={effective} aria-describedby={formId + '-zone'} onChange={e => { setEffective(e.target.value); edited() }} /></label><TimeInputZoneHint id={formId + '-zone'} value={effective} zone={editZone} /></div>}
          </section>
        </fieldset></form>}
        {preview && <section ref={previewElement} tabIndex={-1} aria-label="Exact policy change" className="policy-preview">
          <h3>Review before confirming</h3><PolicyComparison before={preview.before_values} after={preview.proposed_values} />
          <div className="policy-preview-reason"><span>Reason</span><NoteContent value={preview.reason} format="markdown" /></div>
          <div className="policy-impact-summary"><div><span>Effective</span><strong>{preview.effective_at ? formatTimestamp(preview.effective_at) : 'When confirmed'}</strong></div><div><span>Affected open Cases<HelpPopover title="About this impact"><p>{preview.impact.basis === 'potential_reassessment' ? 'Potential reassessment; approval outcomes are not predicted.' : 'Rule state changes.'}</p><p>Completed Cases are not changed. Scheduled impact is an estimate from current evidence.</p></HelpPopover></span><strong>{preview.impact.affected_count}</strong></div></div>
          <details className="policy-impact-details"><summary><Icon name="file" size={15} />Affected Cases &amp; change details<Icon name="chevron" size={14} /></summary><div><dl className="policy-preview-meta"><div><dt>Draft version</dt><dd>{preview.draft_version}</dd></div><div><dt>Policy version</dt><dd>{preview.expected_version}</dd></div><div><dt>Expires</dt><dd>{formatTimestamp(preview.expires_at)}</dd></div><div><dt>SHA-256</dt><dd>{preview.preview_sha256}</dd></div></dl>{preview.impact.affected_open_cases.length ? <ul className="policy-affected-cases">{preview.impact.affected_open_cases.map(item => <li key={item.case_id}><strong>Case #{item.case_id}</strong><span>{item.stage}</span><small>v{item.case_version}</small></li>)}</ul> : <p>No open Cases are affected.</p>}</div></details>
          {expired && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><p>This preview expired. Return to the draft and check the change again.</p></div>}
          {basisChanged && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><p>Current rules were refreshed. Return to the draft and check a new preview.</p></div>}
          <label className="policy-confirmation"><input type="checkbox" checked={checked} disabled={editLocked || expired || basisChanged} onChange={e => setChecked(e.target.checked)} /><span>I reviewed these exact values, effective time and affected open Cases.</span></label>
        </section>}
      </>}
    </section>
  </ResponsiveDialog>
}
