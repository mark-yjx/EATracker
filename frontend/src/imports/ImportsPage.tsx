import EmailIntakePage from './EmailIntakePage.tsx'
import PaymentEvidencePage from './PaymentEvidencePage.tsx'
import FileComparisonPage from './FileComparisonPage.tsx'
import ImportSourcesNav, { currentImportTask } from './ImportSourcesNav.tsx'
import ImportGuide from './ImportGuide.tsx'
import { emailUrl } from '../api/emailIntake.ts'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  FIELD_LABELS, IMPORT_FIELDS, MAX_RECORDS, confirmImport, getImport, guidanceFor, previewImport,
  type ConflictGroup, type Guidance, type ImportBatch, type ImportRow, type Selection,
} from '../api/imports.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import Icon from '../ui/Icon.tsx'
import FieldLabel from '../ui/FieldLabel.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import { formatDateTime, formatDateTimeSeconds } from '../ui/display.tsx'
import { caseDetailPath } from '../cases/routes.ts'
import {
  canConfirm, changesOf, checkFile, chooseInGroup, confirmRequest, differingFields, displayImportValue, initialSelection, isSelected,
  outcomeOf, resultCounts, summarize, toggleRow, unresolvedGroupIds, type RowOutcome,
} from './selection.ts'
import { clearSelection, loadSelection, saveSelection } from './selectionStore.ts'
import './imports.css'
import './import-workspace.css'

const WORKSPACE_HREF = '/?view=workspace'
type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

