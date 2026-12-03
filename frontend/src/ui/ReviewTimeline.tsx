import { formatTimestamp } from '../dateTime.ts'
import { EvidenceList } from './EvidencePicker.tsx'
import { NoteContent, safeNoteLink, type NoteFormat } from './RichNote.tsx'
import './review-timeline.css'

export type ReviewTimelineEntry = { id: string; state: string; actor: string; at: string; title: string; note: string; noteFormat?: NoteFormat; evidenceReference?: string; evidenceIds?: string[]; context?: string; historical?: boolean }
export function reviewTimestamp(value: string) {
  return formatTimestamp(value)
}
export default function ReviewTimeline({ caseId, entries, className = '' }: { caseId: number; entries: ReviewTimelineEntry[]; className?: string }) {
  return <ol className={`review-timeline ${className}`}>{entries.map(entry => <li key={entry.id} className={`review-event is-${entry.state}${entry.historical ? ' is-historical' : ''}`}>
    <span className="review-avatar" aria-hidden="true">{entry.actor.split(/\s+/).filter(Boolean).map(name => name[0]).slice(0, 2).join('').toUpperCase()}</span>
    <article className="review-event-card"><header><div><strong>{entry.title} <span className="review-actor">{entry.actor}</span></strong>{entry.historical && <span className="review-state-label">Historical</span>}</div><time dateTime={entry.at}>{reviewTimestamp(entry.at)}</time></header>
      <div className="review-event-body"><NoteContent value={entry.note} format={entry.noteFormat} />
        {entry.evidenceReference && <p className="review-evidence-reference"><strong>Reference: </strong>{safeNoteLink(entry.evidenceReference) ? <a href={safeNoteLink(entry.evidenceReference)} target="_blank" rel="noopener noreferrer">{entry.evidenceReference}</a> : entry.evidenceReference}</p>}
        {entry.evidenceIds && <EvidenceList caseId={caseId} ids={entry.evidenceIds} />}
        {entry.context && <p className="review-event-context">{entry.context}</p>}
      </div>
    </article>
  </li>)}</ol>
}
