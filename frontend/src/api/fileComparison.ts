import { request } from './http.ts'

export const FILE_FIELDS = ['payment_id', 'reference', 'employee_id', 'name', 'program', 'ps_code', 'chartfield', 'amount', 'currency', 'amount_basis', 'period_start', 'period_end'] as const
export type FileField = typeof FILE_FIELDS[number]
export const FILE_LABELS: Record<FileField, string> = { payment_id: 'Payment ID', reference: 'Payment reference', employee_id: 'Employee ID / zID', name: 'Name', program: 'Program', ps_code: 'PS Code', chartfield: 'Chartfield', amount: 'Amount', currency: 'Currency', amount_basis: 'Amount basis', period_start: 'Period start', period_end: 'Period end' }
export type AmountScope = 'payment' | 'summary' | 'unconfirmed'
export type FileRow = { id: string; location: string; file_name?: string; values: Partial<Record<FileField, string>>; amount_scope?: AmountScope }
export type FileTable = { name: string; headers: string[]; suggested_mapping: Partial<Record<FileField, number>>; rows: { id: string; location: string; cells: string[]; issues: string[] }[] }
export type FileInspection = { file_name: string; sha256: string; tables: FileTable[]; warnings: string[]; page_text: string[] }
export type ReviewedFile = { file_name: string; sha256: string; reviewed: true; rows: FileRow[] }
export type ManualGroup = { expected_ids: string[]; actual_ids: string[]; reason: string }
export type FileComparisonInput = { expected: ReviewedFile | ReviewedFile[]; actual: ReviewedFile | ReviewedFile[]; match_fields: ('payment_id' | 'reference')[]; match_mode?: 'all' | 'any_unique'; manual_groups: ManualGroup[] }
export type FileStatus = 'matched' | 'difference' | 'needs_review' | 'ambiguous' | 'missing_actual' | 'unexpected_actual'
export type FileComparisonRow = { id: string; status: FileStatus; expected_ids: string[]; actual_ids: string[]; expected_amount: string | null; actual_amount: string | null; difference: string | null; currency: string | null; reasons: string[]; fields: Partial<Record<FileField, { expected: string[]; actual: string[] }>>; method: string; reason: string }
export type FileComparison = { rows: FileComparisonRow[]; summary: Record<FileStatus, number>; expected_count: number; actual_count: number }

export async function inspectComparisonFile(file: File, signal?: AbortSignal) {
  const format = file.name.toLowerCase().split('.').pop()
  if (!['csv', 'xlsx', 'pdf'].includes(format ?? '')) throw new Error('Choose a CSV, Excel (.xlsx) or PDF file.')
  if (!file.size || file.size > 1024 * 1024) throw new Error('Choose a non-empty file up to 1 MiB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return request<FileInspection>('POST', '/api/file-comparison/inspect', { body: { file_name: file.name, file_format: format, content_base64: btoa(binary) }, signal })
}
export const compareFiles = (body: FileComparisonInput, signal?: AbortSignal) => request<FileComparison>('POST', '/api/file-comparison/compare', { body, signal })

/** Match the server's file-index namespace; original IDs remain in each reviewed source. */
export function comparisonRows(source: ReviewedFile | ReviewedFile[]): FileRow[] {
  return Array.isArray(source)
    ? source.flatMap((file, index) => file.rows.map(row => ({ ...row, id: `f${index}:${row.id}`, file_name: file.file_name })))
    : source.rows.map(row => ({ ...row, file_name: source.file_name }))
}

/** Quote every cell and neutralise spreadsheet formula prefixes, including whitespace. */
export function comparisonCsv(result: FileComparison, input: FileComparisonInput) {
  const expected = new Map(comparisonRows(input.expected).map(row => [row.id, row]))
  const actual = new Map(comparisonRows(input.actual).map(row => [row.id, row]))
  const files = (ids: string[], rows: Map<string, FileRow>) => [...new Set(ids.map(id => rows.get(id)?.file_name ?? ''))].join(' | ')
  const values = (ids: string[], rows: Map<string, FileRow>, field?: FileField) => ids.map(id => field ? rows.get(id)?.values[field] ?? '' : rows.has(id) ? `${rows.get(id)?.file_name} · ${rows.get(id)?.location}` : id).join(' | ')
  const records: (string | null)[][] = [['Status', 'Expected file', 'Actual file', 'Expected rows', 'Actual rows', 'Expected total', 'Actual total', 'Actual minus expected', 'Currency', 'Match method', 'Manual reason', 'Findings', ...FILE_FIELDS.flatMap(field => [`Expected ${FILE_LABELS[field]}`, `Actual ${FILE_LABELS[field]}`])],
    ...result.rows.map(row => [row.status, files(row.expected_ids, expected), files(row.actual_ids, actual), values(row.expected_ids, expected), values(row.actual_ids, actual), row.expected_amount, row.actual_amount, row.difference, row.currency, row.method, row.reason, row.reasons.join(' | '), ...FILE_FIELDS.flatMap(field => [values(row.expected_ids, expected, field), values(row.actual_ids, actual, field)])])]
  return '\uFEFF' + records.map(row => row.map(value => { const text = value ?? ''; return `"${(/^[\s]*[=+\-@]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"` }).join(',')).join('\r\n')
}