function Badge({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge ${tone}`}><span className="badge-dot" />{children}</span>
}

function Notice({ tone = 'info', title, children, actions }: { tone?: Exclude<Tone, 'neutral'>; title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className={`notice ${tone}`} role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}>
    {tone === 'warning' || tone === 'danger' ? <span aria-hidden="true">⚠️</span> : <Icon name={tone === 'success' ? 'check' : 'info'} size={16} />}
    <div><strong>{title}</strong>{children && <> <span>{children}</span></>}{actions && <div className="notice-actions">{actions}</div>}</div>
  </div>
}

function setBatchInUrl(id: string | null) {
  const email = new URLSearchParams(window.location.search).get('email')
  const url = id ? `/?view=imports&batch=${encodeURIComponent(id)}${email ? `&email=${encodeURIComponent(email)}` : ''}` : '/?view=imports'
  window.history.replaceState({}, '', url)
}

const statusBadge: Record<ImportRow['status'], { tone: Tone; label: string }> = {
  ready: { tone: 'success', label: 'Ready' },
  choice_required: { tone: 'warning', label: 'Choose one' },
  duplicate: { tone: 'neutral', label: 'Duplicate, skipped' },
  conflict: { tone: 'danger', label: 'Conflicts with an existing case' },
  invalid: { tone: 'danger', label: 'Needs correction' },
}

const outcomeBadge: Record<RowOutcome, { tone: Tone; label: string }> = {
  created: { tone: 'success', label: 'Case created' },
  duplicate: { tone: 'neutral', label: 'Skipped: duplicate' },
  conflict: { tone: 'danger', label: 'Not imported: conflict' },
  invalid: { tone: 'danger', label: 'Not imported: invalid' },
  excluded: { tone: 'neutral', label: 'Left out by you' },
}

/** Long values are shortened in the change list; the full value stays under "All values". */
const clip = (v: string, max = 60) => v.length > max ? `${v.slice(0, max)}…` : v

const readableMatch = (row: ImportRow) => {
  const m = row.matches
  if (!m) return null
  if (m.case_id != null) return {
    text: row.status === 'duplicate'
      ? `Already imported as Case ${m.payment_id ?? m.case_id}. An import never changes an existing Case.`
      : `Case ${m.payment_id ?? m.case_id} already uses this Payment Reference. An import never changes an existing Case.`,
    caseId: m.case_id,
  }
  if (m.row_number != null) return { text: `Same Payment Reference and values as row ${m.row_number} in this file.`, caseId: null }
  return null
}

function Values({ row }: { row: ImportRow }) {
  return <details className="import-values">
    <summary>All values</summary>
    <dl>
      {IMPORT_FIELDS.map(field => {
        const value = displayImportValue(field, row.values[field]), original = row.original[field]
        const differs = (original ?? '') !== (value ?? '')
        return <div key={field}>
          <dt>{FIELD_LABELS[field]}{row.cell_refs[field] ? <span className="import-cell"> · {row.cell_refs[field]}</span> : null}</dt>
          <dd>{value ? value : <span className="subtle">Not provided</span>}{differs && <span className="import-was"> · File value: <code>{clip(original ?? '(empty)', 120)}</code></span>}</dd>
        </div>
      })}
    </dl>
  </details>
}

function RowDetails({ row, highlight = [] }: { row: ImportRow; highlight?: string[] }) {
  const changes = changesOf(row)
  const match = readableMatch(row)
  const errors = Object.entries(row.errors)
  return <>
    <p className="import-title">{row.values.subject || <span className="subtle">No title</span>}</p>
    {row.values.description && <p className="import-description">{row.values.description}</p>}
    {highlight.length > 0 && <ul className="import-differs" aria-label="Values that differ">{highlight.map(f => <li key={f}><strong>{FIELD_LABELS[f as keyof typeof FIELD_LABELS] ?? f}</strong>: {displayImportValue(f, row.values[f]) || 'Not provided'}</li>)}</ul>}
    {errors.length > 0 && <ul className="import-errors" aria-label="Problems to correct">{errors.map(([field, message]) =>
      <li key={field}><strong>{field === 'row' ? 'Row' : FIELD_LABELS[field as keyof typeof FIELD_LABELS] ?? field}</strong>{row.cell_refs[field] ? ` (${row.cell_refs[field]})` : ''}: {message}</li>)}</ul>}
    {match && <p className="import-match">{match.text} {match.caseId !== null && <a href={caseDetailPath(match.caseId)}>Open Case</a>}</p>}
    {row.possible_duplicate?.case_id != null && <p className="import-match is-warning" role="note">Possible duplicate: Case {row.possible_duplicate.payment_id ?? row.possible_duplicate.case_id} has the same SOW Reference and Title. Left unticked; tick it only if this is a different payment. <a href={caseDetailPath(row.possible_duplicate.case_id)}>Open Case</a></p>}
    {changes.length > 0 && <ul className="import-changes" aria-label="Changed automatically">{changes.map(change => {
      const reasons = row.normalizations.filter(n => n.field === change.field).map(n => n.reason)
      return <li key={change.field}><strong>{change.label}</strong>: <code>{clip(change.original) || '(empty)'}</code> becomes <code>{clip(displayImportValue(change.field, change.canonical)) || '(empty)'}</code>{reasons.length > 0 && <span className="subtle"> — {reasons.join(' ')}</span>}</li>
    })}</ul>}
    {row.status !== 'invalid' && <Values row={row} />}
  </>
}

function RowHeading({ row }: { row: ImportRow }) {
  return <span className="import-row-head">
    <span className="import-where">{row.location}</span>
    <span className="mono import-ref">{row.payment_reference ?? 'No reference'}</span>
  </span>
}

function ReadyRow({ row, selected, onToggle }: { row: ImportRow; selected: boolean; onToggle: () => void }) {
  return <li className={`import-row ${selected ? '' : 'is-off'}`}>
    <label className="import-check">
      <input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Create a Case from ${row.location}, ${row.payment_reference ?? ''}`} />
      <RowHeading row={row} />
    </label>
    <div className="import-row-body"><RowDetails row={row} /></div>
    <div className="import-row-state">{selected ? <Badge tone="success">Will be created</Badge> : <Badge>Left out</Badge>}</div>
  </li>
}

function SkippedRow({ row }: { row: ImportRow }) {
  const badge = statusBadge[row.status]
  return <li className="import-row">
    <div className="import-check"><RowHeading row={row} /></div>
    <div className="import-row-body"><RowDetails row={row} /></div>
    <div className="import-row-state"><Badge tone={badge.tone}>{badge.label}</Badge></div>
  </li>
}

