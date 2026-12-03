import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { ApiError } from '../api/http.ts'
import { confirmPayments, getPaymentPreview, MAX_PAYMENT_FILE_BYTES, PAYMENT_TEMPLATE_HREF, paymentPreviewUrl, previewPaymentFile, inspectPaymentFile, type PaymentFileInspection, type PaymentPreview, type PaymentRow } from '../api/paymentIntake.ts'
import SourceContextFields, { contextProblem, emptyContext, toSourceContext, type ContextDraft } from './SourceContextFields.tsx'
import { formatDateTimeSeconds } from '../ui/display.tsx'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { clearPaymentSelection, loadPaymentSelection, savePaymentSelection, type SelectionOwner } from './paymentSelectionStore.ts'
import { rowFacts, outcomeLabel } from './paymentRowView.ts'
import ImportSourcesNav from './ImportSourcesNav.tsx'
import { confirmBlocker, confirmRequest, confirmedSelection, openingSelection, PAYMENT_STATUS_LABELS, paymentSummary, setKeepSeparate, togglePaymentRow, type PaymentSelection } from './paymentSelection.ts'
import '../phase2/phase2.css'

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'The request could not be completed.'

function Row({ row, selected, kept, open, onToggle, onKeep }: { row: PaymentRow; selected: boolean; kept: boolean; open: boolean; onToggle: () => void; onKeep: (keep: boolean) => void }) {
  const shown = rowFacts(row).map(fact => `${fact.label}: ${fact.value}`)
  return <li className={`payment-row payment-row-${row.status}`}>
    <label className="field"><input type="checkbox" checked={selected} disabled={!open || !row.selectable} onChange={onToggle} /> {row.location} · {PAYMENT_STATUS_LABELS[row.status]}</label>
    {!open && <p role="status">{outcomeLabel(row)}</p>}
    {shown.length > 0 && <p>{shown.join(' · ')}</p>}
    {row.issues.map((issue, index) => <p key={index} role="note">{issue}</p>)}
    {Object.entries(row.errors).map(([field, message]) => <p key={field} role="alert">{field.replace(/_/g, ' ')}: {message}</p>)}
    {!row.reliable_identity && <p role="note">This row has no reliable identity of its own; it can be matched only by its values.</p>}
    {row.case_matches.length > 0 && <p>Matching Cases: {row.case_matches.map(match => <a key={match.case_id} href={`/cases/${match.case_id}`}> {match.payment_id}</a>)}</p>}
    {row.case_matches.some(match => match.conflicts.length > 0) && <p role="note">Some matches conflict: {row.case_matches.flatMap(match => match.conflicts).join('; ')}</p>}
    {row.requires_decision && <label className="field"><input type="checkbox" checked={kept} disabled={!open} onChange={event => onKeep(event.target.checked)} /> Keep separate from the similar payment{row.similar_row_numbers.length ? ` (rows ${row.similar_row_numbers.join(', ')})` : ''}</label>}
  </li>
}

