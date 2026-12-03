// Development-only stand-in for the DONUT backend, so the frontend can be exercised without Docker.
// It follows docs/auth-api.md, docs/cases-api.md and docs/accounts-api.md, uses synthetic accounts and
// keeps everything in memory. It is NOT the backend and must never be deployed.
//
//   node dev/mock-api.mjs            # listens on 127.0.0.1:8000
//   pnpm dev                         # the Vite dev server proxies /api to it
//
// Failure injection for manual checks (not under /api, so the browser never calls it):
//   curl -X POST 'http://127.0.0.1:8000/__mock/expire'                 # end every session (next call is 401)
//   curl -X POST 'http://127.0.0.1:8000/__mock/fail-next?mode=503'     # next case write fails, nothing saved
//   curl -X POST 'http://127.0.0.1:8000/__mock/fail-next?mode=lost'    # next case write is saved, reply is lost
//   curl -X POST 'http://127.0.0.1:8000/__mock/fail-import?mode=lost'  # next import confirmation commits, reply is lost (or mode=503)
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { createImports } from './mock-imports.mjs'

const PORT = Number(process.env.MOCK_PORT ?? 8000)
const ALLOWED_ORIGINS = new Set(['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:8000', 'http://localhost:8000'])
const TEAM = '00000000-0000-4000-8000-0000000000aa'
// Synthetic development accounts. The password is a placeholder for local use only.
const DEV_PASSWORD = process.env.MOCK_PASSWORD ?? 'dev-only-not-a-secret'
const accounts = [
  { id: '00000000-0000-4000-8000-000000000001', username: 'ops-a', display_name: 'Demo Ops A', active: true, version: 1, operations_team_id: TEAM, capabilities: ['operations'] },
  { id: '00000000-0000-4000-8000-000000000002', username: 'ops-b', display_name: 'Demo Ops B', active: true, version: 1, operations_team_id: TEAM, capabilities: ['operations'] },
  { id: '00000000-0000-4000-8000-000000000003', username: 'admin-a', display_name: 'Demo Admin A', active: true, version: 1, operations_team_id: null, capabilities: ['account_admin'] },
  { id: '00000000-0000-4000-8000-000000000004', username: 'admin-b', display_name: 'Demo Admin B', active: true, version: 1, operations_team_id: null, capabilities: ['account_admin'] },
]
const sessions = new Map() // session id -> { userId, csrf }
const cases = []
const keys = new Map() // `${userId}:${key}` -> { body, caseId }
let failNext = null
const caseFaults = new Map() // case id -> { mode: '503', times } | { mode: 'slow', ms }

const STAGE = 'Requested'
const send = (res, status, body, extra = {}) => {
  const headers = { 'Cache-Control': 'no-store', 'X-Request-ID': randomUUID(), ...extra }
  if (body === undefined) { res.writeHead(status, headers); return res.end() }
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}
const fail = (res, status, code, message, extra = {}, fields) => send(res, status, { error: { code, message, ...(fields ? { fields } : {}), ...extra }, request_id: randomUUID() })
const parseCookies = header => Object.fromEntries((header ?? '').split('; ').filter(Boolean).map(p => { const i = p.indexOf('='); return [p.slice(0, i), p.slice(i + 1)] }))
const identityOf = a => ({ user: { id: a.id, username: a.username, display_name: a.display_name, active: a.active }, operations_team_id: a.operations_team_id, capabilities: a.capabilities })
const readBody = req => new Promise(resolve => { let data = ''; req.on('data', c => { data += c }); req.on('end', () => { try { resolve(data ? JSON.parse(data) : undefined) } catch { resolve(null) } }) })