function GroupCard({ group, rows, choice, unresolved, onChoose }: {
  group: ConflictGroup; rows: ImportRow[]; choice: string | null | undefined; unresolved: boolean; onChoose: (rowId: string | null) => void
}) {
  const differs = differingFields(rows)
  const name = `group-${group.group_id}`
  return <fieldset className={`import-group ${unresolved ? 'needs-choice' : ''}`} id={name}>
    <legend>
      <span className="mono">{group.payment_reference}</span> appears {rows.length} times with different values
      {unresolved ? <Badge tone="warning">Choose one</Badge> : <Badge tone="success">{choice === null ? 'Left out' : 'Chosen'}</Badge>}
    </legend>
    <p className="subtle">Choose one row or leave all out. To correct values, edit the file and upload it again.</p>
    <ul className="import-group-options">
      {rows.map(row => <li key={row.row_id} className={choice === row.row_id ? 'is-chosen' : ''}>
        <label>
          <input type="radio" name={name} checked={choice === row.row_id} onChange={() => onChoose(row.row_id)} />
          <span className="import-row-head"><span className="import-where">{row.location}</span></span>
        </label>
        <div className="import-row-body"><RowDetails row={row} highlight={differs} /></div>
      </li>)}
      <li className={choice === null ? 'is-chosen' : ''}>
        <label>
          <input type="radio" name={name} checked={choice === null} onChange={() => onChoose(null)} />
          <span>Leave out all rows for <span className="mono">{group.payment_reference}</span></span>
        </label>
      </li>
    </ul>
  </fieldset>
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: Tone }) {
  return <div className={`import-stat ${tone ?? ''}`}><strong>{value}</strong><span>{label}</span></div>
}

function Upload({ busy, problem, initialFile, onPreview }: {
  busy: boolean; problem: Guidance | null; initialFile: File | null; onPreview: (file: File) => void
}) {
  const [file, setFile] = useState<File | null>(initialFile)
  const [fileError, setFileError] = useState(initialFile ? checkFile(initialFile) ?? '' : '')
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  function pick(next: File | null) {
    setFile(next)
    setFileError(next ? checkFile(next) ?? '' : '')
  }
  return <div className="import-upload">
    <section className="surface padded import-upload-card">
      <div className="card-title"><div><span className="import-eyebrow">STEP 1 OF 3</span><h2>Choose your case file</h2><p>Import the payment requests you expect to pay. Review the rows, create Cases, then calculate their expected Above EA amounts.</p></div></div>
      <form onSubmit={event => { event.preventDefault(); if (file && !fileError && !busy) onPreview(file) }} noValidate>
        <div className="import-file">
          <FieldLabel htmlFor="case-import-file" label="Import file" help={<ul className="import-limits">
            <li><strong>{MAX_RECORDS}</strong> records at most (the header row does not count)</li>
            <li><strong>1 MiB</strong> file size at most</li>
            <li><strong>.csv</strong> (UTF-8) or <strong>.xlsx</strong>; not .xls or macro workbooks</li>
            <li>Excel: keep the data on the <strong>Cases</strong> sheet, with values only (no formulas)</li>
          </ul>} />
          <div className={`import-dropzone${dragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}${fileError ? ' has-error' : ''}`} aria-busy={busy}
            onDragOver={event => { event.preventDefault(); if (!busy && event.dataTransfer.types.includes('Files')) { event.dataTransfer.dropEffect = 'copy'; setDragging(true) } }}
            onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
            onDrop={event => {
              event.preventDefault(); setDragging(false)
              if (busy) return
              if (event.dataTransfer.files.length !== 1) { setFile(null); setFileError('Choose one CSV or Excel file at a time.'); if (input.current) input.current.value = ''; return }
              pick(event.dataTransfer.files[0])
              if (input.current) input.current.value = ''
            }}>
            <input id="case-import-file" ref={input} type="file" accept=".csv,.xlsx" disabled={busy} aria-describedby={fileError ? 'import-file-error import-file-format' : 'import-file-format'} aria-invalid={!!fileError}
              onChange={event => pick(event.target.files?.[0] ?? null)} />
            <span className="import-upload-icon"><Icon name={file ? 'file' : 'upload'} size={30} /></span>
            <strong>{file ? file.name : dragging ? 'Drop your case spreadsheet here' : 'Choose a payment request spreadsheet'}</strong>
            <span className="import-dropzone-caption">{file ? `${(file.size / 1024).toFixed(1)} KiB · Click to choose another file` : 'Browse files or drag a completed Case template here'}</span>
            <span className="import-file-formats" id="import-file-format">CSV / XLSX<span aria-hidden="true">·</span>Up to 1 MiB<span aria-hidden="true">·</span>{MAX_RECORDS} rows</span>
          </div>
        </div>
        {fileError && <p id="import-file-error" className="import-error-text" role="alert"><span aria-hidden="true">⚠️ </span>{fileError}</p>}
        <div className="surface-actions">
          <span className="import-preview-note"><Icon name="shield" size={16} />Preview first. Create cases after confirmation.</span>
          {file && <button type="button" className="button import-clear-file" disabled={busy} onClick={() => { pick(null); if (input.current) input.current.value = '' }}>Remove file</button>}
          <button type="submit" className="button primary" disabled={!file || !!fileError || busy}>
            {busy ? <><span className="mini-spinner" />Reading file…</> : <>Preview file<Icon name="arrow" size={16} /></>}
          </button>
        </div>
      </form>
      {problem && <div className="import-problem" role="alert">
        <Notice tone="danger" title={problem.title}>{problem.hint}</Notice>
        {problem.items.length > 0 && <ul>{problem.items.map(item => <li key={item.where}><strong>{item.where}</strong>: {item.message}</li>)}</ul>}
      </div>}
    </section>
  </div>
}

