import EvidencePreview from './EvidencePreview.tsx'
import { useEffect, useId, useRef, useState } from 'react'
import { listEvidence, uploadEvidence, type EvidenceFile } from '../api/evidence.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import { formatDateTimeSeconds } from './display.tsx'
import HelpPopover from './HelpPopover.tsx'
import './evidence.css'

const limit = 10 * 1024 * 1024
const selectionLimit = 10
const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`
const accepted = (file: File) => ['application/pdf', 'image/png', 'image/jpeg'].includes(file.type) || !file.type && /\.(pdf|png|jpe?g)$/i.test(file.name)

export default function EvidencePicker({ caseId, value, onChange, disabled = false, onBusyChange }: { caseId: number; value: string[]; onChange: (ids: string[]) => void; disabled?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const id = useId()
  const [files, setFiles] = useState<EvidenceFile[]>([])
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState('')
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const latestSelection = useRef(value)
  const uploadController = useRef<AbortController | null>(null)
  const selectedIds = [...new Set(value)]
  latestSelection.current = selectedIds
  const uploadDisabled = disabled || loading || uploading || uncertain || selectedIds.length >= selectionLimit
  const busyCallback = useRef(onBusyChange)
  busyCallback.current = onBusyChange
  useEffect(() => { busyCallback.current?.(uploading || uncertain); return () => busyCallback.current?.(false) }, [uploading, uncertain])
  useEffect(() => () => uploadController.current?.abort(), [])
  useEffect(() => { if (uploadDisabled) { dragDepth.current = 0; setDragging(false) } }, [uploadDisabled])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    listEvidence(caseId, controller.signal).then(rows => { if (!controller.signal.aborted) { setFiles(rows); setUncertain(false); setError('') } })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Evidence could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [caseId, attempt])
  const select = (fileId: string, selected: boolean) => {
    if (disabled || uploading) return
    const current = latestSelection.current
    if (selected && !current.includes(fileId) && current.length >= selectionLimit) return
    const next = selected ? [...new Set([...current, fileId])] : current.filter(existing => existing !== fileId)
    latestSelection.current = next
    onChange(next)
  }
  const upload = async (incoming: File[]) => {
    if (uploadDisabled || uploadController.current || !incoming.length) return
    if (latestSelection.current.length + incoming.length > selectionLimit) { setError('Attach up to 10 files to one resolution. Deselect an existing file before adding more.'); return }
    const invalid = incoming.find(file => !accepted(file) || file.size > limit || file.size === 0)
    if (invalid) { setError(`“${invalid.name}” must be a non-empty PDF, PNG or JPEG up to 10 MB.`); return }
    setUploading(true); setError(''); setStatus('Uploading evidence…')
    const controller = new AbortController()
    uploadController.current = controller
    try {
      for (const file of incoming) {
        const result = await uploadEvidence(caseId, file, controller.signal)
        if (controller.signal.aborted) return
        setFiles(rows => [result, ...rows.filter(row => row.id !== result.id)])
        const next = [...new Set([...latestSelection.current, result.id])]
        latestSelection.current = next
        onChange(next)
      }
      setStatus(`${incoming.length} ${incoming.length === 1 ? 'file' : 'files'} uploaded and selected.`)
    } catch (cause) {
      if (controller.signal.aborted) return
      const outcomeUnknown = cause instanceof NetworkError || cause instanceof ApiError && cause.status >= 500
      setUncertain(outcomeUnknown)
      setError(outcomeUnknown ? 'The upload outcome is uncertain. Refresh evidence and check for your file before uploading again.' : cause instanceof Error ? cause.message : 'The file could not be uploaded.')
      setStatus('')
    } finally {
      if (uploadController.current === controller) uploadController.current = null
      if (!controller.signal.aborted) setUploading(false)
    }
  }
  return <section className="evidence-picker" aria-label="Supporting files">
    <div className="evidence-heading"><strong>Supporting files</strong><button type="button" className="link" disabled={uploading} onClick={() => setAttempt(number => number + 1)}>Refresh evidence</button></div>
    <div className={`evidence-drop${dragging ? ' is-dragging' : ''}`} role="group" aria-label="Evidence upload drop zone" aria-disabled={uploadDisabled}
      onDragEnter={event => {
        event.preventDefault()
        if (uploadDisabled || !Array.from(event.dataTransfer.types).includes('Files')) return
        dragDepth.current += 1
        setDragging(true)
      }}
      onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = uploadDisabled || !Array.from(event.dataTransfer.types).includes('Files') ? 'none' : 'copy' }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false) }}
      onDrop={event => { event.preventDefault(); dragDepth.current = 0; setDragging(false); void upload(Array.from(event.dataTransfer.files)) }}>
      <label className={`button evidence-upload${uploadDisabled ? ' is-disabled' : ''}`} htmlFor={id}>Upload files<input id={id} type="file" aria-label="Upload evidence files" accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" multiple disabled={uploadDisabled} onChange={event => { const selected = Array.from(event.target.files ?? []); event.target.value = ''; void upload(selected) }} /></label>
      <span className="field-label"><HelpPopover title="Evidence file requirements" triggerLabel="About evidence files"><p>PDF, PNG or JPEG · 10 MB each · up to 10 files</p></HelpPopover></span>
      {dragging && <span>Drop to upload and select files</span>}
    </div>
    {status && <p className="evidence-status" role="status">{status}</p>}
    {error && <p className="evidence-error" role="alert">{error}</p>}
    {loading ? <p className="evidence-status" role="status">Loading existing evidence…</p> : files.length > 0 && <ul className="evidence-options" aria-label="Available evidence files">{files.map(file => <EvidenceItem key={file.id} caseId={caseId} file={file} selection={{ selected: selectedIds.includes(file.id), disabled: disabled || uploading || selectedIds.length >= selectionLimit && !selectedIds.includes(file.id), onChange: checked => select(file.id, checked) }} />)}</ul>}
    {selectedIds.length > 0 && <p className="evidence-status">{selectedIds.length} selected · included with this resolution</p>}
  </section>
}

export function EvidenceItem({ caseId, file, selection }: { caseId: number; file: EvidenceFile; selection?: { selected: boolean; disabled: boolean; onChange: (selected: boolean) => void } }) {
  const id = useId()
  return <li className={`evidence-file${selection?.selected ? ' is-selected' : ''}`}><div className="evidence-file-row">
    {selection && <input id={`${id}-select`} className="evidence-file-select" type="checkbox" aria-labelledby={`${id}-name`} checked={selection.selected} disabled={selection.disabled} onChange={event => selection.onChange(event.target.checked)} />}
    <span className="evidence-file-kind" aria-hidden="true">{file.media_type === 'application/pdf' ? 'PDF' : 'IMG'}</span>
    <div className="evidence-file-name">{selection ? <label htmlFor={`${id}-select`}><strong id={`${id}-name`}>{file.filename}</strong></label> : <strong id={`${id}-name`}>{file.filename}</strong>}<span>v{file.version} · {size(file.size_bytes)} · {formatDateTimeSeconds(file.uploaded_at)}</span></div>
    <div className="evidence-file-actions"><EvidencePreview key={`${caseId}:${file.id}`} caseId={caseId} id={file.id} name={file.filename} />{selection?.selected && <button type="button" className="link" disabled={selection.disabled} aria-label={`Remove ${file.filename} from resolution`} onClick={() => selection.onChange(false)}>Remove</button>}</div>
    </div></li>
}

export function EvidenceList({ caseId, ids }: { caseId: number; ids: string[] }) {
  const [files, setFiles] = useState<EvidenceFile[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const key = ids.join(',')
  useEffect(() => {
    const controller = new AbortController()
    setFiles(null); setError('')
    if (key) listEvidence(caseId, controller.signal).then(rows => { if (!controller.signal.aborted) { setFiles(rows.filter(file => key.split(',').includes(file.id))); if (key.split(',').some(id => !rows.some(file => file.id === id))) setError('Some attached evidence is unavailable. Refresh before making a decision.') } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Evidence is unavailable.') })
    return () => controller.abort()
  }, [caseId, key, attempt])
  if (!ids.length) return null
  return <div className="evidence-attached" aria-label="Attached evidence">{error && <p role="alert">{error} <button type="button" className="link" onClick={() => setAttempt(number => number + 1)}>Retry evidence</button></p>}{files === null && !error && <p className="evidence-status">Loading attached evidence…</p>}<ul>{files?.map(file => <EvidenceItem key={file.id} caseId={caseId} file={file} />)}</ul></div>
}
