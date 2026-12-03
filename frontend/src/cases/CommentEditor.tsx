import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type RefObject } from 'react'
import { DOCUMENT_ACCEPT, DOCUMENT_MAX_BYTES, isAcceptedFile } from '../api/documents.ts'
import { uploadEvidence } from '../api/evidence.ts'
import { ApiError } from '../api/http.ts'
import Icon, { type IconName } from '../ui/Icon.tsx'
import Markdown from './Markdown.tsx'
import { evidenceRef } from './markdown.ts'

export type AttachmentSupport = 'checking' | 'available' | 'unavailable'

type Format = { icon: IconName; label: string; keys?: string; apply: (text: string, start: number, end: number) => { text: string; start: number; end: number } }

const wrap = (before: string, after: string, placeholder: string): Format['apply'] => (text, start, end) => {
  const selected = text.slice(start, end) || placeholder
  return { text: text.slice(0, start) + before + selected + after + text.slice(end), start: start + before.length, end: start + before.length + selected.length }
}
const prefixLines = (prefix: (index: number) => string): Format['apply'] => (text, start, end) => {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const block = text.slice(lineStart, end) || ''
  const lines = block.split('\n').map((line, index) => prefix(index) + line)
  const joined = lines.join('\n')
  const lead = lineStart > 0 && text[lineStart - 1] !== '\n' ? '\n' : ''
  return { text: text.slice(0, lineStart) + lead + joined + text.slice(end), start: lineStart + lead.length, end: lineStart + lead.length + joined.length }
}
const FORMATS: Format[] = [
  { icon: 'bold', label: 'Bold', keys: 'b', apply: wrap('**', '**', 'bold text') },
  { icon: 'italic', label: 'Italic', keys: 'i', apply: wrap('_', '_', 'italic text') },
  { icon: 'code', label: 'Code', keys: 'e', apply: wrap('`', '`', 'code') },
  { icon: 'link', label: 'Link', keys: 'k', apply: (text, start, end) => {
    const label = text.slice(start, end) || 'link text'
    const insert = `[${label}](https://)`
    return { text: text.slice(0, start) + insert + text.slice(end), start: start + label.length + 3, end: start + label.length + 11 }
  } },
  { icon: 'quote', label: 'Quote', apply: prefixLines(() => '> ') },
  { icon: 'list', label: 'Bulleted list', apply: prefixLines(() => '- ') },
  { icon: 'list-ordered', label: 'Numbered list', apply: prefixLines(index => `${index + 1}. `) },
  { icon: 'tasklist', label: 'Task list', apply: prefixLines(() => '- [ ] ') },
]
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** A GitHub-style comment field: Write / Preview, a formatting toolbar, and file attachments. */
export default function CommentEditor({ caseId, value, onChange, label, id, textareaRef, placeholder, invalid, describedBy, attachments, onUploading = () => {}, onError = () => {}, rows = 4, maxLength = 4000, disabled = false, required = false }: {
  caseId?: number; value: string; onChange: (value: string) => void; label: string; id?: string
  textareaRef?: RefObject<HTMLTextAreaElement | null>; placeholder?: string; invalid?: boolean; describedBy?: string
  attachments?: AttachmentSupport; onUploading?: (count: number) => void; onError?: (message: string) => void; rows?: number; maxLength?: number; disabled?: boolean; required?: boolean
}) {
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  const [dragging, setDragging] = useState(false)
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const area = textareaRef ?? ownRef
  const fileInput = useRef<HTMLInputElement>(null)
  const latest = useRef(value)
  latest.current = value
  const uploads = useRef(0)
  const counter = useRef(0)
  // A multi-file upload can finish and start the next file before React renders.
  // Keep the working text current so a later placeholder never overwrites a saved reference.
  function publishAttachmentText(text: string) { latest.current = text; onChange(text) }

  function format(item: Format) {
    const element = area.current
    if (!element || disabled) return
    const result = item.apply(latest.current, element.selectionStart, element.selectionEnd)
    if (result.text.length > maxLength) { onError(`Keep this note within ${maxLength.toLocaleString()} characters, including formatting.`); return }
    onChange(result.text)
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(result.start, result.end) })
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return
    const item = FORMATS.find(candidate => candidate.keys === event.key.toLowerCase())
    if (item) { event.preventDefault(); format(item) }
  }

  async function attach(files: File[]) {
    if (!files.length || disabled || !caseId) return
    if (attachments !== 'available') { onError('Attachments are unavailable. Refresh and check your access.'); return }
    let first = true
    for (const file of files) {
      if (!isAcceptedFile(file)) { onError(`${file.name}: attach a PDF, PNG or JPEG file.`); continue }
      if (file.size > DOCUMENT_MAX_BYTES) { onError(`${file.name} is larger than 10 MB.`); continue }
      const image = /^image\//.test(file.type) || /\.(png|jpe?g)$/i.test(file.name)
      const name = file.name.replace(/[[\]]/g, '')
      const marker = `${image ? '!' : ''}[Uploading ${name} (${++counter.current})…]()`
      const element = area.current
      const at = first && element ? element.selectionStart : latest.current.length
      first = false
      const text = latest.current
      const spacer = at > 0 && text[at - 1] !== '\n' ? '\n' : ''
      publishAttachmentText(text.slice(0, at) + spacer + marker + '\n' + text.slice(at))
      uploads.current += 1; onUploading(uploads.current)
      try {
        const saved = await uploadEvidence(caseId, file)
        publishAttachmentText(latest.current.replace(marker, `${image ? '!' : ''}[${name}](${evidenceRef(saved.id)})`))
      } catch (cause) {
        publishAttachmentText(latest.current.replace(`${marker}\n`, '').replace(marker, ''))
        onError(cause instanceof ApiError && cause.status === 404 ? 'This Case is no longer available for attachments. Refresh and check your access.'
          : `${name} was not attached. ${cause instanceof Error ? cause.message : ''}`.trim())
      } finally { uploads.current -= 1; onUploading(uploads.current) }
    }
  }
  const fromTransfer = (list: FileList | null) => Array.from(list ?? [])
  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = fromTransfer(event.clipboardData.files)
    if (files.length) { event.preventDefault(); if (attachments) void attach(files) }
  }
  function onDrop(event: DragEvent<HTMLDivElement>) {
    setDragging(false)
    const files = fromTransfer(event.dataTransfer.files)
    if (files.length) { event.preventDefault(); if (attachments) void attach(files) }
  }
  const attachHint = attachments === 'available' ? 'Paste, drop or attach PDF, PNG or JPEG files · up to 10 MiB each. Uploaded files are retained with this Case, even if removed from the comment.' : attachments === 'unavailable' ? 'Attachments could not be loaded. Refresh and check your access.' : ''

  return <div className={`comment-editor ${dragging ? 'is-dragging' : ''}`} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) } }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
    <div className="editor-bar">
      <div className="editor-tabs" role="tablist" aria-label={`${label} mode`}>
        {(['write', 'preview'] as const).map(name => <button key={name} type="button" role="tab" aria-selected={mode === name} className={mode === name ? 'is-active' : ''} onClick={() => setMode(name)}>{name === 'write' ? 'Write' : 'Preview'}</button>)}
      </div>
      {mode === 'write' && <div className="editor-tools" role="toolbar" aria-label="Formatting">
        {FORMATS.map(item => <button key={item.label} type="button" className="editor-tool" disabled={disabled} title={item.keys ? `${item.label} (${isMac ? '⌘' : 'Ctrl+'}${item.keys.toUpperCase()})` : item.label} aria-label={item.label} onClick={() => format(item)}><Icon name={item.icon} size={16} /></button>)}
        {attachments && <><button type="button" className="editor-tool" title={attachments === 'available' ? 'Attach files' : attachHint} aria-label="Attach files" disabled={disabled || attachments !== 'available'} onClick={() => fileInput.current?.click()}><Icon name="paperclip" size={16} /></button>
        <input ref={fileInput} type="file" hidden multiple disabled={disabled} accept={DOCUMENT_ACCEPT} onChange={event => { void attach(fromTransfer(event.target.files)); event.target.value = '' }} /></>}
      </div>}
    </div>
    {mode === 'write'
      ? <textarea ref={area} id={id} aria-label={label} value={value} rows={rows} maxLength={maxLength} disabled={disabled} aria-required={required} placeholder={placeholder} aria-invalid={invalid} aria-describedby={describedBy}
          onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
      : <div className="editor-preview" role="tabpanel" aria-label={`${label} preview`}>{value.trim() ? <Markdown source={value} caseId={caseId} /> : <p className="editor-empty">Nothing to preview.</p>}</div>}
    <p className="editor-hint"><span>Markdown supported</span>{attachHint && <span>{attachHint}</span>}</p>
  </div>
}