function ConfirmDialog({ batch, selection, busy, onCancel, onConfirm }: {
  batch: ImportBatch; selection: Selection; busy: boolean; onCancel: () => void; onConfirm: () => void
}) {
  const s = summarize(batch, selection)
  return <ResponsiveDialog open title={s.create === 0 ? 'Finish without creating cases?' : `Create ${s.create} ${s.create === 1 ? 'case' : 'cases'}?`} onClose={() => { if (!busy) onCancel() }} footer={<>
    <button className="button" disabled={busy} onClick={onCancel}>Go back</button>
    <button className="button primary" disabled={busy} onClick={onConfirm}>{busy ? <><span className="mini-spinner" />Creating…</> : s.create === 0 ? 'Finish import' : `Create ${s.create} ${s.create === 1 ? 'case' : 'cases'}`}</button>
  </>}>
      <div className="import-confirm-content" aria-busy={busy}>
        {s.create === 0
          ? <p>No row is selected, so no case will be created. The import will be closed with this result.</p>
          : <p>The selected {s.create === 1 ? 'row becomes' : 'rows become'} new payment cases, all created together or not at all.</p>}
        {s.changed > 0 && <p><strong>{s.changed}</strong> selected {s.changed === 1 ? 'row has' : 'rows have'} values changed automatically (for example trimmed or upper-cased references). Confirming accepts those changes.</p>}
        <ul className="import-confirm-list">
          <li>{s.create} to create</li>
          <li>{s.excluded + s.notChosen} left out by you</li>
          <li>{s.duplicates} duplicates skipped</li>
          <li>{s.conflicts} conflicts with existing cases not imported</li>
          <li>{s.invalid} invalid rows not imported</li>
        </ul>
        <p className="subtle">Existing cases are never changed. You cannot change this selection after confirming.</p>
      </div>
  </ResponsiveDialog>
}

