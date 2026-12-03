import { markdownText } from './Markdown.tsx'
import { useEffect, useState } from 'react'
import { getCaseBlockers, type Blocker } from '../api/caseDetails.ts'
import ReviewTimeline, { reviewTimestamp } from '../ui/ReviewTimeline.tsx'
import { NoteContent } from '../ui/RichNote.tsx'

const titles: Record<string, string> = { pending_review: 'Review requested by', approved: 'Approved by', changes_requested: 'Changes requested by', resolved: 'Resolved by' }
export default function BlockerReviewHistory({ caseId, version }: { caseId: number; version: number }) {
  const [rows, setRows] = useState<Blocker[]>([])
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    getCaseBlockers(caseId, controller.signal).then(result => { if (!controller.signal.aborted) setRows(result.filter(item => item.resolution_entries?.length || item.is_resolved)) }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Resolution history is unavailable.') })
    return () => controller.abort()
  }, [caseId, version, attempt])
  if (!rows.length && !error) return null
  return <section className="resolution-history" aria-label="Resolution review history"><h3>Resolution review history</h3>{error && <p role="alert">{error} <button type="button" className="link" onClick={() => setAttempt(number => number + 1)}>Retry resolution history</button></p>}{rows.map(item => <section key={item.id} aria-label={`Resolution: ${markdownText(item.description)}`}><h4>{markdownText(item.description)}</h4>{item.resolution_entries?.length ? <ReviewTimeline caseId={caseId} entries={item.resolution_entries.map((entry, index, entries) => ({ id: entry.id, state: entry.status, actor: entry.actor_name ?? 'Team member', at: entry.created_at, title: titles[entry.status] ?? 'Recorded by', note: entry.note, noteFormat: entry.note_format, evidenceReference: entry.evidence_reference, evidenceIds: entry.evidence_ids, historical: ['approved', 'resolved'].includes(entry.status) && index !== entries.length - 1, context: entry.review_of_id ? 'Reviewed the submitted explanation and attached evidence.' : undefined }))} /> : <div className="resolution-context"><strong>Earlier resolution</strong>{item.resolved_at && <p>{reviewTimestamp(item.resolved_at)}</p>}{item.resolution_note && <NoteContent value={item.resolution_note} />}<p>This record predates the independent review workflow.</p></div>}</section>)}</section>
}
