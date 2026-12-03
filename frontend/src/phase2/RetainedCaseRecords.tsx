import { NoteContent } from '../ui/RichNote.tsx'
import { useEffect, useState } from 'react'
import { listCalculations, moneyText, type Calculation } from '../api/calculations.ts'
import { listEvidence, type EvidenceFile } from '../api/evidence.ts'
import { getCaseBlockers, type Blocker } from '../api/caseDetails.ts'
import { EvidenceItem } from '../ui/EvidencePicker.tsx'
import { formatDateTimeSeconds } from '../ui/display.tsx'

/** Read routes only. A failed source stays visible as an error, never as an empty audit record. */
export default function RetainedCaseRecords({ caseId }: { caseId: number }) {
  const [files, setFiles] = useState<EvidenceFile[] | null>(null)
  const [calculations, setCalculations] = useState<Calculation[] | null>(null)
  const [blockers, setBlockers] = useState<Blocker[] | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setErrors([]); setFiles(null); setCalculations(null); setBlockers(null)
    const failed = (label: string) => (cause: unknown) => { if (!controller.signal.aborted) setErrors(rows => [...rows, `${label}: ${cause instanceof Error ? cause.message : 'Could not load records.'}`]) }
    listEvidence(caseId, controller.signal).then(rows => { if (!controller.signal.aborted) setFiles(rows) }).catch(failed('Evidence'))
    listCalculations(caseId, controller.signal).then(rows => { if (!controller.signal.aborted) setCalculations(rows) }).catch(failed('Calculations'))
    getCaseBlockers(caseId, controller.signal).then(rows => { if (!controller.signal.aborted) setBlockers(rows) }).catch(failed('Blockers'))
    return () => controller.abort()
  }, [caseId, attempt])
  return <section className="surface phase2-panel" aria-label="Retained Case records">
    <h2>Retained records</h2>
    {errors.map(error => <p key={error} role="alert">{error}</p>)}
    {errors.length > 0 && <button className="button" onClick={() => setAttempt(n => n + 1)}>Retry retained records</button>}
    <h3>Evidence</h3>
    {files === null ? <p>Loading evidence…</p> : files.length ? <ul className="evidence-files">{files.map(file => <EvidenceItem key={file.id} caseId={caseId} file={file} />)}</ul> : <p>No evidence files recorded.</p>}
    <h3>Saved calculations</h3>
    {calculations?.length === 0 && <p>No calculations recorded.</p>}
    {calculations?.map(result => <details key={result.id}><summary>Result {result.calculation_version} · {formatDateTimeSeconds(result.calculated_at)}</summary>
      <dl className="phase2-facts"><div><dt>Agreed amount</dt><dd>{moneyText(result.amounts.agreed_amount)}</dd></div><div><dt>Base EA</dt><dd>{moneyText(result.amounts.base_ea)}</dd></div><div><dt>Above EA</dt><dd>{moneyText(result.amounts.above_ea)}</dd></div><div><dt>Recorded rule</dt><dd>{result.rule?.version ?? 'Not recorded'}</dd></div><div><dt>Recorded hours / rate</dt><dd>{result.inputs.approved_hours ?? 'Not recorded'} / {result.inputs.agreed_rate ?? 'Not recorded'}</dd></div></dl>
      <p>{result.formula.expression}</p><ul>{result.validation.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
    </details>)}
    <h3>Blocker history</h3>
    {blockers?.length === 0 && <p>No blockers recorded.</p>}
    <ul>{blockers?.map(blocker => <li key={blocker.id}><NoteContent value={blocker.description} format="markdown" caseId={caseId} /> · {blocker.resolution_status ?? (blocker.is_resolved ? 'Resolved' : 'Open')}<NoteContent value={blocker.resolution_note ?? ''} format={blocker.note_format} caseId={caseId} />{blocker.resolution_entries?.map(entry => <div key={entry.id}>{formatDateTimeSeconds(entry.created_at)} · {entry.actor_name ?? entry.actor_user_id} · {entry.status}<NoteContent value={entry.note} format={entry.note_format} caseId={caseId} /></div>)}</li>)}</ul>
  </section>
}