function Review({ batch, selection, setSelection, stale, onConfirm, onRestart, highlightGroups }: {
  batch: ImportBatch; selection: Selection; setSelection: (s: Selection) => void; stale: boolean
  onConfirm: () => void; onRestart: () => void; highlightGroups: boolean
}) {
  const byId = useMemo(() => new Map(batch.rows.map(r => [r.row_id, r])), [batch])
  const unresolved = unresolvedGroupIds(batch, selection)
  const s = summarize(batch, selection)
  const expired = batch.status === 'expired'
  const ready = batch.rows.filter(r => r.status === 'ready')
  const skipped = batch.rows.filter(r => r.status === 'duplicate' || r.status === 'conflict' || r.status === 'invalid')
  const ok = canConfirm(batch, selection) && !stale
  return <div className="import-review">
    <section className="surface padded" aria-label="Preview summary">
      <div className="card-title">
        <div><h2>2. Review {batch.file_name}</h2><p>{batch.row_count} data {batch.row_count === 1 ? 'row' : 'rows'} · {batch.file_format.toUpperCase()} · expires {formatDateTime(batch.expires_at)} · header is row 1.</p></div>
        <button className="button" onClick={onRestart}><Icon name="upload" size={16} />Choose another file</button>
      </div>
      <div className="import-stats" role="group" aria-label="What will happen">
        <Stat label="to create" value={s.create} tone="success" />
        <Stat label="left out by you" value={s.excluded + s.notChosen} />
        <Stat label="need a choice" value={unresolved.length} tone={unresolved.length ? 'warning' : undefined} />
        <Stat label="duplicates skipped" value={s.duplicates} />
        <Stat label="conflict with an existing case" value={s.conflicts} tone={s.conflicts ? 'danger' : undefined} />
        <Stat label="invalid" value={s.invalid} tone={s.invalid ? 'danger' : undefined} />
      </div>
      {expired && <Notice tone="warning" title="This preview has expired." actions={<button className="button" onClick={onRestart}>Choose the file again</button>}>You can still read it, but it can no longer be confirmed.</Notice>}
      {stale && <Notice tone="warning" title="This preview is out of date." actions={<button className="button" onClick={onRestart}>Preview the file again</button>}>Another import used one of these Payment References after this preview was made. Nothing was created.</Notice>}
      {s.invalid + s.conflicts > 0 && <p className="subtle">Invalid and conflicting rows cannot be created. Fix the file and upload it again to include them.</p>}
    </section>

    {batch.conflict_groups.length > 0 && <section aria-labelledby="import-groups-title" className="import-section">
      <h3 id="import-groups-title">Same reference, different values <span className="subtle">({batch.conflict_groups.length})</span></h3>
      {highlightGroups && unresolved.length > 0 && <Notice tone="warning" title="Choose a row for each highlighted reference, or leave it out.">The import cannot be confirmed until every group is decided.</Notice>}
      {batch.conflict_groups.map(group => <GroupCard key={group.group_id} group={group}
        rows={group.row_ids.map(id => byId.get(id)).filter((r): r is ImportRow => !!r)}
        choice={selection.choices[group.group_id]} unresolved={!(group.group_id in selection.choices)}
        onChoose={rowId => setSelection(chooseInGroup(selection, group.group_id, rowId))} />)}
    </section>}

    {ready.length > 0 && <section aria-labelledby="import-ready-title" className="import-section">
      <h3 id="import-ready-title">Ready rows <span className="subtle">({ready.length})</span></h3>
      <p className="subtle">Untick a row to leave it out. Automatic changes are shown on each row and are accepted when you confirm.</p>
      <ul className="import-rows">{ready.map(row => <ReadyRow key={row.row_id} row={row} selected={isSelected(selection, row)} onToggle={() => setSelection(toggleRow(selection, row))} />)}</ul>
    </section>}

    {skipped.length > 0 && <section aria-labelledby="import-skipped-title" className="import-section">
      <h3 id="import-skipped-title">Not importable <span className="subtle">({skipped.length})</span></h3>
      <ul className="import-rows">{skipped.map(row => <SkippedRow key={row.row_id} row={row} />)}</ul>
    </section>}

    <div className="import-confirm-bar" role="region" aria-label="Confirm import">
      <div>
        <strong>{s.create} {s.create === 1 ? 'case' : 'cases'} will be created</strong>
        <span className="subtle">{unresolved.length > 0 ? ` · ${unresolved.length} ${unresolved.length === 1 ? 'reference needs' : 'references need'} a choice first` : s.create === 0 ? ' · nothing is selected' : ''}</span>
      </div>
      <button className="button primary" disabled={!ok} onClick={onConfirm} aria-describedby={!ok ? 'import-confirm-hint' : undefined}>Review and confirm</button>
      {!ok && <span id="import-confirm-hint" className="sr-only">{expired ? 'This preview has expired.' : stale ? 'This preview is out of date.' : 'Decide every group of rows with the same reference first.'}</span>}
    </div>
  </div>
}