export default function PaymentEvidencePage() {
  const initialBatch = new URLSearchParams(window.location.search).get('payment_batch')
  const identity = useOptionalAuth()?.identity
  const userId = identity?.user.id ?? ''
  const teamId = identity?.operations_team_id ?? null
  // Choices are kept per user, team and preview, so another account opening the same preview starts clean.
  const owner = useMemo<SelectionOwner>(() => ({ userId, teamId }), [userId, teamId])
  const [batch, setBatch] = useState<PaymentPreview | null>(null)
  const [selection, setSelection] = useState<PaymentSelection>({ selected: [], keepSeparate: [] })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'inspect' | 'preview' | 'load' | 'confirm' | null>(initialBatch ? 'load' : null)
  const [uncertain, setUncertain] = useState(false)
  const [context, setContext] = useState<ContextDraft>(emptyContext)
  const [file, setFile] = useState<File | null>(null)
  const [inspection, setInspection] = useState<PaymentFileInspection | null>(null)
  const inspectionSequence = useRef(0)
  const inspectionAbort = useRef<AbortController | null>(null)
  const inFlight = useRef(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false; inspectionAbort.current?.abort() } }, [])

  async function chooseFile(next: File | null) {
    const sequence = ++inspectionSequence.current
    inspectionAbort.current?.abort()
    setFile(next); setInspection(null); setError(''); setBusy(null)
    setContext({ ...emptyContext, source_name: next?.name.slice(0, 120) ?? '' })
    if (!next) return
    if (!/\.(csv|xlsx)$/i.test(next.name)) { setError('Choose a CSV or XLSX file.'); return }
    if (next.size > MAX_PAYMENT_FILE_BYTES) { setError('The file is larger than 1 MB. Split it and upload the parts separately.'); return }
    const controller = new AbortController()
    inspectionAbort.current = controller
    setBusy('inspect')
    try {
      const result = await inspectPaymentFile(next, controller.signal)
      if (!alive.current || sequence !== inspectionSequence.current) return
      setInspection(result)
      setContext({ ...emptyContext, source_name: next.name.slice(0, 120), ...result.detected, ...result.previous_source })
    } catch (cause) {
      if (alive.current && sequence === inspectionSequence.current && !controller.signal.aborted) setError(errorText(cause))
    } finally {
      if (alive.current && sequence === inspectionSequence.current) setBusy(null)
    }
  }

  function open(value: PaymentPreview) {
    setBatch(value); setSelection(openingSelection(value, value.status === 'previewed' ? loadPaymentSelection(owner, value) : null))
    window.history.replaceState(null, '', paymentPreviewUrl(value.id))
  }
  async function load(id: string) {
    if (inFlight.current) return
    inFlight.current = true; setBusy('load'); setError('')
    try { const value = await getPaymentPreview(id); if (alive.current) { open(value); setUncertain(false) } }
    catch (cause) { if (alive.current) setError(errorText(cause)) }
    finally { inFlight.current = false; if (alive.current) setBusy(null) }
  }
  useEffect(() => { if (initialBatch) void load(initialBatch) }, [])

  async function preview(event: FormEvent) {
    event.preventDefault()
    if (inFlight.current) return
    if (!file || !inspection || busy === 'inspect') { setError('Choose a file and wait for it to be read.'); return }
    if (file.size > MAX_PAYMENT_FILE_BYTES) { setError('The file is larger than 1 MB. Split it and upload the parts separately.'); return }
    const missing = contextProblem(context)
    if (missing) { setError(missing); return }
    inFlight.current = true; setBusy('preview'); setError('')
    try {
      const value = await previewPaymentFile(toSourceContext(context), file)
      if (alive.current) open(value)
    } catch (cause) { if (alive.current) setError(errorText(cause)) }
    finally { inFlight.current = false; if (alive.current) setBusy(null) }
  }
  async function confirm() {
    if (!batch || inFlight.current || uncertain) return
    inFlight.current = true; setBusy('confirm'); setError('')
    try {
      const value = await confirmPayments(batch.id, confirmRequest(batch, selection))
      if (alive.current) { clearPaymentSelection(owner, batch.id); setBatch(value); setSelection(confirmedSelection(value)) }
    } catch (cause) {
      if (!alive.current) return
      // A reply that never arrived may still have been saved: never send it again, ask the server.
      if (cause instanceof ApiError) setError(cause.message)
      else { setError('We could not tell whether the evidence was recorded.'); setUncertain(true) }
    } finally { inFlight.current = false; if (alive.current) setBusy(null) }
  }
  function restart() { if (batch) clearPaymentSelection(owner, batch.id); setBatch(null); setSelection({ selected: [], keepSeparate: [] }); setError(''); setUncertain(false); setFile(null); setInspection(null); setContext(emptyContext); inspectionAbort.current?.abort(); ++inspectionSequence.current; window.history.replaceState(null, '', '/?view=imports&source=payments') }

  const lastOwner = useRef(owner)
  useEffect(() => {
    if (lastOwner.current !== owner) {
      // The account or team changed under an open preview: never carry the previous decisions across.
      lastOwner.current = owner
      if (batch?.status === 'previewed') setSelection(openingSelection(batch, loadPaymentSelection(owner, batch)))
      return
    }
    if (batch?.status === 'previewed') savePaymentSelection(owner, batch.id, selection)
  }, [batch, selection, owner])
  const blocker = batch ? confirmBlocker(batch, selection) : null
  const summary = batch ? paymentSummary(batch, selection) : null
  const detectedFields = (['currency', 'period_start', 'period_end'] as const).filter(field => inspection?.detected[field])
  const missingFields: (keyof ContextDraft)[] = ['source_context', 'source_kind', 'amount_basis', 'coverage_status',
    ...(['currency', 'period_start', 'period_end'] as const).filter(field => !inspection?.detected[field]),
    ...(context.coverage_status !== 'unknown' ? ['cutoff_at' as const] : []),
  ]
  return <div className="page imports-page">
    <header className="workspace-heading"><div><h1>Record actual payments</h1><p className="subtle">Upload actual payment records, review the rows, then compare them with the expected amounts in your Cases.</p></div><a className="button" href="/?view=workspace">Back to workspace</a></header>
    <ImportSourcesNav current="payments" />
    {error && <p role="alert">{error}</p>}
    {uncertain && batch && <p role="status">Nothing was sent twice. <button className="button" disabled={busy !== null} onClick={() => void load(batch.id)}>Check this preview</button> to see whether the evidence was recorded.</p>}
    {busy === 'load' && <p role="status">Loading preview…</p>}
    {!batch && busy !== 'load' && <form className="surface phase2-panel" onSubmit={preview} aria-label="Payment source">
      <h2>1. Choose a payment file</h2>
      <p>Upload individual Payroll entries as CSV or XLSX using the payment template columns.</p>
      <label className="field">Payment file (CSV or XLSX)<input type="file" accept=".csv,.xlsx" disabled={busy === 'preview'} onChange={event => void chooseFile(event.target.files?.[0] ?? null)} /></label>
      <p><a href={PAYMENT_TEMPLATE_HREF}>Download the CSV template</a></p>
      {busy === 'inspect' && <p role="status">Reading file details…</p>}
      {file && !inspection && busy === null && <button type="button" className="button" onClick={() => void chooseFile(file)}>Read file again</button>}
      {inspection && <>
        <h2>2. Check the details</h2>
        <p role="status">{inspection.row_count} {inspection.row_count === 1 ? 'payment row' : 'payment rows'} · {detectedFields.length ? 'Shared currency and period values filled in.' : 'No shared currency or period found.'} Not yet recorded.</p>
        {inspection.previous_source && <p>Previously recorded file · existing source details restored.</p>}
        <SourceContextFields draft={context} onChange={setContext} fields={['source_name', ...detectedFields]} />
        <h2>3. Complete the missing information</h2>
        {Object.entries(inspection.needs_review).map(([field, message]) => <p key={field} role="note">{message}</p>)}
        <SourceContextFields draft={context} onChange={setContext} fields={missingFields} />
        <button className="button primary" disabled={busy !== null}>{busy === 'preview' ? 'Preparing preview…' : 'Preview payments'}</button>
      </>}

    </form>}
    {batch && summary && <section className="surface phase2-panel" aria-label="Payment preview">
      <h2>{batch.file_name}</h2>
      <p>{batch.source_name} · {batch.source_context} · {batch.row_count} {batch.row_count === 1 ? 'row' : 'rows'} · expires {formatDateTimeSeconds(batch.expires_at)}</p>
      <p role="status">{summary.new} new · {summary.repeat} already recorded · {summary.possible_duplicate} possible duplicate · {summary.source_conflict} conflicting · {summary.invalid} need correction · {summary.selected} selected</p>
      {batch.status === 'confirmed' ? <p role="status">Evidence recorded{batch.confirmed_at ? ` at ${formatDateTimeSeconds(batch.confirmed_at)}` : ''}. No Case was created and no Case was marked Paid.</p> : batch.status === 'expired' ? <p role="alert">This preview has expired. Upload the file again.</p> : null}
      <ul className="retained-case-list">{batch.rows.map(row => <Row key={row.row_id} row={row} selected={selection.selected.includes(row.row_id)} kept={selection.keepSeparate.includes(row.row_id)} open={batch.status === 'previewed'} onToggle={() => setSelection(togglePaymentRow(selection, row))} onKeep={keep => setSelection(setKeepSeparate(selection, row, keep))} />)}</ul>
      <div className="phase2-actions">
        {batch.status === 'previewed' && <button className="button primary" disabled={busy !== null || uncertain || blocker !== null} onClick={() => void confirm()}>{busy === 'confirm' ? 'Recording…' : 'Record selected evidence'}</button>}
        {blocker && batch.status === 'previewed' && <span role="note">{blocker}</span>}
        <button className="button" disabled={busy !== null} onClick={restart}>{batch.status === 'confirmed' ? 'Upload another file' : 'Start again'}</button>
        {batch.status === 'confirmed' && <a className="button primary" href="/?view=reconciliation&show=ready">Compare recorded payments</a>}
      </div>
    </section>}
  </div>
}
