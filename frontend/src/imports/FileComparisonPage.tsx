import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { compareFiles, comparisonCsv, comparisonRows, FILE_FIELDS, FILE_LABELS, inspectComparisonFile, type AmountScope, type FileComparison, type FileComparisonInput, type FileField, type FileInspection, type FileRow, type FileStatus, type ManualGroup, type ReviewedFile } from '../api/fileComparison.ts'
import { useReviewScope } from '../reconciliation/useReconciliation.ts'
import ImportSourcesNav from './ImportSourcesNav.tsx'
import './file-comparison.css'

type Source = { file: FileInspection; mappings: Partial<Record<FileField, number>>[]; edits: Record<string, FileRow['values']>; excluded: Record<string, string>; currency: string; basis: string; amountScope: AmountScope; rowScopes: Record<string, AmountScope>; reviewed: boolean }
const STATUS: Record<FileStatus, string> = { difference: 'Differences', ambiguous: 'Ambiguous identifiers', missing_actual: 'No actual counterpart', unexpected_actual: 'No expected counterpart', needs_review: 'Needs review', matched: 'Matched' }
const blankSource = (file: FileInspection): Source => ({ file, mappings: file.tables.map(t => t.suggested_mapping), edits: {}, excluded: {}, currency: '', basis: '', amountScope: 'unconfirmed', rowScopes: {}, reviewed: false })
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'The comparison could not be completed.'

export function mappedRows(source: Source): FileRow[] {
  return source.file.tables.flatMap((table, index) => table.rows.filter(row => !(row.id in source.excluded)).map(row => ({ id: row.id, location: row.location,
    values: { ...Object.fromEntries(FILE_FIELDS.map(field => [field, source.mappings[index][field] == null ? '' : row.cells[source.mappings[index][field]!] ?? ''])),
      ...(source.mappings[index].currency == null && source.currency ? { currency: source.currency } : {}),
      ...(source.mappings[index].amount_basis == null && source.basis ? { amount_basis: source.basis } : {}), ...source.edits[row.id] } })))
}
const scopeOptions = <><option value="unconfirmed">Unconfirmed</option><option value="payment">Individual payment</option><option value="summary">Summary total</option></>
const reviewedFile = (source: Source, actual: boolean): ReviewedFile => ({ file_name: source.file.file_name, sha256: source.file.sha256, reviewed: true,
  rows: mappedRows(source).map(row => actual ? { ...row, amount_scope: source.rowScopes[row.id] ?? source.amountScope } : row) })
