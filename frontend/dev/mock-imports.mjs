// Development-only stand-in for the case import endpoints (docs/case-import-api.md). It applies the
// published template rules to CSV so the screen can be exercised without Docker. It is NOT the backend.
// A .xlsx upload is answered with the six synthetic example rows, because the mock has no workbook parser.
import { createHash, randomUUID } from 'node:crypto'

const HEADERS = [
  ['payment_reference', 'Payment Reference', true], ['subject', 'Title', true], ['description', 'Description', true],
  ['business_reference', 'SOW Reference', false], ['approved_hours', 'Approved Hours', false], ['agreed_rate', 'Agreed Rate', false],
  ['work_start_date', 'Work Start Date', false], ['work_end_date', 'Work End Date', false], ['expected_pay_cycle', 'Expected Pay Cycle', false],
  ['ps_code', 'PS Code', false], ['chartfield', 'Chartfield', false],
]
const FIELDS = HEADERS.map(h => h[0])
const MAX_ROWS = 100
const MAX_BYTES = 1024 * 1024
const EXAMPLE = `Payment Reference,Title,Description,SOW Reference,Approved Hours,Agreed Rate,Work Start Date,Work End Date,Expected Pay Cycle,PS Code,Chartfield
PAY-2026-0101,Marking - term 3,Assessment marking for the short course,SOW-2026-014,20,300,2026-10-01,2026-10-31,Fortnightly,PS-1001,CF-SYN-01
 pay-2026-0102 ,Workshop delivery - day 1,Delivery of workshop day 1,SOW-2026-014,7.5,450,2026-10-05,2026-10-05,,,
PAY-2026-0101,Marking - term 3,Assessment marking for the short course,SOW-2026-014,20,300,2026-10-01,2026-10-31,Fortnightly,PS-1001,CF-SYN-01
PAY-2026-0103,Course design,Design of module 2,SOW-2026-021,10,250,,,,,
PAY-2026-0103,Course design,Design of module 2,SOW-2026-021,12,250,,,,,
PAY-2026-0104,,Guest lecture,SOW-2026-021,-4,abc,2026-13-01,,,,
`
const LIMITS = { subject: 200, description: 2000, business_reference: 100, expected_pay_cycle: 50, ps_code: 50, chartfield: 100, payment_reference: 100 }

function parseCsv(text) {
  const records = []
  let row = [], cell = '', quoted = false, started = false, line = 1, recordLine = 1
  const endRecord = () => { row.push(cell); records.push({ cells: row, line: recordLine }); row = []; cell = ''; started = false }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\0') return { error: 'The file contains an invalid character (NUL).' }
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else { quoted = false; const n = text[i + 1]; if (n !== undefined && n !== ',' && n !== '\n' && n !== '\r') return { error: 'A closing quote is followed by more text.' } } }
      else { if (c === '\n') line++; cell += c }
    } else if (c === '"' && cell === '') { quoted = true; started = true }
    else if (c === ',') { row.push(cell); cell = ''; started = true }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; if (started || cell !== '' || row.length) endRecord(); else records.push({ cells: [], line: recordLine, blank: true }); line++; recordLine = line }
    else { cell += c; started = true }
  }
  if (quoted) return { error: 'A quote is not closed.' }
  if (started || cell !== '' || row.length) endRecord()
  return { records }
}

const canonicalRef = v => v.trim().toUpperCase()
const money = v => Number(v).toFixed(2)
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v

