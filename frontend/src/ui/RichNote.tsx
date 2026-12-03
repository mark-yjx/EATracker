import NoteField from './NoteField.tsx'
import Markdown from '../cases/Markdown.tsx'
import './rich-note.css'

export type NoteFormat = 'plain' | 'markdown'
export const safeNoteLink = (value: string) => {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : '' } catch { return '' }
}

/** Notes remain text in the audit record. Raw HTML is never rendered. */
export function NoteContent({ value, format = 'plain', caseId }: { value: string; format?: NoteFormat; caseId?: number }) {
  return <div className="note-content">{format === 'markdown' ? <Markdown source={value} caseId={caseId} /> : <p className="note-plain">{value}</p>}</div>
}

/** Existing rich-note callers use the same dialog and editor as all other Case notes. */
export default function RichNote({ compact: _compact, required = true, maxLength = 2000, ...props }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; error?: string; maxLength?: number; required?: boolean; compact?: boolean; caseId?: number
}) {
  return <NoteField {...props} required={required} maxLength={maxLength} />
}
