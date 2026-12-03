// Presentation model, not an agreed API wire contract. The reconciliation service
// supplies the amounts and findings; this module never matches or totals payments.
import { formatMoney } from '../money.ts'

export type Money = { amount: string; currency: string }
export type ComparisonKind = 'equal' | 'under' | 'over' | 'missing' | 'unknown' | 'partial' | 'ambiguous'
export type PaymentBasis = 'above_ea' | 'agreed_amount' | 'base_ea'
export type SourceRow = {
  id: string
  source: string
  source_row: string
  reference: string
  paid_on: string | null
  amount: Money | null
  allocation: 'included' | 'candidate' | 'excluded'
  explanation: string
}
export type Finding = {
  id: string
  title: string
  explanation: string
  blocking: boolean
  state: 'open' | 'reviewed'
  source_row_ids: string[]
}
export type ReconciliationSnapshot = {
  difference_reviewed?: boolean
  data_origin: 'synthetic' | 'supplied'
  case_id: number
  payment_reference: string
  run_id: string
  run_version: number
  generated_at: string
  expected: {
    amount: Money | null
    basis: PaymentBasis | null
    calculation_version: number | null
    rule_version: string | null
  }
  actual: { amount: Money | null; basis: PaymentBasis | null; source: string | null }
  comparison: {
    kind: ComparisonKind
    variance: Money | null
    explanation: string
    rule_version: string | null
    tolerance: Money | null
  }
  coverage: {
    status: 'complete' | 'partial' | 'unknown'
    period: string | null
    cutoff: string | null
    explanation: string
  }
  sources: SourceRow[]
  findings: Finding[]
}
export type ReconciliationViewState =
  | { kind: 'loading' }
  | { kind: 'unavailable'; explanation: string }
  | { kind: 'error'; explanation: string }
  | { kind: 'ready'; snapshot: ReconciliationSnapshot }
  | { kind: 'stale'; snapshot: ReconciliationSnapshot; explanation: string }

export const basisLabels: Record<PaymentBasis, string> = {
  above_ea: 'Above EA supplement',
  agreed_amount: 'Total agreed payment',
  base_ea: 'Base EA payment',
}

export const comparisonLabels: Record<ComparisonKind, { label: string; tone: 'ok' | 'attention' | 'pending' }> = {
  equal: { label: 'Amounts match', tone: 'ok' },
  under: { label: 'Below expected', tone: 'attention' },
  over: { label: 'Above expected', tone: 'attention' },
  missing: { label: 'No payment in complete coverage', tone: 'attention' },
  unknown: { label: 'Comparison not available', tone: 'pending' },
  partial: { label: 'Awaiting complete coverage', tone: 'pending' },
  ambiguous: { label: 'Match needs review', tone: 'attention' },
}

/** Format supplied decimal strings without rounding, coercing null or losing cents. */
export function reconciliationMoney(value: Money | null, signed = false): string {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value.amount) || !/^[A-Z]{3}$/.test(value.currency)) return 'Not available'
  return formatMoney(value.amount, { currency: value.currency, signed }) ?? 'Not available'
}

// Missing, partial and ambiguous data must not acquire a definitive numeric
// variance through a display fallback. The service must provide comparable data.
export function displayVariance(snapshot: ReconciliationSnapshot): Money | null {
  if (snapshot.expected.basis !== 'above_ea' || snapshot.actual.basis !== 'above_ea' || !snapshot.expected.amount || !snapshot.actual.amount) return null
  if (snapshot.coverage.status !== 'complete') return null
  if (['unknown', 'partial', 'ambiguous'].includes(snapshot.comparison.kind)) return null
  const variance = snapshot.comparison.variance
  if (!variance || variance.currency !== snapshot.expected.amount.currency || variance.currency !== snapshot.actual.amount.currency) return null
  if ([variance, snapshot.expected.amount, snapshot.actual.amount].some(amount => reconciliationMoney(amount) === 'Not available')) return null
  return variance
}