function evaluate(cells, header, recordNumber, line) {
  const original = {}
  FIELDS.forEach(f => { const i = header.indexOf(f); original[f] = i === -1 ? null : (cells[i] ?? '') === '' ? null : cells[i] })
  const values = {}, errors = {}, normalizations = []
  const note = (field, reason) => normalizations.push({ field, reason })
  if (cells.length !== header.length && cells.slice(header.length).some(x => x !== '')) errors.row = 'This record has more values than the header.'
  else if (cells.length < header.length) errors.row = 'This record has fewer values than the header.'
  for (const f of FIELDS) {
    const raw = original[f]; const text = raw == null ? '' : raw.trim()
    values[f] = text === '' ? null : text
    if (raw != null && raw !== text && f !== 'payment_reference') note(f, 'Removed spaces at the start or end.')
  }
  if (original.payment_reference != null) {
    const canon = canonicalRef(original.payment_reference)
    if (original.payment_reference.trim() !== original.payment_reference) note('payment_reference', 'Removed spaces at the start or end.')
    if (canon !== original.payment_reference.trim()) note('payment_reference', 'Converted to upper case.')
    values.payment_reference = canon
  }
  const required = { payment_reference: 'Enter the Payment Reference.', subject: 'Enter the Title.', description: 'Enter the Description.' }
  for (const [f, message] of Object.entries(required)) if (!values[f]) errors[f] = message
  for (const [f, max] of Object.entries(LIMITS)) if (values[f] && values[f].length > max) errors[f] = `Use ${max} characters or fewer.`
  for (const f of ['approved_hours', 'agreed_rate']) {
    const v = values[f]; if (v == null) continue
    if (/^-/.test(v)) errors[f] = 'Enter a value of 0 or more.'
    else if (!/^\d+(\.\d+)?$/.test(v)) errors[f] = 'Enter a number such as 12 or 12.50.'
    else if (/\.\d{3,}/.test(v) && !/^\d+\.\d{2}0*$/.test(v)) errors[f] = 'Use at most 2 decimal places.'
    else { const m = money(v); if (m !== v) note(f, 'Written with two decimal places.'); values[f] = m }
  }
  for (const f of ['work_start_date', 'work_end_date']) if (values[f] != null && !isDate(values[f])) errors[f] = 'Enter a real calendar date as YYYY-MM-DD.'
  if (!errors.work_start_date && !errors.work_end_date && values.work_start_date && values.work_end_date && values.work_end_date < values.work_start_date) errors.work_end_date = 'The end date cannot be before the start date.'
  const invalid = Object.keys(errors).length > 0
  const hash = createHash('sha256').update(JSON.stringify(FIELDS.slice(1).map(f => values[f]))).digest('hex')
  return { original, values, errors, normalizations, invalid, hash, recordNumber, line }
}

