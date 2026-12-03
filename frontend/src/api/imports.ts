import { ApiError, request } from './http.ts'

// Contract: docs/case-import-api.md (EA-40 preview and batch read; EA-41 confirmation).
// The browser only sends the file and the user's choices. Canonical values, statuses and conflict groups
// come from the server's stored preview, so nothing authoritative is worked out here.

export type ImportStatus = 'previewed' | 'expired' | 'confirmed'
export type RowStatus = 'ready' | 'choice_required' | 'duplicate' | 'conflict' | 'invalid'

export const IMPORT_FIELDS = [
  'payment_reference', 'subject', 'description', 'business_reference', 'approved_hours', 'agreed_rate',
  'work_start_date', 'work_end_date', 'expected_pay_cycle', 'ps_code', 'chartfield',
] as const
export type ImportField = (typeof IMPORT_FIELDS)[number]

/** Headers of the template, as the user sees them in the file. */
export const FIELD_LABELS: Record<ImportField, string> = {
  payment_reference: 'Payment Reference',
  subject: 'Title',
  description: 'Description',
  business_reference: 'SOW Reference',
  approved_hours: 'Approved Hours',
  agreed_rate: 'Agreed Rate',
  work_start_date: 'Work Start Date',
  work_end_date: 'Work End Date',
  expected_pay_cycle: 'Expected Pay Cycle',
  ps_code: 'PS Code',
  chartfield: 'Chartfield',
}

export const MAX_RECORDS = 100
export const MAX_FILE_BYTES = 1024 * 1024

export type ImportMatch = {
  row_id?: string | null
  row_number?: number | null
  case_id?: number | null
  payment_id?: string | null
}

export type ImportRow = {
  row_id: string
  row_number: number
  location: string
  cell_refs: Record<string, string>
  payment_reference: string | null
  status: RowStatus
  selectable: boolean
  selected_by_default: boolean
  conflict_group_id: string | null
  original: Record<string, string | null>
  values: Record<string, string | null>
  normalizations: { field: string; reason: string }[]
  errors: Record<string, string>
  matches: ImportMatch | null
  /** An existing Case with the same SOW Reference and Title; the row starts unticked. */
  possible_duplicate?: ImportMatch | null
  case_id: number | null
}

export type ConflictGroup = {
  group_id: string
  payment_reference: string
  row_ids: string[]
  row_numbers: number[]
}

export type ImportBatch = {
  id: string
  status: ImportStatus
  file_name: string
  file_format: 'csv' | 'xlsx'
  preview_version: number
  row_count: number
  counts: Record<RowStatus, number>
  conflict_groups: ConflictGroup[]
  rows: ImportRow[]
  created_at: string
  expires_at: string
  confirmed_at: string | null
  confirmed_by_user_id: string | null
  /** Implemented in section 9; row outcomes remain the screen's source for its detailed counts. */
  result: { created?: number; skipped?: number; rejected?: number } | null
}

/** What the user decided. A group missing from `choices` is unresolved and blocks confirmation. */
export type Selection = {
  excluded: string[]
  /** Group id -> the chosen row id, or null to leave the whole group out. */
  choices: Record<string, string | null>
}

export type ConfirmRequest = {
  preview_version: number
  excluded_row_ids: string[]
  group_choices: { group_id: string; row_id: string | null }[]
}

const encodeName = (name: string) => encodeURIComponent(name)

/** Upload the file as the raw body. Creates a preview only, never a Case. */
export function previewImport(file: File, signal?: AbortSignal): Promise<ImportBatch> {
  return request<ImportBatch>('POST', '/api/case-imports/preview', {
    file,
    signal,
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeName(file.name) },
  })
}

export const getImport = (id: string, signal?: AbortSignal) =>
  request<ImportBatch>('GET', `/api/case-imports/${encodeURIComponent(id)}`, { signal })

export const confirmImport = (id: string, body: ConfirmRequest) =>
  request<ImportBatch>('POST', `/api/case-imports/${encodeURIComponent(id)}/confirm`, { body })

export const TEMPLATE_FILES = [
  { href: '/import-templates/case-import-template.csv', label: 'CSV template', note: 'Empty, with the header row' },
  { href: '/import-templates/case-import-template.xlsx', label: 'Excel template', note: 'Cases and Instructions sheets' },
  { href: '/import-templates/example-cases.csv', label: 'CSV example', note: 'Six example rows' },
  { href: '/import-templates/example-cases.xlsx', label: 'Excel example', note: 'The same six rows' },
] as const

export type Guidance = { title: string; items: { where: string; message: string }[]; hint: string }

/** What to tell the user about a failed upload or read. Says what to correct and where. */
export function guidanceFor(error: unknown): Guidance {
  if (!(error instanceof ApiError)) {
    return { title: 'The service could not be reached.', items: [], hint: 'Nothing was confirmed. Check your connection, then open the import again instead of uploading the file twice.' }
  }
  const named = Object.entries(error.fields).map(([key, message]) => ({ where: whereOf(key), message }))
  switch (error.code) {
    case 'IMPORT_FILE_INVALID':
      return { title: error.message || 'The file cannot be used.', items: named, hint: 'Fix the file, then choose it again. Nothing was saved.' }
    case 'IMPORT_TOO_LARGE':
      return { title: `The file is too large: at most ${MAX_RECORDS} records and 1 MiB.`, items: [], hint: 'Split the file into smaller files and import them one at a time. The header row does not count.' }
    case 'IMPORT_UNSUPPORTED_TYPE':
      return { title: 'Only .csv and .xlsx files can be imported.', items: [], hint: 'In Excel, use File > Save As > CSV UTF-8 or Excel Workbook (.xlsx). Legacy .xls and macro workbooks are not supported.' }
    case 'FORBIDDEN':
      return { title: 'This account cannot import payments.', items: [], hint: 'Importing needs Operations access. Access is assigned by the system maintainer; ask your Supervisor to request it.' }
    case 'NOT_FOUND':
      return { title: 'This import could not be found.', items: [], hint: 'It may belong to another team or no longer exist. Start a new import.' }
    case 'SERVICE_UNAVAILABLE':
      return { title: 'The service is busy.', items: [], hint: 'Nothing was saved. Try again in a moment.' }
    default:
      return { title: error.message || 'The request failed.', items: named, hint: error.requestId ? `Reference for support: ${error.requestId}` : 'Try again, or start a new import.' }
  }
}

/** Turn "columns.Owner" or "sheets.Extra" into words. */
export function whereOf(key: string): string {
  if (key === 'file') return 'File'
  if (key.startsWith('columns.')) return `Column "${key.slice(8)}"`
  if (key === 'sheets') return 'Sheets'
  if (key.startsWith('sheets.')) return `Sheet "${key.slice(7)}"`
  return key
}
