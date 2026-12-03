import { useId, useLayoutEffect, useRef, useState } from 'react'
import CommentEditor from '../cases/CommentEditor.tsx'
import ResponsiveDialog from './ResponsiveDialog.tsx'
import Icon from './Icon.tsx'
import '../cases/comments.css'
import './note-field.css'

/** One note editor for every Case stage. Closing retains the controlled draft; it never submits the owning action. */
export default function NoteField({ label, title = label, value, onChange, required = false, disabled = false, error, maxLength = 1000, caseId, placeholder = 'Add the details a colleague needs.', className = '' }: {
  label: string; title?: string; value: string; onChange: (value: string) => void
  required?: boolean; disabled?: boolean; error?: string; maxLength?: number; caseId?: number; placeholder?: string; className?: string
}) {
  const [open, setOpen] = useState(false)
  const [editorError, setEditorError] = useState('')
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const validity = useRef<HTMLTextAreaElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const hasNote = !!value.trim()
  const lengthError = value.length > maxLength ? `Keep this note within ${maxLength.toLocaleString()} characters, including formatting.` : ''
  const issue = error || lengthError || editorError
  useLayoutEffect(() => {
    // The editor is portalled out of the form. Keep native required/length checks on the owning form.
    validity.current?.setCustomValidity(lengthError || (required && !hasNote ? 'Add a note before continuing.' : ''))
  }, [lengthError, required, hasNote])
  const update = (next: string) => { setEditorError(''); onChange(next) }
  return <div className={`note-field ${className}`} data-note-label={label}>
    <button ref={trigger} className="note-field-trigger" type="button" aria-haspopup="dialog" aria-label={`${hasNote ? 'Edit' : 'Add'} ${title}`} aria-invalid={!!issue || undefined} aria-describedby={issue ? `${id}-error` : undefined} disabled={disabled} onClick={() => setOpen(true)}>
      <Icon name="comment" size={17} /><span><strong>{title}{required && <span aria-label="required"> *</span>}</strong><small>{hasNote ? 'Note added' : required ? 'Required' : 'Optional'}</small></span><span className="note-field-action">{hasNote ? 'Edit' : 'Add'}</span>
    </button>
    <textarea ref={validity} className="note-field-validity" tabIndex={-1} aria-hidden="true" value={value} required={required} disabled={disabled} onChange={() => {}} onInvalid={event => {
      event.preventDefault()
      if (event.currentTarget.form?.querySelector('input:invalid,textarea:invalid,select:invalid') === event.currentTarget) {
        setOpen(true)
        requestAnimationFrame(() => editor.current?.focus())
      }
    }} />
    {issue && <small id={`${id}-error`} className="field-error" role="alert">{issue}</small>}
    <ResponsiveDialog open={open} title={title} onClose={() => setOpen(false)} returnFocus={trigger.current} wide footer={<><span className="note-dialog-status">Included when you save this step.</span><button type="button" className="button primary" disabled={!!lengthError} onClick={() => setOpen(false)}>Done</button></>}>
      <CommentEditor caseId={caseId} label={label} value={value} onChange={update} textareaRef={editor} placeholder={placeholder} invalid={!!issue} describedBy={issue ? `${id}-${open ? 'dialog-' : ''}error` : undefined} disabled={disabled} required={required} maxLength={maxLength} rows={7} onError={setEditorError} />
      <div className="note-dialog-count"><span id={`${id}-dialog-error`} role={issue && open ? 'alert' : undefined}>{open ? issue : ''}</span><span>{value.length.toLocaleString()} / {maxLength.toLocaleString()}</span></div>
    </ResponsiveDialog>
  </div>
}