export function createImports({ authenticate, fail, send, TEAM, createCase, readRaw, readJson }) {
  const batches = new Map()   // id -> batch (with private row hashes)
  const references = new Map() // `${team}:${ref}` -> { hash, caseId, values }
  let failNext = null

  const publicBatch = b => {
    const expired = b.status === 'previewed' && Date.parse(b.expires_at) < Date.now()
    const { _hashes, _confirmKey, ...rest } = b
    return { ...rest, status: expired ? 'expired' : b.status }
  }

  function buildPreview(user, fileName, format, text) {
    const parsed = parseCsv(text.replace(/^﻿/, ''))
    if (parsed.error) return { file: { code: 'IMPORT_FILE_INVALID', message: 'The file cannot be read.', fields: { file: parsed.error } } }
    const nonBlank = parsed.records.filter(r => !r.blank)
    if (nonBlank.length === 0) return { file: { code: 'IMPORT_FILE_INVALID', message: 'The file is empty.', fields: { file: 'Add the header row and at least one payment.' } } }
    const header = nonBlank[0].cells.map(h => {
      const t = h.trim().toLowerCase(); const found = HEADERS.find(x => x[1].toLowerCase() === t); return found ? found[0] : `?${h.trim()}`
    })
    const fields = {}
    header.forEach((h, i) => { if (h.startsWith('?')) fields[`columns.${h.slice(1)}`] = 'This column is not part of the template. Remove it or fix its name.'; else if (header.indexOf(h) !== i) fields[`columns.${h}`] = 'This column appears more than once.' })
    for (const [f, label, req] of HEADERS) if (req && !header.includes(f)) fields[`columns.${f}`] = `Add the required column "${label}".`
    if (Object.keys(fields).length) return { file: { code: 'IMPORT_FILE_INVALID', message: 'The columns do not match the import template.', fields } }
    const data = parsed.records.slice(1).map((r, i) => ({ ...r, number: i + 2 })).filter(r => !r.blank && r.cells.some(c => c.trim() !== ''))
    if (data.length > MAX_ROWS) return { tooLarge: true }

    const rows = data.map(r => {
      const e = evaluate(r.cells, header, r.number, r.line)
      const location = r.line !== r.number ? `Record ${r.number} (line ${r.line})` : `Record ${r.number}`
      return { e, row: { row_id: randomUUID(), row_number: r.number, location, cell_refs: {}, payment_reference: e.values.payment_reference, status: 'invalid', selectable: false, selected_by_default: false, conflict_group_id: null, original: e.original, values: e.values, normalizations: e.invalid ? [] : e.normalizations, errors: e.errors, matches: null, case_id: null } }
    })
    const valid = rows.filter(x => !x.e.invalid)
    const byRef = new Map()
    for (const x of valid) { const list = byRef.get(x.e.values.payment_reference) ?? []; list.push(x); byRef.set(x.e.values.payment_reference, list) }
    const groups = []
    for (const [ref, list] of byRef) {
      const prior = references.get(`${TEMPLATE_TEAM(user)}:${ref}`)
      if (prior) {
        for (const x of list) {
          x.row.matches = { row_id: null, row_number: null, case_id: prior.caseId, payment_id: `AEA-2026-${String(prior.caseId).padStart(6, '0')}` }
          x.row.status = x.e.hash === prior.hash ? 'duplicate' : 'conflict'
        }
        continue
      }
      const distinct = []
      for (const x of list) {
        const first = distinct.find(d => d.e.hash === x.e.hash)
        if (first) { x.row.status = 'duplicate'; x.row.matches = { row_id: first.row.row_id, row_number: first.row.row_number, case_id: null, payment_id: null } }
        else distinct.push(x)
      }
      if (distinct.length > 1) {
        const group_id = randomUUID()
        distinct.forEach(x => { x.row.status = 'choice_required'; x.row.selectable = true; x.row.conflict_group_id = group_id })
        groups.push({ group_id, payment_reference: ref, row_ids: distinct.map(x => x.row.row_id), row_numbers: distinct.map(x => x.row.row_number) })
      } else { distinct[0].row.status = 'ready'; distinct[0].row.selectable = true; distinct[0].row.selected_by_default = true }
    }
    const counts = { ready: 0, choice_required: 0, duplicate: 0, conflict: 0, invalid: 0 }
    rows.forEach(x => { counts[x.row.status]++ })
    const now = Date.now()
    return { batch: {
      id: randomUUID(), status: 'previewed', file_name: fileName, file_format: format, file_sha256: createHash('sha256').update(text).digest('hex'), preview_version: 1,
      row_count: rows.length, counts, conflict_groups: groups, rows: rows.map(x => x.row),
      created_by_user_id: user.id, created_at: new Date(now).toISOString(), expires_at: new Date(now + 24 * 3600 * 1000).toISOString(),
      confirmed_by_user_id: null, confirmed_at: null, result: null, team: TEMPLATE_TEAM(user),
      _hashes: new Map(rows.map(x => [x.row.row_id, x.e.hash])),
    } }
  }
  const TEMPLATE_TEAM = user => user.operations_team_id ?? TEAM

  return async function handle(req, res, path, method) {
    if (path === '/__mock/fail-import' && method === 'POST') { failNext = new URL(req.url, 'http://x').searchParams.get('mode') ?? '503'; send(res, 204); return true }
    if (path === '/__mock/reset-imports' && method === 'POST') { batches.clear(); references.clear(); failNext = null; send(res, 204); return true }
    if (!path.startsWith('/api/case-imports')) return false

    if (path === '/api/case-imports/preview' && method === 'POST') {
      const a = authenticate(req, res, { write: true, capability: 'operations' }); if (!a) return true
      const raw = await readRaw(req, MAX_BYTES + 1)
      const name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''))
      const ext = name.toLowerCase().endsWith('.csv') ? 'csv' : name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : null
      if (!ext) { fail(res, 415, 'IMPORT_UNSUPPORTED_TYPE', 'Upload a .csv or .xlsx file.'); return true }
      if (raw.length > MAX_BYTES) { fail(res, 413, 'IMPORT_TOO_LARGE', 'The file is larger than 1 MiB.'); return true }
      if (raw.length === 0) { fail(res, 422, 'IMPORT_FILE_INVALID', 'The file is empty.', {}, { file: 'The file has no content.' }); return true }
      const result = buildPreview(a.user, name, ext, ext === 'xlsx' ? EXAMPLE : raw.toString('utf8'))
      if (result.tooLarge) { fail(res, 413, 'IMPORT_TOO_LARGE', `Use at most ${MAX_ROWS} data rows.`); return true }
      if (result.file) { fail(res, 422, result.file.code, result.file.message, {}, result.file.fields); return true }
      batches.set(result.batch.id, result.batch)
      send(res, 201, publicBatch(result.batch)); return true
    }

    const m = /^\/api\/case-imports\/([^/]+)(\/confirm)?$/.exec(path)
    if (!m) return false
    const a = authenticate(req, res, { write: method === 'POST', capability: 'operations' }); if (!a) return true
    const batch = batches.get(m[1])
    if (!batch || batch.team !== TEMPLATE_TEAM(a.user)) { fail(res, 404, 'NOT_FOUND', 'This import does not exist.'); return true }
    if (method === 'GET' && !m[2]) { send(res, 200, publicBatch(batch)); return true }
    if (!(method === 'POST' && m[2])) return false

    const body = await readJson(req)
    const mode = failNext; failNext = null
    if (mode === '503') { fail(res, 503, 'SERVICE_UNAVAILABLE', 'Nothing was saved.'); return true }
    if (!body || typeof body !== 'object' || !Number.isInteger(body.preview_version) || !Array.isArray(body.excluded_row_ids) || !Array.isArray(body.group_choices)) { fail(res, 422, 'VALIDATION_ERROR', 'Check the request fields.'); return true }
    const key = JSON.stringify({ e: [...body.excluded_row_ids].sort(), g: [...body.group_choices].sort((x, y) => x.group_id.localeCompare(y.group_id)) })
    if (batch.status === 'confirmed') {
      if (batch._confirmKey === key) { send(res, 200, publicBatch(batch)); return true }
      fail(res, 409, 'IMPORT_ALREADY_CONFIRMED', 'This import was already confirmed with different choices.'); return true
    }
    if (publicBatch(batch).status === 'expired') { fail(res, 409, 'IMPORT_EXPIRED', 'This preview has expired. Upload the file again.'); return true }
    if (body.preview_version !== batch.preview_version) { fail(res, 409, 'IMPORT_PREVIEW_STALE', 'This preview is out of date.'); return true }
    const ids = new Map(batch.rows.map(r => [r.row_id, r]))
    if (body.excluded_row_ids.some(id => ids.get(id)?.status !== 'ready')) { fail(res, 422, 'VALIDATION_ERROR', 'Unknown or ineligible row.'); return true }
    const unresolved = batch.conflict_groups.filter(g => !body.group_choices.some(c => c.group_id === g.group_id))
    if (unresolved.length) { fail(res, 409, 'IMPORT_CHOICE_REQUIRED', 'Choose a row for each group.', { groups: unresolved.map(g => g.group_id) }); return true }
    const chosen = new Set()
    for (const c of body.group_choices) {
      const g = batch.conflict_groups.find(x => x.group_id === c.group_id)
      if (!g || (c.row_id !== null && !g.row_ids.includes(c.row_id))) { fail(res, 422, 'VALIDATION_ERROR', 'Unknown group or row.'); return true }
      if (c.row_id) chosen.add(c.row_id)
    }
    const selected = batch.rows.filter(r => (r.status === 'ready' && !body.excluded_row_ids.includes(r.row_id)) || chosen.has(r.row_id))
    if (selected.some(r => references.has(`${batch.team}:${r.payment_reference}`))) { fail(res, 409, 'IMPORT_PREVIEW_STALE', 'A reference was imported meanwhile. Preview again.'); return true }
    for (const r of selected) {
      const record = createCase(a.user, { subject: r.values.subject, description: r.values.description, business_reference: r.values.business_reference, approved_hours: r.values.approved_hours, agreed_rate: r.values.agreed_rate, work_start_date: r.values.work_start_date, work_end_date: r.values.work_end_date, expected_pay_cycle: r.values.expected_pay_cycle, ps_code: r.values.ps_code, chartfield: r.values.chartfield })
      record.source = 'csv_import'
      r.case_id = record.id
      references.set(`${batch.team}:${r.payment_reference}`, { hash: batch._hashes.get(r.row_id), caseId: record.id })
    }
    batch.status = 'confirmed'; batch.confirmed_by_user_id = a.user.id; batch.confirmed_at = new Date().toISOString(); batch._confirmKey = key
    batch.result = { created: selected.length, skipped: batch.rows.filter(r => r.status === 'duplicate').length, rejected: batch.rows.filter(r => r.status === 'conflict' || r.status === 'invalid').length }
    if (mode === 'lost') { req.socket.destroy(); return true } // committed, but the reply never arrives
    send(res, 200, publicBatch(batch)); return true
  }
}