function Result({ batch, onAnother }: { batch: ImportBatch; onAnother: () => void }) {
  const counts = resultCounts(batch)
  const created = batch.rows.filter(r => outcomeOf(r) === 'created')
  const rest = batch.rows.filter(r => outcomeOf(r) !== 'created')
  return <div className="import-result">
    <section className="surface padded" aria-label="Import result">
      <div className="card-title"><div>
        <h2>{counts.created === 0 ? 'Import finished: no cases were created' : `${counts.created} ${counts.created === 1 ? 'case' : 'cases'} created`}</h2>
        <p>{batch.file_name} · confirmed {batch.confirmed_at ? formatDateTimeSeconds(batch.confirmed_at) : ''}</p>
      </div></div>
      {counts.created === 0 && <Notice tone="info" title="Every row was left out, skipped or not importable.">The list below says why for each record. Fix the file and upload it again if you still need those payments.</Notice>}
      <div className="import-stats" role="group" aria-label="Result counts">
        <Stat label="created" value={counts.created} tone="success" />
        <Stat label="left out by you" value={counts.excluded} />
        <Stat label="duplicates skipped" value={counts.duplicate} />
        <Stat label="conflict with an existing case" value={counts.conflict} tone={counts.conflict ? 'danger' : undefined} />
        <Stat label="invalid" value={counts.invalid} tone={counts.invalid ? 'danger' : undefined} />
      </div>
      <div className="surface-actions">
        <button className="button primary" onClick={onAnother}><Icon name="upload" size={16} />Import another file</button>
        <a className="button" href={WORKSPACE_HREF}>Back to workspace</a>
      </div>
      {created.length > 0 && <p>Next, review and calculate the expected amounts in Workspace. When actual payment records arrive, <a href="/?view=imports&source=payments">upload payment evidence</a> and compare it in Reconciliation.</p>}
    </section>
    {created.length > 0 && <section className="import-section" aria-labelledby="import-created-title">
      <h3 id="import-created-title">Created cases <span className="subtle">({created.length})</span></h3>
      <ul className="import-rows">{created.map(row => <li key={row.row_id} className="import-row">
        <div className="import-check"><RowHeading row={row} /></div>
        <div className="import-row-body"><p className="import-title">{row.values.subject}</p></div>
        <div className="import-row-state"><Badge tone="success">Case created</Badge> <a href={caseDetailPath(row.case_id as number)}>Open Case</a></div>
      </li>)}</ul>
    </section>}
    {rest.length > 0 && <section className="import-section" aria-labelledby="import-rest-title">
      <h3 id="import-rest-title">Other records <span className="subtle">({rest.length})</span></h3>
      <ul className="import-rows">{rest.map(row => {
        const badge = outcomeBadge[outcomeOf(row)]
        return <li key={row.row_id} className="import-row">
          <div className="import-check"><RowHeading row={row} /></div>
          <div className="import-row-body"><RowDetails row={row} /></div>
          <div className="import-row-state"><Badge tone={badge.tone}>{badge.label}</Badge></div>
        </li>
      })}</ul>
    </section>}
  </div>
}

type Busy = 'preview' | 'load' | 'confirm' | null

export default function ImportsPage() {
  const task = currentImportTask(window.location.search)
  if (task === 'compare') return <FileComparisonPage />
  if (task === 'payments') return <PaymentEvidencePage />
  return task === 'email' ? <EmailIntakePage /> : <FileImportsPage />
}