const rowLabel = (row: FileRow) => {
  const identifiers = [row.values.payment_id, row.values.reference].filter(Boolean).join(' / ')
  return `${row.file_name ? row.file_name + ' · ' : ''}${row.location} · ${identifiers || row.values.name || 'No identifier'} · ${row.values.amount || '?'} ${row.values.currency || ''}`
}
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringRecord = (value: unknown) => isObject(value) && Object.values(value).every(item => typeof item === 'string')
const isSource = (value: unknown): value is Source => {
  if (!isObject(value) || !isObject(value.file) || !Array.isArray(value.file.tables) || !Array.isArray(value.mappings)) return false
  const file = value.file
  return typeof file.file_name === 'string' && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256)
    && value.mappings.length === (file.tables as unknown[]).length && value.mappings.every(isObject)
    && (file.tables as unknown[]).every(table => isObject(table) && Array.isArray(table.headers) && Array.isArray(table.rows)
      && (table.rows as unknown[]).every(row => isObject(row) && typeof row.id === 'string' && typeof row.location === 'string' && Array.isArray(row.cells)))
    && isObject(value.edits) && Object.values(value.edits).every(isStringRecord) && isStringRecord(value.excluded) && isStringRecord(value.rowScopes)
    && typeof value.currency === 'string' && typeof value.basis === 'string' && ['payment', 'summary', 'unconfirmed'].includes(value.amountScope as string)
    && typeof value.reviewed === 'boolean'
}
type SavedReview = { expected: Source[]; actual: Source[]; keys: ('payment_id' | 'reference')[]; matchMode: 'any_unique' | 'all'; groups: ManualGroup[] }
/** Read an exported review. Only the reviewed sources and choices are restored; results are recalculated. */
export function parseSavedReview(text: string): SavedReview | null {
  let data: unknown
  try { data = JSON.parse(text) } catch { return null }
  if (!isObject(data) || data.version !== 2 || !isObject(data.input)) return null
  const sources = (slots: unknown) => Array.isArray(slots) && slots.length >= 1 && slots.length <= 5 && slots.every(slot => isObject(slot) && isSource(slot.source))
    ? slots.map(slot => (slot as { source: Source }).source) : null
  const expected = sources(data.expected), actual = sources(data.actual), input = data.input
  const keys = input.match_fields, groups = input.manual_groups
  if (!expected || !actual || !Array.isArray(keys) || !keys.every(key => key === 'payment_id' || key === 'reference') || new Set(keys).size !== keys.length) return null
  if (!['any_unique', 'all', undefined].includes(input.match_mode as string | undefined)) return null
  if (!Array.isArray(groups) || !groups.every(group => isObject(group) && typeof group.reason === 'string' && [group.expected_ids, group.actual_ids].every(ids => Array.isArray(ids) && ids.every(id => typeof id === 'string')))) return null
  return { expected, actual, keys: keys as SavedReview['keys'], matchMode: (input.match_mode as SavedReview['matchMode'] | undefined) ?? 'all', groups: groups as ManualGroup[] }
}
const download = (name: string, content: string, type: string) => {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a'); link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function SourcePanel({ side, source, onChange, busy, number = 1 }: { side: 'Expected' | 'Actual'; number?: number; source: Source | null; onChange: (value: Source | null) => void; busy: boolean }) {
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [page, setPage] = useState(0)
  const [originalPdf, setOriginalPdf] = useState('')
  const originalUrl = useRef('')
  const reviewSummary = useRef<HTMLElement>(null)
  const uploadRequest = useRef<AbortController | null>(null)
  useEffect(() => () => { uploadRequest.current?.abort(); if (originalUrl.current) URL.revokeObjectURL(originalUrl.current) }, [])
  const update = (next: Source) => onChange({ ...next, reviewed: false })
  async function upload(file?: File) {
    if (!file || busy) return
    uploadRequest.current?.abort()
    const controller = new AbortController(); uploadRequest.current = controller
    if (originalUrl.current) URL.revokeObjectURL(originalUrl.current)
    originalUrl.current = ''; setOriginalPdf('')
    onChange(null); setLoading(true); setError(''); setPage(0)
    try { const value = await inspectComparisonFile(file, controller.signal); if (!controller.signal.aborted) { onChange(blankSource(value)); if (file.name.toLowerCase().endsWith('.pdf') && typeof URL.createObjectURL === 'function') { originalUrl.current = URL.createObjectURL(new Blob([file], { type: 'application/pdf' })); setOriginalPdf(originalUrl.current) } } }
    catch (cause) { if (!controller.signal.aborted) setError(errorText(cause)) }
    finally { if (!controller.signal.aborted) setLoading(false) }
  }
  const allRows = source?.file.tables.flatMap((table, index) => table.rows.map(row => ({ ...row, table: index }))) ?? []
  const mapped = new Map(source ? mappedRows({ ...source, excluded: {} }).map(row => [row.id, row]) : [])
  const incompleteExclusions = source && Object.values(source.excluded).some(reason => !reason.trim())
  const missingLocation = allRows.some(row => row.id.startsWith('manual-') && !source?.excluded[row.id] && (!row.location.trim() || row.location.startsWith('Manual transcription')))
  function addRow() {
    if (!source || allRows.length >= 500) return
    const id = `manual-${crypto.randomUUID()}`
    const table = { name: 'Manually transcribed rows', headers: FILE_FIELDS.map(f => FILE_LABELS[f]), suggested_mapping: Object.fromEntries(FILE_FIELDS.map((f, i) => [f, i])), rows: [{ id, location: 'Manual transcription — enter source page/row', cells: FILE_FIELDS.map(() => ''), issues: ['Check every value against the source.'] }] }
    update({ ...source, file: { ...source.file, tables: [...source.file.tables, table] }, mappings: [...source.mappings, table.suggested_mapping] }); setPage(Math.floor(allRows.length / 20))
  }
  return <section className="file-source" aria-label={`${side} file${number > 1 ? ` ${number}` : ''}`}>
    <h3>{side} file {number}</h3>
    <p>{side === 'Expected' ? 'Upload the expected payment amounts from CView or your checked tracker.' : 'Upload records of payments made, such as a payroll export or digital PDF.'}</p>
    <div className="file-drop" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (event.dataTransfer.files.length > 1) setError('Choose one file for this side.'); else void upload(event.dataTransfer.files[0]) }}>
      <label>{source ? `Replace ${side.toLowerCase()} file` : `Choose ${side.toLowerCase()} file`}<input type="file" accept=".csv,.xlsx,.pdf" disabled={busy || loading} onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }} /></label>
      <span>or drop a CSV, Excel (.xlsx) or PDF here · up to 1 MiB / 500 rows</span>
    </div>
    {loading && <p role="status">Reading {side.toLowerCase()} file…</p>}{error && <p role="alert">{error}</p>}
    {source && <details className="file-review-section" open={!source.reviewed}><summary ref={reviewSummary}>{source.reviewed ? 'Reviewed' : 'Review mapping and rows'} · {source.file.file_name}</summary><fieldset disabled={busy} className="file-source-content">
      <legend>{source.file.file_name}</legend><p>{allRows.length} extracted / entered rows · {allRows.length - Object.keys(source.excluded).length} included · {Object.keys(source.excluded).length} excluded</p>
      {originalPdf && <a className="button" href={originalPdf} target="_blank" rel="noopener noreferrer">Open original PDF</a>}
      {source.file.warnings.length > 0 && <ul className="file-warning">{source.file.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}
      {source.file.page_text.map((text, i) => <details key={i}><summary>PDF page {i + 1} — extracted text</summary><pre className="file-page-text">{text || 'No embedded text. Transcribe this page manually or use a checked spreadsheet export.'}</pre></details>)}
      <div className="file-mapping"><label>Currency when there is no mapped currency column<select value={source.currency} onChange={event => update({ ...source, currency: event.target.value })}><option value="">Choose after checking the source</option>{['AUD', 'NZD', 'USD', 'GBP', 'EUR'].map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Amount basis when there is no mapped basis column<select value={source.basis} onChange={event => update({ ...source, basis: event.target.value })}><option value="">Choose after checking the source</option><option value="above_ea">Above EA only</option><option value="base_ea">Base EA only</option><option value="total_pay">Total pay</option></select></label></div>
      {side === 'Actual' && <div className="file-mapping"><label>Amounts in this file<select value={source.amountScope} onChange={event => update({ ...source, amountScope: event.target.value as AmountScope })}>{scopeOptions}</select></label><p>Choose individual payment when each included amount is traceable to one payment. For a mixed export, override individual rows below. Summary totals and unconfirmed amounts stay in review.</p></div>}
      {source.file.tables.map((table, i) => <details key={i} open={source.file.tables.length === 1} className="file-map-table"><summary>Map columns · {table.name} · {table.rows.length} rows</summary>
        <div className="file-mapping">{FILE_FIELDS.map(field => <label key={field}>{FILE_LABELS[field]}<select aria-label={`${side} ${table.name} ${FILE_LABELS[field]} column`} value={source.mappings[i][field] ?? ''} onChange={event => { const mappings = source.mappings.map((mapping, index) => index === i ? { ...mapping, [field]: event.target.value === '' ? undefined : Number(event.target.value) } : mapping); const edits = { ...source.edits }; for (const row of table.rows) { if (edits[row.id]) { edits[row.id] = { ...edits[row.id] }; delete edits[row.id][field] } } update({ ...source, mappings, edits }) }}><option value="">Not in this table</option>{table.headers.map((header, index) => <option key={index} value={index}>{index + 1}. {header || '(no heading)'}</option>)}</select></label>)}</div>
      </details>)}
      <h3>Review extracted rows</h3><p>Check amounts, identifiers and coverage against the original. Edit incorrect values; exclude headings or totals with a reason.</p>
      {allRows.slice(page * 20, (page + 1) * 20).map(row => <details key={row.id} className={`file-review-row${row.id in source.excluded ? ' is-excluded' : ''}`}><summary>{rowLabel(mapped.get(row.id)!)}{row.id in source.excluded ? ' · Excluded' : ''}</summary>
        {row.issues.length > 0 && <ul>{row.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
        <p className="file-original">Original values: {row.cells.join(' | ') || '(manually entered)'}</p>
        {row.id.startsWith('manual-') && <label>Source page / row<input maxLength={200} placeholder="e.g. PDF page 2, payment row 4" value={row.location.startsWith('Manual transcription') ? '' : row.location} onChange={event => update({ ...source, file: { ...source.file, tables: source.file.tables.map(table => ({ ...table, rows: table.rows.map(item => item.id === row.id ? { ...item, location: event.target.value || 'Manual transcription — enter source page/row' } : item) })) } })} /></label>}
        <label><input type="checkbox" checked={row.id in source.excluded} onChange={event => { const excluded = { ...source.excluded }; if (event.target.checked) excluded[row.id] = ''; else delete excluded[row.id]; update({ ...source, excluded }) }} />Exclude this row</label>
        {side === 'Actual' && !(row.id in source.excluded) && <label>Amount scope for {row.location}<select value={source.rowScopes[row.id] ?? ''} onChange={event => {
          const rowScopes = { ...source.rowScopes }
          if (event.target.value) rowScopes[row.id] = event.target.value as AmountScope
          else delete rowScopes[row.id]
          update({ ...source, rowScopes })
        }}><option value="">Use file setting</option>{scopeOptions}</select></label>}
        {row.id in source.excluded ? <label>Reason for excluding {row.location}<input maxLength={500} value={source.excluded[row.id]} onChange={event => update({ ...source, excluded: { ...source.excluded, [row.id]: event.target.value } })} /></label> : <div className="file-mapping">{FILE_FIELDS.map(field => <label key={field}>{FILE_LABELS[field]}<input aria-label={`${side} ${row.location} ${FILE_LABELS[field]}`} maxLength={500} value={mapped.get(row.id)?.values[field] ?? ''} onChange={event => update({ ...source, edits: { ...source.edits, [row.id]: { ...source.edits[row.id], [field]: event.target.value } } })} /></label>)}</div>}
      </details>)}
      {allRows.length > 20 && <nav aria-label={`${side} rows`} className="file-actions"><button type="button" className="button" disabled={page === 0} onClick={() => setPage(n => n - 1)}>Previous rows</button><span>{page * 20 + 1}–{Math.min((page + 1) * 20, allRows.length)} of {allRows.length}</span><button type="button" className="button" disabled={(page + 1) * 20 >= allRows.length} onClick={() => setPage(n => n + 1)}>Next rows</button></nav>}
      <button type="button" className="button" disabled={allRows.length >= 500} onClick={addRow}>Add a row from the source</button>
      <label className="file-reviewed"><input type="checkbox" checked={source.reviewed} disabled={!!incompleteExclusions || missingLocation || mappedRows(source).length === 0} onChange={event => { onChange({ ...source, reviewed: event.target.checked }); if (event.target.checked) requestAnimationFrame(() => reviewSummary.current?.focus()) }} />I checked all pages / sheets, column mappings, included rows, exclusions and the amount basis against the {side.toLowerCase()} source.</label>
      {incompleteExclusions && <p role="alert">Enter a reason for every excluded row before confirming.</p>}
      {missingLocation && <p role="alert">Enter the source page / row for every manually transcribed record.</p>}
    </fieldset></details>}
  </section>
}

export default function FileComparisonPage() {
  const scope = useReviewScope()
  return <ComparisonWorkspace key={scope} />
}

type SourceSlot = { id: string; source: Source | null }

function ComparisonWorkspace() {
  const [expected, setExpected] = useState<SourceSlot[]>([{ id: 'expected-first', source: null }]), [actual, setActual] = useState<SourceSlot[]>([{ id: 'actual-first', source: null }])
  const [keys, setKeys] = useState<('payment_id' | 'reference')[]>(['payment_id', 'reference'])
  const [matchMode, setMatchMode] = useState<'any_unique' | 'all'>('any_unique')
  const [groups, setGroups] = useState<ManualGroup[]>([]), [left, setLeft] = useState<string[]>([]), [right, setRight] = useState<string[]>([]), [reason, setReason] = useState('')
  const [result, setResult] = useState<{ value: FileComparison; input: FileComparisonInput } | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [filter, setFilter] = useState('exceptions'), [query, setQuery] = useState(''), [shown, setShown] = useState(25)
  const controller = useRef<AbortController | null>(null)
  const [restored, setRestored] = useState<{ name: string; pending: boolean } | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const hasSources = expected.some(slot => slot.source !== null) || actual.some(slot => slot.source !== null)
  useLayoutEffect(() => {
    if (!hasSources) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasSources])
  const invalidate = () => { controller.current?.abort(); setResult(null); setError(''); setBusy(false) }
  const updateSources = (side: 'expected' | 'actual', update: (slots: SourceSlot[]) => SourceSlot[]) => { invalidate(); (side === 'expected' ? setExpected : setActual)(update); setGroups([]); setLeft([]); setRight([]) }
  const changeSource = (side: 'expected' | 'actual', id: string, value: Source | null) => updateSources(side, slots => slots.map(slot => slot.id === id ? { ...slot, source: value } : slot))
  const reviewedFiles = (slots: SourceSlot[], actualSide: boolean) => slots.flatMap(slot => slot.source ? [reviewedFile(slot.source, actualSide)] : [])
  const expectedFiles = reviewedFiles(expected, false), actualFiles = reviewedFiles(actual, true)
  const expectedRows = comparisonRows(expectedFiles), actualRows = comparisonRows(actualFiles)
  const duplicateFiles = [expected, actual].some(slots => { const hashes = slots.flatMap(slot => slot.source ? [slot.source.file.sha256] : []); return new Set(hashes).size !== hashes.length })
  const overLimit = expectedRows.length > 500 || actualRows.length > 500
  const ready = [...expected, ...actual].every(slot => slot.source?.reviewed && mappedRows(slot.source).length > 0) && !duplicateFiles && !overLimit
  async function run(nextGroups = groups) {
    if (!ready || !expected || !actual || busy) return
    const abort = new AbortController(); controller.current = abort
    const input: FileComparisonInput = { expected: expectedFiles, actual: actualFiles, match_fields: keys, match_mode: matchMode, manual_groups: nextGroups }
    setBusy(true); setError(''); setResult(null)
    try { const value = await compareFiles(input, abort.signal); if (!abort.signal.aborted) { setResult({ value, input }); setShown(25) } }
    catch (cause) { if (!abort.signal.aborted) setError(errorText(cause)) }
    finally { if (!abort.signal.aborted) setBusy(false) }
  }
  // A reopened review is compared again by the server once its sources are in place.
  useEffect(() => { if (restored?.pending && ready && !busy) { setRestored({ ...restored, pending: false }); void run() } })
  async function reopen(file?: File) {
    if (!file || busy) return
    const saved = parseSavedReview(await file.text())
    if (!saved) { setError('This file is not a saved comparison review from EA Tracker.'); return }
    invalidate()
    const slots = (sources: Source[], side: string) => sources.map(source => ({ id: `${side}-${crypto.randomUUID()}`, source }))
    setExpected(slots(saved.expected, 'expected')); setActual(slots(saved.actual, 'actual'))
    setKeys(saved.keys); setMatchMode(saved.matchMode); setGroups(saved.groups); setLeft([]); setRight([]); setReason('')
    setRestored({ name: file.name, pending: true })
  }
  const attentionCount = result ? result.value.rows.length - result.value.summary.matched : 0
  const search = query.trim().toLowerCase()
  const sourceLabels = (ids: string[], rows: FileRow[]) => ids.map(id => rowLabel(rows.find(row => row.id === id)!)).join('; ')
  const rows = result?.value.rows.filter(row => (filter === 'all' || filter === 'exceptions' && row.status !== 'matched' || row.status === filter) && (!search || [sourceLabels(row.expected_ids, expectedRows), sourceLabels(row.actual_ids, actualRows), ...Object.values(row.fields).flatMap(field => [...field.expected, ...field.actual]), ...row.reasons].join(' ').toLowerCase().includes(search))) ?? []
  return <div className="page file-comparison-page">
    <header><span className="workspace-eyebrow">Operations</span><h1>Compare source files</h1><p>Find corresponding records, compare expected and actual values, and investigate exceptions together.</p></header>
    <ImportSourcesNav current="compare" />
    <div className="file-session-note"><p>Comparisons stay in this tab. Use <strong>Export review details</strong> to keep one and <strong>Open saved review</strong> to continue it later. File matches do not record a payment or complete a Case.</p>
      <label className="button file-reopen">Open saved review<input type="file" accept="application/json,.json" className="sr-only" disabled={busy} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void reopen(file) }} /></label>
      {restored && <p role="status">Reopened {restored.name}. Reviewed rows, corrections and manual groups were restored{ready ? ' and compared again' : ''}; the original files were not read again.</p>}
    </div>
    <div className="file-sources">{(['expected', 'actual'] as const).map(side => {
      const slots = side === 'expected' ? expected : actual, title = side === 'expected' ? 'Expected' : 'Actual'
      return <section key={side} className="file-source-group" aria-label={`${title} sources`}>
        <h2>{side === 'expected' ? '1. Expected payments' : '2. Actual payments'}</h2>
        <p>{slots.length} of 5 files · {side === 'expected' ? expectedRows.length : actualRows.length} of 500 included rows</p>
        {slots.map((slot, index) => <div key={slot.id} className="file-source-slot">
          {slots.length > 1 && <button className="button file-remove" disabled={busy} onClick={() => updateSources(side, items => items.filter(item => item.id !== slot.id))}>Remove {side} file {index + 1}</button>}
          <SourcePanel side={title} number={index + 1} source={slot.source} onChange={value => changeSource(side, slot.id, value)} busy={busy} />
        </div>)}
        <button className="button" disabled={busy || slots.length >= 5} onClick={() => updateSources(side, items => [...items, { id: crypto.randomUUID(), source: null }])}>Add another {side} file</button>
      </section>
    })}</div>
    <section className="file-results" aria-label="File comparison">
      <h2>3. Match and compare</h2><p>A unique Payment ID or payment reference can link the two records. Conflicting or repeated identifiers stay for review.</p>
      <details className="file-matching-options"><summary>Matching options</summary><label>Identifier rule<select value={matchMode} disabled={busy} onChange={event => { invalidate(); setMatchMode(event.target.value as typeof matchMode) }}><option value="any_unique">Use any unique selected identifier</option><option value="all">Require all selected identifiers together</option></select></label>
      <div className="file-actions">{(['payment_id', 'reference'] as const).map(field => <label key={field}><input type="checkbox" checked={keys.includes(field)} disabled={busy} onChange={event => { invalidate(); setKeys(event.target.checked ? [...keys, field] : keys.filter(key => key !== field)) }} />{FILE_LABELS[field]}</label>)}</div></details><div className="file-actions"><button className="button primary" disabled={!ready || busy} onClick={() => void run()}>{busy ? 'Comparing…' : 'Compare reviewed files'}</button></div>
      {!ready && <p>Upload and confirm the review of every file to compare. Remove any unused file slots.</p>}{duplicateFiles && <p role="alert">The same source file is included twice on one side. Remove the duplicate file before comparing.</p>}{overLimit && <p role="alert">Include at most 500 rows across all files on each side.</p>}{keys.length === 0 && <p>No automatic pairing selected. Use manual groups below.</p>}{error && <p role="alert">{error}</p>}
      {ready && <details className="file-manual"><summary>Pair rows manually / compare a group</summary><p>Select one or more rows from the expected and actual files and explain their relationship. Grouped totals still require review of instalments or individual allocations.</p>
        <div className="file-manual-selects">{(['Expected', 'Actual'] as const).map(side => { const selected = side === 'Expected' ? left : right, options = side === 'Expected' ? expectedRows : actualRows; const used = new Set(groups.flatMap(group => side === 'Expected' ? group.expected_ids : group.actual_ids)); return <label key={side}>{side} rows<select multiple size={7} disabled={busy} value={selected} onChange={event => (side === 'Expected' ? setLeft : setRight)([...event.target.selectedOptions].map(option => option.value))}>{options.filter(row => !used.has(row.id)).map(row => <option key={row.id} value={row.id}>{rowLabel(row)}</option>)}</select></label> })}</div>
        <label>Why these rows belong together<textarea maxLength={1000} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></label><button className="button" disabled={busy || !left.length || !right.length || !reason.trim()} onClick={() => { const next = [...groups, { expected_ids: left, actual_ids: right, reason: reason.trim() }]; setGroups(next); setLeft([]); setRight([]); setReason(''); void run(next) }}>Apply group and compare</button>
        {groups.map((group, i) => <p key={i}>{group.expected_ids.length} expected ↔ {group.actual_ids.length} actual · {group.reason} <button className="button" disabled={busy} onClick={() => { invalidate(); setGroups(groups.filter((_, index) => i !== index)) }}>Remove group {i + 1}</button></p>)}
      </details>}
      {result && <>
        <div className="file-result-heading"><p role="status">Compared {result.value.expected_count} expected rows and {result.value.actual_count} actual rows. {result.value.summary.matched} matched; {attentionCount} {attentionCount === 1 ? 'result needs' : 'results need'} attention.</p><div className="file-actions"><button className="button" onClick={() => download('payment-file-comparison.csv', comparisonCsv(result.value, result.input), 'text/csv;charset=utf-8')}>Export CSV report</button><button className="button" onClick={() => download('payment-file-comparison-review.json', JSON.stringify({ version: 2, expected, actual, ...result }, null, 2), 'application/json')}>Export review details</button></div></div>
        <div className="file-actions"><label>Show<select value={filter} onChange={event => { setFilter(event.target.value); setShown(25) }}><option value="exceptions">Exceptions only</option><option value="all">All results ({result.value.rows.length})</option>{Object.entries(STATUS).map(([key, label]) => <option key={key} value={key}>{label} ({result.value.summary[key as FileStatus]})</option>)}</select></label><label>Search results<input type="search" value={query} onChange={event => { setQuery(event.target.value); setShown(25) }} /></label></div>
        {rows.length === 0 && <p>No results in this view.</p>}
        <ol className="file-result-list">{rows.slice(0, shown).map(row => <li key={row.id} className={`file-result is-${row.status}`}><div className="file-result-title"><strong>{STATUS[row.status]}</strong><span>{row.method === 'manual' ? 'Manual group' : row.method === 'identifier' ? 'Unique identifier' : 'Unpaired row'}</span></div>
          <dl className="file-result-values"><div><dt>Expected sources</dt><dd>{sourceLabels(row.expected_ids, expectedRows) || 'No counterpart'}</dd><dd>{row.expected_amount ?? 'Unknown amount'}</dd></div><div><dt>Actual sources</dt><dd>{sourceLabels(row.actual_ids, actualRows) || 'No counterpart'}</dd><dd>{row.actual_amount ?? 'Unknown amount'}</dd></div><div><dt>Actual − expected</dt><dd>{row.difference == null ? 'Not comparable' : `${row.difference} ${row.currency ?? ''}`.trim()}</dd></div></dl>
          <ul>{row.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>{row.reason && <p>Pairing reason: {row.reason}</p>}
          {Object.keys(row.fields).length > 0 && <details><summary>Compared fields</summary><dl className="file-field-diffs">{Object.entries(row.fields).map(([field, values]) => <div key={field}><dt>{FILE_LABELS[field as FileField]}</dt><dd>Expected: {values.expected.join(' | ') || 'Missing'}</dd><dd>Actual: {values.actual.join(' | ') || 'Missing'}</dd></div>)}</dl></details>}
        </li>)}</ol>{rows.length > shown && <button className="button" onClick={() => setShown(n => n + 25)}>Show 25 more</button>}
      </>}
    </section>
  </div>
}
