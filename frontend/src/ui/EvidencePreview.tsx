import { useEffect, useState } from 'react'
import { evidencePreview } from '../api/evidence.ts'

/** Page images are scoped to the Case/session and released when the reader leaves. */
export default function EvidencePreview({ caseId, id, name, initiallyOpen = false }: { caseId: number; id: string; name: string; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<{ url: string; pages: number; page: number } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    setResult(null); setError('')
    if (!open) return
    const controller = new AbortController()
    let url = ''
    evidencePreview(caseId, id, page, controller.signal).then(({ blob, pages }) => {
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setResult({ url, pages, page })
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The private preview could not be loaded.')
    })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [caseId, id, open, page, attempt])
  return <span className="case-evidence-preview">
    <button type="button" className="link" aria-label={`${open ? 'Hide preview' : 'Preview'}: ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide preview' : 'Preview'}</button>
    {open && (error ? <span role="alert">{error} <button type="button" className="link" onClick={() => setAttempt(n => n + 1)}>Retry preview</button></span>
      : result?.page === page ? <span className="case-evidence-reader">
        <button type="button" className={`md-image-button ${wide ? 'is-wide' : ''}`} aria-label={`${wide ? 'Shrink' : 'Enlarge'} ${name}`} onClick={() => setWide(!wide)}><img className="evidence-image" src={result.url} alt={`${name}, page ${page} of ${result.pages}`} /></button>
        {result.pages > 1 && <span className="md-pager"><button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous page</button><span>Page {page} of {result.pages}</span><button type="button" disabled={page === result.pages} onClick={() => setPage(page + 1)}>Next page</button></span>}
      </span> : <span role="status">Opening {name}, page {page}…</span>)}
  </span>
}