function authenticate(req, res, { write = false, capability } = {}) {
  const sid = parseCookies(req.headers.cookie)['donut-dev-session']
  const session = sid && sessions.get(sid)
  const user = session && accounts.find(a => a.id === session.userId)
  if (!session || !user || !user.active) { fail(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.'); return null }
  if (write) {
    if (!ALLOWED_ORIGINS.has(req.headers.origin ?? '')) { fail(res, 403, 'ORIGIN_DENIED', 'This origin is not allowed.'); return null }
    if (req.headers['x-csrf-token'] !== session.csrf) { fail(res, 403, 'CSRF_FAILED', 'The request proof is missing or out of date.'); return null }
  }
  if (capability && !user.capabilities.includes(capability)) { fail(res, 403, 'FORBIDDEN', 'This account does not have the required permission.'); return null }
  return { session, user, sid }
}

const DECIMAL = /^\d+(\.\d{1,2})?$/
const CASE_FIELDS = ['subject', 'description', 'business_reference', 'approved_hours', 'agreed_rate', 'work_start_date', 'work_end_date', 'expected_pay_cycle', 'ps_code', 'chartfield']
function validateCase(body) {
  const fields = {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { 'body': 'Send a JSON object.' }
  for (const k of Object.keys(body)) if (!CASE_FIELDS.includes(k)) fields[`body.${k}`] = 'This field is not accepted.'
  const req = (k, max) => { const v = body[k]; if (typeof v !== 'string' || !v.trim()) fields[`body.${k}`] = 'This field is required.'; else if (v.length > max) fields[`body.${k}`] = `Use ${max} characters or fewer.` }
  req('subject', 200); req('description', 2000)
  if (body.business_reference != null && body.business_reference !== '' && (typeof body.business_reference !== 'string' || body.business_reference.length > 100)) fields['body.business_reference'] = 'Use 100 characters or fewer.'
  for (const k of ['approved_hours', 'agreed_rate']) if (body[k] != null && body[k] !== '' && !DECIMAL.test(String(body[k]))) fields[`body.${k}`] = 'Enter a value of 0 or more.'
  const date = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
  for (const k of ['work_start_date', 'work_end_date']) if (body[k] && !date(body[k])) fields[`body.${k}`] = 'Enter a valid date.'
  if (body.work_start_date && body.work_end_date && !fields['body.work_start_date'] && !fields['body.work_end_date'] && body.work_end_date < body.work_start_date) fields['body.work_end_date'] = 'The end date cannot be before the start date.'
  return fields
}
const money = v => (v == null || v === '' ? null : Number(v).toFixed(2))
const orNull = v => (v == null || v === '' ? null : v)

function createCase(user, body) {
  const now = new Date().toISOString()
  const record = {
    id: cases.length + 1, payment_id: `AEA-2026-${String(cases.length + 1).padStart(6, '0')}`,
    subject: body.subject.trim(), description: body.description.trim(), business_reference: orNull(typeof body.business_reference === 'string' ? body.business_reference.trim() : body.business_reference),
    approved_hours: money(body.approved_hours), agreed_rate: money(body.agreed_rate),
    work_start_date: orNull(body.work_start_date), work_end_date: orNull(body.work_end_date), expected_pay_cycle: orNull(body.expected_pay_cycle),
    ps_code: orNull(body.ps_code), chartfield: orNull(body.chartfield), stage: STAGE, allowed_next_stages: ['Approved'],
    owner_user_id: user.id, owner_display_name: user.display_name, owner_active: true, is_blocked: false, open_blockers: [], source: 'manual_entry',
    created_by_user_id: user.id, created_at: now, updated_at: now, version: 1,
  }
  cases.push(record)
  return record
}

function listOf(params, page) {
  const q = (params.get('q') ?? '').toLowerCase(); const blocked = params.get('blocked'); const stage = params.get('stage'); const owner = params.get('owner_user_id')
  const items = cases.filter(c => (!q || [c.subject, c.payment_id, c.business_reference ?? ''].some(v => v.toLowerCase().includes(q)))
    && (!stage || c.stage === stage) && (!owner || c.owner_user_id === owner) && (blocked === null || blocked === '' || String(c.is_blocked) === blocked))
    .sort((x, y) => y.id - x.id)
  const limit = Number(params.get('limit') ?? 20); const offset = Number(params.get('offset') ?? 0)
  return page ? { items: items.slice(offset, offset + limit), total: items.length, limit, offset } : { items }
}

const readRaw = (req, limit) => new Promise(resolve => {
  const chunks = []; let size = 0
  req.on('data', c => { size += c.length; if (size <= limit) chunks.push(c) })
  req.on('end', () => resolve(Buffer.concat(chunks)))
})
const handleImports = createImports({ authenticate, fail, send, TEAM, createCase, readRaw, readJson: readBody })

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x')
  const path = url.pathname
  const method = req.method ?? 'GET'

  if (path === '/__mock/expire' && method === 'POST') { sessions.clear(); return send(res, 204) }
  if (path === '/__mock/fail-next' && method === 'POST') { failNext = url.searchParams.get('mode') ?? '503'; return send(res, 204) }
  if (path === '/__mock/reset' && method === 'POST') { sessions.clear(); cases.length = 0; keys.clear(); await handleImports(req, { writeHead() {}, end() {} }, '/__mock/reset-imports', 'POST'); accounts.forEach(a => { a.active = true; a.version = 1 }); failNext = null; caseFaults.clear(); return send(res, 204) }

  if (await handleImports(req, res, path, method)) return

  if (path === '/api/auth/login' && method === 'POST') {
    if (!ALLOWED_ORIGINS.has(req.headers.origin ?? '')) return fail(res, 403, 'ORIGIN_DENIED', 'This origin is not allowed.')
    const body = await readBody(req)
    const user = body && typeof body.username === 'string' && accounts.find(a => a.username === body.username)
    if (!body || typeof body.username !== 'string' || typeof body.password !== 'string' || Object.keys(body).some(k => !['username', 'password'].includes(k))) return fail(res, 422, 'VALIDATION_ERROR', 'Check the request fields.')
    if (!user || !user.active || body.password !== DEV_PASSWORD) return fail(res, 401, 'INVALID_CREDENTIALS', 'The username or password is not correct.')
    const sid = randomBytes(24).toString('hex'); const csrf = randomBytes(16).toString('hex')
    sessions.set(sid, { userId: user.id, csrf })
    return send(res, 200, identityOf(user), { 'Set-Cookie': [`donut-dev-session=${sid}; HttpOnly; Path=/; SameSite=Lax`, `donut-dev-csrf=${csrf}; Path=/; SameSite=Lax`] })
  }
  if (path === '/api/me' && method === 'GET') { const a = authenticate(req, res); return a && send(res, 200, identityOf(a.user)) }
  if (path === '/api/auth/logout' && method === 'POST') {
    const a = authenticate(req, res, { write: true }); if (!a) return
    sessions.delete(a.sid)
    return send(res, 204, undefined, { 'Set-Cookie': ['donut-dev-session=; Max-Age=0; Path=/', 'donut-dev-csrf=; Max-Age=0; Path=/'] })
  }

  if (path === '/__mock/fail-case' && method === 'POST') {
    const id = Number(url.searchParams.get('id')); const mode = url.searchParams.get('mode') ?? '503'
    caseFaults.set(id, mode === 'slow' ? { mode, ms: Number(url.searchParams.get('ms') ?? 1500) } : { mode, times: Number(url.searchParams.get('times') ?? 1) })
    return send(res, 204)
  }
  if (path === '/api/cases' && method === 'POST') {
    const a = authenticate(req, res, { write: true, capability: 'operations' }); if (!a) return
    const key = req.headers['idempotency-key']
    const body = await readBody(req)
    const fields = validateCase(body)
    if (typeof key !== 'string' || key.length < 8 || key.length > 100) fields['header.idempotency-key'] = 'Send a submission ID of 8 to 100 characters.'
    if (Object.keys(fields).length) return fail(res, 422, 'VALIDATION_ERROR', 'Check the request fields.', {}, fields)
    const mode = failNext; failNext = null
    if (mode === '503') return fail(res, 503, 'SERVICE_UNAVAILABLE', 'The change could not be saved.')
    const slot = `${a.user.id}:${key}`
    const prior = keys.get(slot)
    if (prior) {
      if (JSON.stringify(prior.body) !== JSON.stringify(body)) return fail(res, 409, 'IDEMPOTENCY_KEY_REUSED', 'This submission ID was used with different details.')
      return send(res, 200, cases[prior.caseId - 1])
    }
    const record = createCase(a.user, body)
    keys.set(slot, { body, caseId: record.id })
    if (mode === 'lost') return req.socket.destroy() // saved, but the reply never arrives
    return send(res, 201, record)
  }

  if (path === '/api/cases' && method === 'GET') {
    const a = authenticate(req, res, { capability: 'operations' }); if (!a) return
    return send(res, 200, listOf(url.searchParams, true))
  }
  if (path === '/api/cases/summary' && method === 'GET') {
    const a = authenticate(req, res, { capability: 'operations' }); if (!a) return
    const items = listOf(url.searchParams, false).items
    const stage_counts = {}; for (const c of items) stage_counts[c.stage] = (stage_counts[c.stage] ?? 0) + 1
    return send(res, 200, { total: items.length, stage_counts, blocked_count: items.filter(c => c.is_blocked).length })
  }
  if (path === '/api/cases/owners' && method === 'GET') {
    const a = authenticate(req, res, { capability: 'operations' }); if (!a) return
    return send(res, 200, accounts.filter(x => x.capabilities.includes('operations')).map(x => ({ user_id: x.id, display_name: x.display_name, active: x.active })))
  }

  const blockerMatch = /^\/api\/cases\/(\d+)\/blockers$/.exec(path)
  if (blockerMatch && method === 'POST') {
    const a = authenticate(req, res, { write: true, capability: 'operations' }); if (!a) return
    const found = cases[Number(blockerMatch[1]) - 1]
    if (!found) return fail(res, 404, 'NOT_FOUND', 'This case does not exist.')
    const body = await readBody(req)
    if (body?.expected_version !== found.version) return fail(res, 409, 'VERSION_CONFLICT', 'This case changed. Reload it.')
    const now = new Date().toISOString()
    const blocker = { id: found.open_blockers.length + 1, case_id: found.id, description: String(body.description ?? ''), created_by_user_id: a.user.id, created_at: now, updated_at: now, resolved_at: null, resolved_by_user_id: null, resolution_note: null, is_resolved: false, case_version: found.version + 1 }
    found.open_blockers.push(blocker); found.is_blocked = true; found.version++; found.updated_at = now
    return send(res, 201, blocker)
  }

  const caseMatch = /^\/api\/cases\/(\d+)(\/history)?$/.exec(path)
  if (caseMatch && method === 'GET') {
    const a = authenticate(req, res, { capability: 'operations' }); if (!a) return
    const found = cases[Number(caseMatch[1]) - 1]
    if (!found) return fail(res, 404, 'NOT_FOUND', 'This case does not exist.')
    const fault = !caseMatch[2] && caseFaults.get(found.id)
    if (fault?.mode === 'slow') await new Promise(resolve => setTimeout(resolve, fault.ms))
    else if (fault && fault.times > 0) { fault.times--; return fail(res, 503, 'SERVICE_UNAVAILABLE', 'The case could not be loaded.') }
    return send(res, 200, caseMatch[2] ? [{ id: `evt-${found.id}`, event_type: 'case.created', actor_user_id: found.created_by_user_id, actor_display_name: found.owner_display_name, occurred_at: found.created_at, case_version: 1, changes: {}, reason: null, details: {} }] : found)
  }

  if (path === '/api/accounts' && method === 'GET') { const a = authenticate(req, res, { capability: 'account_admin' }); return a && send(res, 200, accounts) }
  const status = /^\/api\/accounts\/([^/]+)\/status$/.exec(path)
  if (status && method === 'PATCH') {
    const a = authenticate(req, res, { write: true, capability: 'account_admin' }); if (!a) return
    const body = await readBody(req)
    const target = accounts.find(x => x.id === status[1])
    if (!target) return fail(res, 404, 'NOT_FOUND', 'No such account.')
    const reason = body && typeof body.reason === 'string' ? body.reason.trim() : ''
    if (!body || typeof body.active !== 'boolean' || !Number.isInteger(body.expected_version) || body.expected_version < 1 || !reason || reason.length > 2000 || Object.keys(body).some(k => !['active', 'expected_version', 'reason'].includes(k))) {
      return fail(res, 422, 'VALIDATION_ERROR', 'Check the request fields.', {}, { 'body.reason': 'A reason is required.' })
    }
    if (body.expected_version !== target.version) return fail(res, 409, 'VERSION_CONFLICT', 'The account was changed by someone else.')
    if (target.active === body.active) return fail(res, 409, 'ACCOUNT_STATE_UNCHANGED', 'The account is already in that state.')
    const admins = accounts.filter(x => x.active && x.capabilities.includes('account_admin'))
    if (!body.active && target.capabilities.includes('account_admin') && admins.length === 1) return fail(res, 409, 'LAST_ACTIVE_ADMIN', 'Keep at least one active administrator.')
    target.active = body.active; target.version += 1
    for (const [sid, s] of sessions) if (s.userId === target.id) sessions.delete(sid)
    const clear = !body.active && target.id === a.user.id ? { 'Set-Cookie': ['donut-dev-session=; Max-Age=0; Path=/', 'donut-dev-csrf=; Max-Age=0; Path=/'] } : {}
    return send(res, 200, target, clear)
  }
  fail(res, 404, 'NOT_FOUND', 'No such endpoint.')
})

server.listen(PORT, '127.0.0.1', () => console.log(`Mock DONUT API on http://127.0.0.1:${PORT} (development only)`))