function FileImportsPage() {
  const initialId = useMemo(() => new URLSearchParams(window.location.search).get('batch'), [])
  const [batch, setBatch] = useState<ImportBatch | null>(null)
  const [selection, setSelectionState] = useState<Selection>({ excluded: [], choices: {} })
  const [busy, setBusy] = useState<Busy>(initialId ? 'load' : null)
  const [problem, setProblem] = useState<Guidance | null>(null)
  const [unknown, setUnknown] = useState(false)
  const [stale, setStale] = useState(false)
  const [dialog, setDialog] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [showGroups, setShowGroups] = useState(false)
  const [lastFile, setLastFile] = useState<File | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const adopt = useCallback((next: ImportBatch, keepChoices: boolean) => {
    setBatch(next)
    setBatchInUrl(next.id)
    setSelectionState(keepChoices ? loadSelection(next) ?? initialSelection(next) : initialSelection(next))
  }, [])

  const load = useCallback(async (id: string) => {
    setBusy('load'); setProblem(null)
    try {
      const next = await getImport(id)
      if (!alive.current) return
      adopt(next, true); setUnknown(false)
    } catch (cause) {
      if (!alive.current) return
      setProblem(guidanceFor(cause))
      if (cause instanceof ApiError && cause.status === 404) setBatchInUrl(null)
    } finally { if (alive.current) setBusy(null) }
  }, [adopt])

  useEffect(() => { if (initialId) void load(initialId) }, [initialId, load])
  useEffect(() => { heading.current?.focus() }, [batch?.id, batch?.status])

  function setSelection(next: Selection) {
    setSelectionState(next)
    if (batch) saveSelection(batch.id, next)
  }

  async function preview(file: File) {
    setBusy('preview'); setProblem(null); setLastFile(file); setStale(false)
    try {
      const next = await previewImport(file)
      if (!alive.current) return
      adopt(next, false); setUnknown(false); setShowGroups(false)
    } catch (cause) {
      if (!alive.current) return
      setProblem(guidanceFor(cause))
    } finally { if (alive.current) setBusy(null) }
  }

  async function confirm() {
    if (!batch || busy) return
    setBusy('confirm'); setProblem(null)
    try {
      const done = await confirmImport(batch.id, confirmRequest(batch, selection))
      if (!alive.current) return
      clearSelection(batch.id)
      adopt(done, false); setDialog(false); setUnknown(false)
    } catch (cause) {
      if (!alive.current) return
      setDialog(false)
      if (cause instanceof ApiError && cause.status === 409) {
        if (cause.code === 'IMPORT_CHOICE_REQUIRED') { setShowGroups(true); document.getElementById('import-groups-title')?.scrollIntoView?.({ block: 'start' }); setProblem({ title: 'Decide every group of rows with the same reference first.', items: [], hint: 'Choose a row for each highlighted reference, or leave it out.' }) }
        else if (cause.code === 'IMPORT_PREVIEW_STALE') { setStale(true); setProblem(null) }
        else { await load(batch.id) }   // already confirmed with other choices, or no longer previewed
      } else if (cause instanceof NetworkError || (cause instanceof ApiError && cause.status >= 500)) {
        // The reply may have been lost after the cases were created. Never submit again on our own.
        setUnknown(true)
      } else {
        setProblem(guidanceFor(cause))
      }
    } finally { if (alive.current) setBusy(null) }
  }

  function restart() {
    if (batch) clearSelection(batch.id)
    setBatch(null); setProblem(null); setUnknown(false); setStale(false); setDialog(false)
    setBatchInUrl(null)
  }

  const confirmed = batch?.status === 'confirmed'
  const activeStep = confirmed ? 3 : dialog || unknown || busy === 'confirm' ? 2 : batch ? 1 : 0
  return <div className="page imports-page file-imports">
    <header className="workspace-heading import-page-heading">
      <div>
        <span className="import-eyebrow">OPERATIONS</span>
        <h1 ref={heading} tabIndex={-1}>Create payment requests</h1>
      </div>
      <div className="import-heading-actions"><button type="button" className="button" onClick={() => setGuideOpen(true)}><Icon name="help" size={17} />Templates & guide</button>{!confirmed && <a className="import-workspace-link" href={WORKSPACE_HREF}>Workspace<Icon name="arrow" size={15} /></a>}</div>
    </header>
    <ImportSourcesNav current="files" emailHref={emailUrl(new URLSearchParams(window.location.search).get('email') ?? undefined)} />
    <ol className="import-progress" aria-label="File import progress">{['Choose file', 'Review rows', 'Confirm import'].map((label, index) => <li key={label} className={index < activeStep ? 'is-complete' : index === activeStep ? 'is-current' : ''} aria-current={index === activeStep ? 'step' : undefined}>
      <span className="import-progress-number" aria-hidden="true">{index < activeStep ? <Icon name="check" size={17} /> : index + 1}</span><span><strong>{label}</strong><small>{index < activeStep ? 'Complete' : index === activeStep ? 'Current step' : 'Up next'}</small></span><Icon name="chevron" size={16} />
    </li>)}</ol>
    <div aria-live="polite" className="sr-only">{busy === 'preview' ? 'Reading file' : busy === 'confirm' ? 'Creating cases' : busy === 'load' ? 'Loading import' : ''}</div>

    {unknown && batch && <Notice tone="warning" title="We could not tell whether the cases were created."
      actions={<button className="button" disabled={busy !== null} onClick={() => void load(batch.id)}>Check this import</button>}>
      The reply was lost. Nothing was sent twice. Check this import to see its current state before doing anything else.
    </Notice>}
    {problem && batch && <div className="import-problem"><Notice tone="danger" title={problem.title}>{problem.hint}</Notice></div>}

    {busy === 'load' && !batch && <div className="loading-line" role="status"><span className="mini-spinner" />Loading import…</div>}
    {!batch && busy !== 'load' && <Upload busy={busy === 'preview'} problem={problem} initialFile={lastFile} onPreview={file => void preview(file)} />}
    {batch && !confirmed && <Review batch={batch} selection={selection} setSelection={setSelection} stale={stale}
      onConfirm={() => setDialog(true)} onRestart={restart} highlightGroups={showGroups} />}
    {batch && confirmed && <Result batch={batch} onAnother={restart} />}
    {dialog && batch && <ConfirmDialog batch={batch} selection={selection} busy={busy === 'confirm'} onCancel={() => setDialog(false)} onConfirm={() => void confirm()} />}
    {guideOpen && <ImportGuide open onClose={() => setGuideOpen(false)} />}
  </div>
}
