import { markdownText } from './Markdown.tsx'
import { useEffect, useState, type FormEvent } from 'react'
import { request } from '../api/http.ts'
import type { ArchivedCaseList } from '../api/workspace.ts'
import { formatDateTimeSeconds } from '../ui/display.tsx'
import { caseDetailPath } from './routes.ts'
import { archiveFacts, type HistoryMode } from './archiveView.ts'
import Icon from '../ui/Icon.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import '../phase2/phase2.css'
import './workspace-history.css'

// Phase 3 serves the Archive list at /api/cases/archived and keeps the Phase 2 path as an alias; switch when that package is on main.
const ARCHIVED_LIST = '/api/cases/deprecated'

export default function WorkspaceHistory({ mode, revision }: { mode: HistoryMode; revision: number }) {
  const initial = new URLSearchParams(window.location.search)
  const [query, setQuery] = useState(() => ({ q: initial.get('q') ?? '', from: initial.get('paid_from') ?? '', to: initial.get('paid_to') ?? '' }))
  const [draft, setDraft] = useState(query)
  const [offset, setOffset] = useState(() => { const value = Number(initial.get('offset') ?? 0); return Number.isSafeInteger(value) && value >= 0 ? value : 0 })
  const [page, setPage] = useState<ArchivedCaseList | null>(null)
  const [error, setError] = useState('')
  const [formError, setFormError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ limit: '20', offset: String(offset) })
    if (query.q.trim()) params.set('q', query.q.trim())
    if (mode === 'completed') { if (query.from) params.set('paid_from', query.from); if (query.to) params.set('paid_to', query.to) }
    const location = new URLSearchParams(params); location.delete('limit'); location.set('view', 'workspace'); location.set('history', mode)
    window.history.replaceState(null, '', `/?${location}`)
    setPage(null); setError('')
    request<ArchivedCaseList>('GET', `${mode === 'archived' ? ARCHIVED_LIST : '/api/cases/completed'}?${params}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setPage(value) }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'History could not be loaded.') })
    return () => controller.abort()
  }, [mode, query, offset, attempt, revision])
  function apply(event: FormEvent) {
    event.preventDefault()
    if (mode === 'completed' && draft.from && draft.to && draft.from > draft.to) { setFormError('End date must be on or after start date. The applied results have not changed.'); return }
    setFormError(''); setQuery({ ...draft }); setOffset(0)
  }
  const returnTo = `/?${new URLSearchParams({ view: 'workspace', history: mode, q: query.q, ...(mode === 'completed' ? { paid_from: query.from, paid_to: query.to } : {}), offset: String(offset) })}`
  return <section className={`workspace-history is-${mode}`} aria-label={mode === 'completed' ? 'Completed Case history' : 'Archived Cases'}>
    <header className="history-heading">
      <div className="history-heading-copy"><h2>{mode === 'completed' ? 'Completed history' : 'Archived'}</h2>
        <span>{mode === 'completed' ? 'Paid and Reconciled Cases' : 'Retained Cases, ready to restore'}</span>
      </div>
      <HelpPopover title={mode === 'completed' ? 'About paid dates' : 'About archived Cases'}>
        {mode === 'completed' ? 'Marked paid is when the Case entered the Paid stage. The date filters include both selected dates on the Sydney calendar. Payment evidence is available inside each Case.' : 'Archived does not mean completed. Records and deadlines are retained; a Supervisor must restore the Case before editing.'}
      </HelpPopover>
      {page && <span className="history-result-count" role="status">{page.total} {page.total === 1 ? 'Case' : 'Cases'}</span>}
    </header>
    <form onSubmit={apply} className="history-filters">
      <label className="field history-search">Search retained cases<span className="history-search-input"><Icon name="search" size={16} /><input type="search" value={draft.q} maxLength={200} placeholder="Search cases or Payment IDs" onChange={event => setDraft({ ...draft, q: event.target.value })} /></span></label>
      {mode === 'completed' && <><label className="field">Paid from<input type="date" value={draft.from} onChange={event => setDraft({ ...draft, from: event.target.value })} /></label><label className="field">Paid to<input type="date" value={draft.to} onChange={event => setDraft({ ...draft, to: event.target.value })} /></label></>}
      <button className="button primary" aria-label="Apply history filters">Apply filters</button>
    </form>
    {formError && <p role="alert">{formError}</p>}
    {error && <p role="alert">{error} <button className="button" onClick={() => setAttempt(n => n + 1)}>Retry history list</button></p>}
    {!page && !error && <p role="status">Loading retained cases…</p>}
    {page && <>
      {!page.items.length ? <div className="history-empty"><Icon name="history" size={24} /><h3>No matching records</h3><p>{mode === 'completed' ? 'Adjust the dates or search.' : 'Adjust the search to find an archived Case.'}</p></div>
        : <div className="history-table-wrap"><table className="history-table" role="table">
          <caption className="sr-only">{mode === 'completed' ? 'Completed Cases' : 'Archived Cases'}: Case, Payment ID, current stage, owner and recorded dates.</caption>
          <colgroup><col className="history-col-case" /><col className="history-col-payment" /><col className="history-col-stage" /><col className="history-col-owner" /><col className="history-col-date" />{mode === 'archived' && <><col className="history-col-actor" /><col className="history-col-reason" /></>}<col className="history-col-action" /></colgroup>
          <thead><tr><th scope="col">Case</th><th scope="col">Payment ID</th><th scope="col">{mode === 'archived' ? 'Stage at archive' : 'Current stage'}</th><th scope="col">Owner</th><th scope="col">{mode === 'completed' ? 'Marked paid' : 'Archived at'}</th>{mode === 'archived' && <><th scope="col">Archived by</th><th scope="col">Reason</th></>}<th scope="col">Action</th></tr></thead>
          <tbody>{page.items.map(record => {
            const archive = archiveFacts(record)
            const date = mode === 'completed' ? record.paid_at : archive.at
            const href = `${caseDetailPath(record.id)}?return=${encodeURIComponent(returnTo)}`
            return <tr key={record.id}>
              <th scope="row" data-label="Case" className="history-case"><a className="history-case-title" href={href}>{record.subject}</a><span className="history-case-number">#{record.id}</span></th>
              <td data-label="Payment ID" className="history-payment-id">{record.payment_id}</td>
              <td data-label={mode === 'archived' ? 'Stage at archive' : 'Current stage'}><span className={`history-stage ${record.stage === 'Reconciled' ? 'is-reconciled' : record.stage === 'Paid' ? 'is-paid' : ''}`}>{record.stage}</span>{archive.late && <span className="history-warning" role="note"><span className="wl-warning-emoji" aria-hidden="true">⚠️</span>{archive.late}</span>}</td>
              <td data-label="Owner">{record.owner_display_name ?? 'Unknown owner'}{mode === 'archived' && archive.needsAssignment && <span className="history-warning" role="note"><span className="wl-warning-emoji" aria-hidden="true">⚠️</span>Needs assignment</span>}</td>
              <td data-label={mode === 'completed' ? 'Marked paid' : 'Archived at'} className="history-date">{date ? <time dateTime={date}>{formatDateTimeSeconds(date)}</time> : <span className="history-missing">Date not recorded</span>}</td>
              {mode === 'archived' && <><td data-label="Archived by">{archive.by ?? <span className="history-missing">Not recorded</span>}</td><td data-label="Reason" className="history-reason">{archive.reason ? markdownText(archive.reason) : <span className="history-missing">Reason not recorded</span>}</td></>}
              <td data-label="Action" className="history-action"><a className="button" href={href} aria-label={`Open Case #${record.id}`}>Open case<Icon name="arrow" size={14} /></a></td>
            </tr>
          })}</tbody>
        </table></div>}
      {(offset > 0 || offset + page.items.length < page.total) && <nav aria-label="History pagination" className="phase2-actions"><button className="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous</button><span>Page {Math.floor(offset / 20) + 1}</span><button className="button" disabled={offset + page.items.length >= page.total} onClick={() => setOffset(offset + 20)}>Next</button></nav>}
    </>}
  </section>
}
