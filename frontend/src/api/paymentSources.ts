import { request } from './http.ts'
import type { PaymentAssessment } from '../reconciliation/assessment.ts'

// Payment-source work queue (Phase 3 R25, R28, R32). Published integration contract, see docs/phase3/source-queue-contract.md:
// 02 owns the source progress, 03 owns Archive and owner state. Only this file knows the path and field names.

export type MatchingState = 'matched' | 'uncertain' | 'conflict' | 'missing_data' | 'not_compared'
export type AmountState = 'agrees' | 'differs' | 'accepted_difference' | 'not_comparable'
export type HandlingState = 'none' | 'needs_evidence' | 'in_review' | 'accepted' | 'resolved'

export type SourceCase = {
  assessment?: PaymentAssessment
  case_id: number
  payment_id: string
  subject: string
  stage: string
  /** Exact decimal string. */
  allocated_amount: string
  matching: MatchingState
  amount: AmountState
  handling: HandlingState
  reconciled: boolean
  archived: boolean
  owner_display_name: string | null
  owner_needs_assignment: boolean
  /** The original due date or instant, never reset by Archive or Restore. */
  original_due_date: string | null
}

export type PaymentSource = {
  assessment?: Pick<PaymentAssessment, 'state'> & { reasons: { code: string; kind: string }[] }
  id: string
  source_name: string
  source_context: string
  amount_basis: string
  coverage_status: 'complete' | 'partial' | 'unknown'
  currency: string | null
  payment_date: string | null
  /** Exact decimal strings; unallocated is null when the source amount cannot be used. */
  total_amount: string | null
  allocated_amount: string
  unallocated_amount: string | null
  usable: boolean
  issues: string[]
  cases: SourceCase[]
}

export type SourceView = 'actionable' | 'all'
export type PaymentSourceList = { items: PaymentSource[]; total: number; limit: number; offset: number; assessment_counts?: Record<PaymentAssessment['state'], number>; unlinked_sources?: number }

export const SOURCE_PAGE = 20

export const loadPaymentSources = (view: SourceView, offset: number, signal?: AbortSignal) =>
  request<PaymentSourceList>('GET', `/api/payment-sources?view=${view}&limit=${SOURCE_PAGE}&offset=${offset}`, { signal })
