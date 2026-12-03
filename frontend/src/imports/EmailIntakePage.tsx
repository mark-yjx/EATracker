import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { listEmails, getEmail, intakeConfiguration, sendMockEmail, sendSmtpSample, previewEmail, emailDownload, emailUrl, emailPreviewUrl, type EmailSource, type EmailSummary, type IntakeConfiguration, type SmtpSampleKind } from '../api/emailIntake.ts'
import { FIELD_LABELS, IMPORT_FIELDS } from '../api/imports.ts'
import { formatDateTimeSeconds } from '../ui/display.tsx'
import ExtractionReview from './ExtractionReview.tsx'
import ImportSourcesNav from './ImportSourcesNav.tsx'
import '../phase2/phase2.css'

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'The request could not be completed.'
const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`

function EmailReview({ id }: { id: string }) {
  const [source, setSource] = useState<EmailSource | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [part, setPart] = useState('')
  const [mode, setMode] = useState<'attachment' | 'fields' | 'csv'>('attachment')
  const [values, setValues] = useState<Record<string, string>>({})
  const [csv, setCsv] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const inFlight = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const abort = new AbortController(); controller.current = abort
    setError(''); setSource(null)
    getEmail(id, abort.signal).then(value => { if (!abort.signal.aborted) { setSource(value); setUncertain(false); setPart(current => current || value.parts.find(item => ['csv', 'xlsx'].includes(item.review_kind))?.id || '') } }).catch(cause => { if (!abort.signal.aborted) setError(errorText(cause)) })
    return () => abort.abort()
  }, [id, attempt])
  async function download(partId?: string, filename = 'original.eml') {
    try {
      const blob = await emailDownload(id, partId, controller.current?.signal)
      if (controller.current?.signal.aborted) return
      const url = URL.createObjectURL(blob); const anchor = document.createElement('a')
      anchor.href = url; anchor.download = filename; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) { if (!controller.current?.signal.aborted) setError(errorText(cause)) }
  }
  async function preview(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current || uncertain) return
    if (mode === 'attachment' && !part) { setError('Choose a CSV or XLSX attachment.'); return }
    if (mode !== 'attachment' && !note.trim()) { setError('Explain the reviewed fields or corrections.'); return }
    const reviewed = mode === 'fields' ? `${IMPORT_FIELDS.map(field => csvCell(FIELD_LABELS[field])).join(',')}\n${IMPORT_FIELDS.map(field => csvCell(values[field] ?? '')).join(',')}\n` : csv
    inFlight.current = true; setBusy(true); setError('')
    try {
      const batch = await previewEmail(id, mode === 'attachment' ? { part_id: part } : { ...(part ? { part_id: part } : {}), reviewed_csv: reviewed, review_note: note.trim() })
      if (!controller.current?.signal.aborted) window.location.assign(emailPreviewUrl(id, batch.id))
    } catch (cause) {
      if (controller.current?.signal.aborted) return
      setError(errorText(cause)); setUncertain(true)
    } finally { inFlight.current = false; if (!controller.current?.signal.aborted) setBusy(false) }
  }
  return <>
    <a className="button" href={emailUrl()}>Back to email inbox</a>
    {error && <p role="alert">{error}</p>}
    {(!source || uncertain) && <button className="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>Refresh email and previews</button>}
    {!source && !error && <p role="status">Loading original email…</p>}
    {source && <>
      <section className="surface phase2-panel" aria-label="Original email">
        <h2>{source.subject || '(No subject)'}</h2>
        <p>{source.status === 'has_confirmed_imports' ? 'Linked import confirmed' : 'Awaiting review · no Cases created'}</p>
        <dl className="phase2-facts"><div><dt>From (unverified)</dt><dd>{source.sender || 'Not supplied'}</dd></div><div><dt>Received</dt><dd>{formatDateTimeSeconds(source.received_at)}</dd></div><div><dt>Intake address</dt><dd>{source.recipient}</dd></div></dl>
        <button className="button" onClick={() => void download()}>Download original email</button>
        {source.issues.length > 0 && <ul>{source.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
        <p>Email contents are unverified.</p>
        {source.parts.map(item => <details key={item.id}><summary>{item.filename} · {item.media_type} · {item.size_bytes} bytes</summary>
          {item.text && <pre className="email-source-text">{item.text}</pre>}
          {item.issues.map((issue, index) => <p key={index} role="note">{issue}</p>)}
          <button className="button" onClick={() => void download(item.id, item.filename)}>Download {item.filename}</button>
        </details>)}
      </section>
      <ExtractionReview id={id} />
      <section className="surface phase2-panel" aria-label="Review email fields"><h2>Prepare a Case preview</h2>
        <form onSubmit={preview}>
          <fieldset disabled={busy || uncertain}>
            <label className="field">Review method<select value={mode} onChange={event => setMode(event.target.value as typeof mode)}><option value="attachment">Use CSV / XLSX attachment</option><option value="fields">Enter or correct one Case</option><option value="csv">Enter reviewed CSV rows</option></select></label>
            <label className="field">Source attachment<select value={part} onChange={event => setPart(event.target.value)}><option value="">{mode === 'attachment' ? 'Choose an attachment' : 'Whole email'}</option>{source.parts.filter(item => mode !== 'attachment' || ['csv', 'xlsx'].includes(item.review_kind)).map(item => <option key={item.id} value={item.id}>{item.filename}</option>)}</select></label>
            {mode === 'fields' && <div className="email-field-grid">{IMPORT_FIELDS.map(field => <label className="field" key={field}>{FIELD_LABELS[field]}{field === 'description' ? <textarea value={values[field] ?? ''} onChange={event => setValues({ ...values, [field]: event.target.value })} /> : <input value={values[field] ?? ''} onChange={event => setValues({ ...values, [field]: event.target.value })} />}</label>)}</div>}
            {mode === 'csv' && <label className="field">Reviewed CSV<textarea value={csv} rows={8} maxLength={1048576} placeholder={IMPORT_FIELDS.map(field => FIELD_LABELS[field]).join(',')} onChange={event => setCsv(event.target.value)} /></label>}
            {mode !== 'attachment' && <NoteField label="Review and correction note" value={note} onChange={setNote} maxLength={2000} disabled={busy || uncertain} />}
            <button className="button primary">{busy ? 'Preparing preview…' : 'Preview email import'}</button>
          </fieldset>
        </form>
        {uncertain && <p role="status">Your inputs are kept. Refresh this email and inspect its linked previews before trying again.</p>}
      </section>
      <section className="surface phase2-panel" aria-label="Email import history"><h2>Linked previews and confirmations</h2>
        {!source.previews.length && <p>No previews yet.</p>}
        <ul>{source.previews.map(item => <li key={item.import_id}><a href={emailPreviewUrl(id, item.import_id)}>Open {item.status} import</a> · {formatDateTimeSeconds(item.created_at)}{item.review_note && <NoteContent value={item.review_note} format="markdown" />}{item.case_ids.length > 0 && <p>Linked Cases: {item.case_ids.map(caseId => <a key={caseId} href={`/cases/${caseId}`}> #{caseId}</a>)}</p>}</li>)}</ul>
      </section>
    </>}
  </>
}

export default function EmailIntakePage() {
  const params = new URLSearchParams(window.location.search)
  const id = params.get('email')
  const [offset, setOffset] = useState(0)
  const [rows, setRows] = useState<EmailSummary[] | null>(null)
  const [config, setConfig] = useState<IntakeConfiguration | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const pendingDelivery = useRef<string | null>(null)
  const [sampleKind, setSampleKind] = useState<SmtpSampleKind>('csv')
  const [smtpNotice, setSmtpNotice] = useState('')
  const inFlight = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const controller = new AbortController(); setRows(null); setError('')
    Promise.all([listEmails(offset, controller.signal), intakeConfiguration(controller.signal)]).then(([list, settings]) => { if (!controller.signal.aborted) { setRows(list); setConfig(settings) } }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)) })
    return () => controller.abort()
  }, [offset, attempt])
  async function mockDelivery() {
    if (inFlight.current) return
    pendingDelivery.current ??= crypto.randomUUID()
    inFlight.current = true; setBusy(true); setError('')
    try {
      const saved = await sendMockEmail(pendingDelivery.current)
      if (alive.current) { pendingDelivery.current = null; window.location.assign(emailUrl(saved.message_id)) }
    } catch (cause) { if (alive.current) setError(`${errorText(cause)} Retry uses the same delivery ID and will not duplicate the message.`) }
    finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  async function smtpDelivery() {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError(''); setSmtpNotice('')
    try {
      const sent = await sendSmtpSample(sampleKind)
      if (alive.current) {
        setSmtpNotice(`${sent.sent} test email${sent.sent > 1 ? 's' : ''} accepted by SMTP. Receipt in DONUT may take a few seconds. Refresh the inbox to check.`)
        setOffset(0)
        setTimeout(() => { if (alive.current) setAttempt(n => n + 1) }, 2500)
      }
    } catch (cause) { if (alive.current) setError(`${errorText(cause)} Check the SMTP mailbox before sending again.`) }
    finally { inFlight.current = false; if (alive.current) setBusy(false) }
  }
  return <div className="page email-intake-page"><header className="workspace-heading"><h1>Review incoming emails</h1><a className="button" href="/?view=workspace">Back to workspace</a></header>
    <ImportSourcesNav current="email" />
    {id ? <EmailReview key={id} id={id} /> : <>
      <section className="surface phase2-panel"><h2>Received email</h2>
        {config?.receiver_configured ? <p>Dedicated recipient: {config.recipient}</p> : <p>A formal receiving service is not connected.</p>}
        {config?.smtp_mailbox_enabled && <div className="mock-mailbox"><strong>SMTP test mailbox</strong>
          <p>Cases are created only after import confirmation.</p>
          <label className="field">Test email<select value={sampleKind} disabled={busy} onChange={event => setSampleKind(event.target.value as SmtpSampleKind)}><option value="csv">CSV attachment</option><option value="xlsx">XLSX attachment</option><option value="text">Plain text</option><option value="duplicate">Two copies of one request</option></select></label>
          <div className="phase2-actions"><button className="button" disabled={busy} onClick={() => void smtpDelivery()}>{busy ? 'Sending via SMTP…' : 'Send via SMTP'}</button><a className="button" href="/test-mailbox/" target="_blank" rel="noopener noreferrer">Open SMTP mailbox</a></div>
          <p>Demo mailbox only · no external email delivery.</p>
          {smtpNotice && <p role="status">{smtpNotice}</p>}
        </div>}
        {config?.mock_enabled && !config?.smtp_mailbox_enabled && <div className="mock-mailbox"><strong>Mock mailbox</strong><p>Send a synthetic sample into the same review workflow. No external email is sent.</p><button className="button" disabled={busy} onClick={() => void mockDelivery()}>{busy ? 'Delivering sample…' : 'Send sample email'}</button></div>}
        <button className="button" onClick={() => setAttempt(n => n + 1)}>Refresh email inbox</button>
        {error && <p role="alert">{error}</p>}
        {!rows && !error && <p role="status">Loading email inbox…</p>}
        {rows?.length === 0 && <p>No received email on this page.</p>}
        <ul className="retained-case-list">{rows?.map(item => <li key={item.id}><div><a href={emailUrl(item.id)}>{item.subject || '(No subject)'}</a><p>{item.sender || 'Sender not supplied'}</p></div><p>{formatDateTimeSeconds(item.received_at)}</p></li>)}</ul>
        {(offset > 0 || (rows?.length ?? 0) >= 25) && <nav className="phase2-actions" aria-label="Email pagination"><button className="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>Previous</button><span>Page {offset / 25 + 1}</span><button className="button" disabled={!rows || rows.length < 25} onClick={() => setOffset(offset + 25)}>Next</button></nav>}
      </section>
    </>}
  </div>
}
