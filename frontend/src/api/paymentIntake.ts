import { request } from './http.ts'

// Actual-payment evidence previews (Phase 3 package 03). A preview never creates a payment, a Case or a Paid state.

export type AmountBasis = 'above_ea_supplement' | 'total_pay' | 'base_ea' | 'unknown'
export type Coverage = 'complete' | 'partial' | 'unknown'
export type PaymentRowStatus = 'new' | 'repeat' | 'source_conflict' | 'possible_duplicate' | 'invalid'

export type SourceContext = {
  source_name: string
  source_context: string
  source_kind: 'synthetic' | 'supplied'
  amount_basis: AmountBasis
  currency: string | null
  period_start: string | null
  period_end: string | null
  cutoff_at: string | null
  coverage_status: Coverage
}

export type PaymentCaseMatch = { case_id: number; payment_id: string; evidence: string[]; conflicts: string[] }

export type PaymentRow = {
  row_id: string
  row_number: number
  location: string
  status: PaymentRowStatus
  selectable: boolean
  selected_by_default: boolean
  /** A possible duplicate needs an explicit keep-separate decision before it can be confirmed. */
  requires_decision: boolean
  original: Record<string, string | null>
  values: Record<string, string | null>
  normalizations: Record<string, string>[]
  errors: Record<string, string>
  issues: string[]
  provenance: Record<string, unknown>
  external_row_id: string | null
  reliable_identity: boolean
  match_payment_id: string | null
  similar_payment_ids: string[]
  similar_row_numbers: number[]
  case_matches: PaymentCaseMatch[]
  decision: string | null
  actual_payment_id: string | null
}

export type PaymentPreview = SourceContext & {
  id: string
  status: 'previewed' | 'confirmed' | 'expired'
  file_name: string
  file_format: string
  source_sha256: string
  email_message_id: string | null
  review_note: string | null
  row_count: number
  counts: Record<string, number>
  rows: PaymentRow[]
  created_at: string
  expires_at: string
  confirmed_at: string | null
  import_id: string | null
}

export type PaymentConfirm = { selected_row_ids: string[]; keep_separate_row_ids: string[] }

export const MAX_PAYMENT_FILE_BYTES = 1_000_000

/** Binary-safe base64 without building one huge string from spread arguments. */
export function toBase64(bytes: Uint8Array): string {
  let text = ''
  for (let start = 0; start < bytes.length; start += 0x8000) text += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
  return btoa(text)
}

export async function previewPaymentFile(context: SourceContext, file: File, signal?: AbortSignal): Promise<PaymentPreview> {
  const lower = file.name.toLowerCase()
  const file_format = lower.endsWith('.xlsx') ? 'xlsx' : 'csv'
  const content_base64 = toBase64(new Uint8Array(await file.arrayBuffer()))
  return request<PaymentPreview>('POST', '/api/payment-intake/previews', { body: { ...context, file_name: file.name, file_format, content_base64 }, signal })
}

export type PaymentFileInspection = {
  file_name: string
  row_count: number
  detected: Partial<Record<'currency' | 'period_start' | 'period_end', string>>
  needs_review: Record<string, string>
  previous_source: { source_name: string; source_context: string } | null
}

export async function inspectPaymentFile(file: File, signal?: AbortSignal): Promise<PaymentFileInspection> {
  const content_base64 = toBase64(new Uint8Array(await file.arrayBuffer()))
  return request<PaymentFileInspection>('POST', '/api/payment-intake/inspect', {
    body: { file_name: file.name, file_format: file.name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv', content_base64 }, signal,
  })
}

export const getPaymentPreview = (id: string, signal?: AbortSignal) =>
  request<PaymentPreview>('GET', `/api/payment-intake/${encodeURIComponent(id)}`, { signal })

export const confirmPayments = (id: string, body: PaymentConfirm) =>
  request<PaymentPreview>('POST', `/api/payment-intake/${encodeURIComponent(id)}/confirm`, { body })

export const PAYMENT_TEMPLATE_HREF = '/api/payment-intake/template.csv'
export const paymentPreviewUrl = (id: string) => `/?view=imports&source=payments&payment_batch=${encodeURIComponent(id)}`

/** Template fields in column order, as 03 reads them. */
export const PAYMENT_FIELDS = [
  ['transaction_id', 'Transaction ID'], ['payment_reference', 'Payment Reference'], ['internal_payment_id', 'Internal Payment ID'], ['payroll_ticket', 'Payroll Ticket'],
  ['recipient_zid', 'Employee zID'], ['program', 'Program'], ['ps_code', 'PS Code'], ['chartfield', 'Chartfield'], ['business_reference', 'SOW Reference'], ['amount', 'Amount'],
  ['currency', 'Currency'], ['payment_date', 'Payment Date'], ['period_start', 'Period Start'], ['period_end', 'Period End'], ['completion', 'Payment Completion'],
] as const

export type EmailPaymentPreview = { source_sha256: string; extraction_version: string; rows: { candidate_id: string; values: Record<string, string | null> }[]; review_note: string }
export const previewPaymentEmail = (messageId: string, context: SourceContext, body: EmailPaymentPreview) =>
  request<PaymentPreview>('POST', `/api/payment-intake/email/${encodeURIComponent(messageId)}/previews`, { body: { ...context, ...body } })
