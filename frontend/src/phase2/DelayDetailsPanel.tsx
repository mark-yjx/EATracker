import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useRef, useState } from 'react'
import { patchCase, type CaseRecord } from '../api/caseDetails.ts'
import AustralianDateInput from '../ui/AustralianDateInput.tsx'
import { formatDate, parseAustralianDate, australianDateInput } from '../dateTime.ts'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import Icon from '../ui/Icon.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'

const labels = { missing_due_date: 'Expected payment date evidence missing', not_applicable: 'Delayed-payment tracking not applicable yet', not_configured: 'Delayed-payment follow-up policy not configured', not_late: 'Not late under the configured policy', late: 'Late payment — follow-up required', paid_on_time: 'Payment made on time', paid_late: 'Paid late — historical lateness retained', paid: 'Payment execution recorded' }
export default function DelayDetailsPanel({ record, locked, onRecord }: { record: CaseRecord; locked: boolean; onRecord: (record: CaseRecord) => void }) {
  const [date, setDate] = useState(record.expected_payment_date ?? '')
  const [source, setSource] = useState(record.expected_payment_date_source ?? '')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [baseVersion, setBaseVersion] = useState(record.version)
  const flight = useRef(false)
  useUnsavedChanges(editing && (date !== (record.expected_payment_date ?? '') || source !== (record.expected_payment_date_source ?? '')))
  if (!record.late_payment) return null
  const value = record.late_payment
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (flight.current || locked || uncertain) return
    try { if (date) parseAustralianDate(australianDateInput(date)); if (!!date !== !!source.trim()) throw new Error('Provide the expected payment date and its evidence source together.') }
    catch (cause) { setError((cause as Error).message); return }
    flight.current = true; setBusy(true); setError('')
    try { const saved = await patchCase(record.id, { expected_version: baseVersion, expected_payment_date: date || null, expected_payment_date_source: source.trim() || null }); onRecord(saved); setEditing(false) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Save outcome unavailable.'); setUncertain(true) }
    finally { flight.current = false; setBusy(false) }
  }
  const quiet = ['not_late', 'not_applicable', 'paid_on_time', 'paid'].includes(value.state) && !editing
  if (quiet) return <section className="card okrow" aria-label="Delayed payment follow-up" role="status"><span className="ok" aria-hidden="true"><Icon name="check" size={16} /></span><strong>{labels[value.state]}</strong>{!record.archived && !record.deprecated && <button type="button" className="link go" disabled={locked} onClick={() => { setDate(record.expected_payment_date ?? ''); setSource(record.expected_payment_date_source ?? ''); setBaseVersion(record.version); setEditing(true) }}>Edit expected payment date evidence</button>}</section>
  const facts: [string, string][] = [
    ['Evidenced expected payment date', value.expected_payment_date ? formatDate(value.expected_payment_date) : ''],
    ['Date source', value.expected_payment_date_source ?? ''],
    ['Elapsed delay', value.elapsed_days === null ? '' : `${value.elapsed_days} Sydney calendar days`],
    ['Follow-up threshold', value.follow_up_after_days === null ? '' : `${value.follow_up_after_days} Sydney calendar days`],
    ['Responsible person', `${record.current_action?.responsible_display_name ?? record.owner_display_name ?? ''}${record.owner_needs_assignment ? ' · Needs assignment' : ''}`.trim()],
    ['Next action', record.current_action?.description ?? ''],
  ]
  return <section className="surface phase2-panel" aria-label="Delayed payment follow-up"><div className="row"><h2>Delayed payment follow-up</h2><HelpPopover title="About delayed-payment follow-up">Separate from payroll submission cutoff risk. Receipt, import and task dates are not payment due-date evidence. Historical lateness remains after payment.</HelpPopover></div>
    <strong>{labels[value.state]}</strong>
    {facts.some(([, text]) => text) && <dl className="phase2-facts">{facts.filter(([, text]) => text).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{['Date source', 'Next action'].includes(label) ? <NoteContent value={text} format="markdown" caseId={record.id} /> : text}</dd></div>)}</dl>}
    {!editing && !record.archived && !record.deprecated && <button className="button" disabled={locked} onClick={() => { setDate(record.expected_payment_date ?? ''); setSource(record.expected_payment_date_source ?? ''); setBaseVersion(record.version); setEditing(true) }}>Edit expected payment date evidence</button>}
    {editing && <form aria-label="Expected payment date evidence" onSubmit={save}><fieldset disabled={locked || busy || uncertain}>
      <label className="field">Expected payment date (DD/MM/YYYY)<AustralianDateInput value={date} onChange={setDate} /></label><NoteField label="Payment date evidence source" caseId={record.id} value={source} onChange={setSource} disabled={locked || busy || uncertain} />
      <button className="button primary">Save expected payment date evidence</button><button className="button" type="button" onClick={() => setEditing(false)}>Cancel</button>
    </fieldset></form>}{error && <p role="alert">{error}</p>}{uncertain && <p>Your entries are retained. <a href={window.location.href}>Reload the Case to verify the result before another write</a>.</p>}
  </section>
}
