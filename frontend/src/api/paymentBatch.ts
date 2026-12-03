import { request } from './http.ts'

// Batch reconciliation (client feedback 13 Nov 2026): every payment against every Case, exceptions first.
// Only this file knows the path and field names of /api/payment-batch.

export type BatchStatus = 'unmatched' | 'needs_review' | 'source_issue' | 'difference' | 'ready' | 'unverified' | 'matched' | 'reconciled'

export type BatchCase = {
  case_id: number; payment_id: string; subject: string; stage: string; archived: boolean
  /** Exact decimal strings; null when unknown. `difference` is received minus expected. */
  expected: string | null; allocated: string | null; difference: string | null
}

export type BatchPayment = {
  payment_id: string; source_name: string; row: string; paid_on: string | null
  amount: string | null; currency: string | null
  duplicate_warning?: string
  references: Partial<Record<'payment_reference' | 'internal_payment_id' | 'recipient_zid' | 'program' | 'ps_code' | 'chartfield' | 'business_reference', string>>
  status: BatchStatus; reasons: string[]; cases: BatchCase[]; match_case_id: number | null
}

export type UnpaidCase = BatchCase & { expected_payment_date: string | null; late: boolean; days_since_expected: number | null; ps_code_missing: boolean }

export type BatchOverview = {
  evaluated_at: string
  payments: BatchPayment[]
  summary: Record<BatchStatus, { count: number; amount: string }>
  investigate_count: number
  cases_without_payment: UnpaidCase[]
  cases_without_payment_expected: string
}

export type BatchMatchResult = { results: { payment_id: string; outcome: 'compared' | 'allocated' | 'skipped'; message: string; case_id?: number; retained?: boolean }[]; allocated: number; skipped: number }
export type BatchCompleteResult = { results: { case_id: number; outcome: 'reconciled' | 'paid' | 'skipped'; message: string }[]; reconciled: number; skipped: number }
export type BatchReconcileResult = { matching: BatchMatchResult; completion: BatchCompleteResult; already_reconciled: number[] }

export const loadBatchOverview = (signal?: AbortSignal) => request<BatchOverview>('GET', '/api/payment-batch', { signal })
export const matchPayments = (operationId: string, paymentIds: string[]) =>
  request<BatchMatchResult>('POST', '/api/payment-batch/match', { body: { operation_id: operationId, payment_ids: paymentIds } })
export const completeCases = (operationId: string, caseIds: number[]) =>
  request<BatchCompleteResult>('POST', '/api/payment-batch/complete', { body: { operation_id: operationId, case_ids: caseIds } })
export const reconcilePayments = (operationId: string, paymentIds: string[]) =>
  request<BatchReconcileResult>('POST', '/api/payment-batch/reconcile', { body: { operation_id: operationId, payment_ids: paymentIds } })
