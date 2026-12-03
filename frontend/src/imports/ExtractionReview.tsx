import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState } from 'react'
import { emailPreviewUrl, getExtraction, previewCandidates, type Extraction, type ExtractionCandidate } from '../api/emailIntake.ts'
import { FIELD_LABELS, IMPORT_FIELDS, type ImportField } from '../api/imports.ts'
import { PAYMENT_FIELDS, paymentPreviewUrl, previewPaymentEmail } from '../api/paymentIntake.ts'
import { ambiguousFields, caseDraft, KIND_LABELS, locationText, matchText, paymentDraft, previewBlocker, reviewedValues, routeOf } from './candidateReview.ts'
import SourceContextFields, { contextProblem, emptyContext, toSourceContext, type ContextDraft } from './SourceContextFields.tsx'
import '../phase2/phase2.css'

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'The request could not be completed.'

function Candidate({ messageId, extraction, candidate }: { messageId: string; extraction: Extraction; candidate: ExtractionCandidate }) {
  const route = routeOf(candidate)
  const [values, setValues] = useState<Record<string, string>>(() => route === 'payment' ? paymentDraft(candidate) : caseDraft(candidate))
  const [context, setContext] = useState<ContextDraft>(emptyContext)
  const [confirmedKind, setConfirmedKind] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const ambiguous = ambiguousFields(candidate)
  const fields: readonly (readonly [string, string])[] = route === 'payment' ? PAYMENT_FIELDS : IMPORT_FIELDS.map((field: ImportField) => [field, FIELD_LABELS[field]] as const)
  const reviewed = reviewedValues(values)
  const blocker = previewBlocker(route, confirmedKind, note, reviewed) ?? (route === 'payment' ? contextProblem(context) : null)

  async function submit() {
    if (inFlight.current || blocker) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      const base = { source_sha256: extraction.source_sha256, extraction_version: extraction.extraction_version, review_note: note.trim() }
      if (route === 'case') {
        const saved = await previewCandidates(messageId, { ...base, rows: [{ candidate_id: candidate.id, classification: 'expected_request', values: reviewed }] })
        window.location.assign(emailPreviewUrl(messageId, saved.batch.id))
      } else {
        const saved = await previewPaymentEmail(messageId, toSourceContext(context), { ...base, rows: [{ candidate_id: candidate.id, values: reviewed }] })
        window.location.assign(paymentPreviewUrl(saved.id))
      }
    } catch (cause) { setError(errorText(cause)) }
    finally { inFlight.current = false; setBusy(false) }
  }

  return <li className="surface phase2-panel" aria-label={`Candidate ${candidate.id}`}>
    <h3>{KIND_LABELS[candidate.classification]}</h3>
    <p>{candidate.classification_reason}</p>
    {candidate.issues.map((issue, index) => <p key={index} role="note">{issue}</p>)}
    <p>{matchText(candidate)}</p>
    {candidate.matches.map(match => <p key={match.case_id}><a href={`/cases/${match.case_id}`}>{match.payment_id} · {match.subject}</a>{match.evidence.length > 0 && ` — ${match.evidence.join('; ')}`}{match.conflicts.length > 0 && <span role="note"> Conflicts: {match.conflicts.join('; ')}</span>}</p>)}
    <details><summary>Extracted fields and their source</summary>
      <dl className="phase2-facts">{Object.entries(candidate.fields).map(([name, list]) => <div key={name}><dt>{name.replace(/_/g, ' ')}{ambiguous.includes(name) ? ' (more than one value found)' : ''}</dt>{list.map((field, index) => <dd key={index}>{field.suggested ?? 'No suggestion'}{field.alternatives.length > 0 && ` · also: ${field.alternatives.join(', ')}`} — {locationText(field)}: “{field.source.snippet}”{field.issues.map((issue, n) => <em key={n}> {issue}</em>)}</dd>)}</div>)}</dl>
    </details>
    {route === 'none' ? <p>{previewBlocker(route, false, '', {})}</p> : <form onSubmit={event => { event.preventDefault(); void submit() }} aria-label={`Review ${candidate.id}`}>
      <fieldset disabled={busy}>
        {ambiguous.length > 0 && <p role="note">Choose the right value for: {ambiguous.map(name => name.replace(/_/g, ' ')).join(', ')}.</p>}
        <div className="email-field-grid">{fields.map(([field, label]) => <label className="field" key={field}>{label}{field === 'description' ? <textarea value={values[field] ?? ''} onChange={event => setValues({ ...values, [field]: event.target.value })} /> : <input value={values[field] ?? ''} onChange={event => setValues({ ...values, [field]: event.target.value })} />}</label>)}</div>
        {route === 'payment' && <SourceContextFields draft={context} onChange={setContext} />}
        <label className="field"><input type="checkbox" checked={confirmedKind} onChange={event => setConfirmedKind(event.target.checked)} /> {route === 'case' ? 'This is an expected payment request' : 'This is actual payment evidence'}</label>
        <NoteField label="Classification and correction note" value={note} onChange={setNote} maxLength={1800} disabled={busy} />
        <button className="button primary">{busy ? 'Preparing preview…' : route === 'case' ? 'Preview as Case import' : 'Preview as payment evidence'}</button>
        {blocker && <span role="note"> {blocker}</span>}
      </fieldset>
    </form>}
    {error && <p role="alert">{error}</p>}
  </li>
}

/** Extraction from a retained email: suggestions to review, never confirmed values. */
export default function ExtractionReview({ id }: { id: string }) {
  const [extraction, setExtraction] = useState<Extraction | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const abort = new AbortController(); setError('')
    getExtraction(id, abort.signal).then(value => { if (!abort.signal.aborted) setExtraction(value) }).catch(cause => { if (!abort.signal.aborted) setError(errorText(cause)) })
    return () => abort.abort()
  }, [id, attempt])
  return <section className="surface phase2-panel" aria-label="Extracted candidates"><h2>Extracted candidates</h2>
    <p>Verify extracted values against the original email before confirming.</p>
    {error && <p role="alert">{error} <button className="button" onClick={() => setAttempt(n => n + 1)}>Retry extraction</button></p>}
    {!extraction && !error && <p role="status">Reading the email…</p>}
    {extraction && <>
      {extraction.issues.map((issue, index) => <p key={index} role="note">{issue}</p>)}
      {!extraction.candidates.length && <p>No candidates were found. Use the manual review above.</p>}
      <ul>{extraction.candidates.map(candidate => <Candidate key={candidate.id} messageId={id} extraction={extraction} candidate={candidate} />)}</ul>
    </>}
  </section>
}
