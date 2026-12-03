import type { Money } from './view.ts'

export type PaymentAssessment = {
  state: 'needs_action' | 'pending_verification' | 'no_open_exception' | 'not_due'
  reasons: { code: string; message: string; kind: 'action' | 'pending' | 'information' }[]
  freshness: 'not_compared' | 'stale' | 'current'
  case_version: number; comparison_version: number | null
  expected: Money | null; actual: Money | null; variance: Money | null
  amount_basis: string | null; policy_version: number; evaluated_at: string
  next_action: { code: string; label: string; href: string } | null
}
export const assessmentLabels: Record<PaymentAssessment['state'], string> = {
  needs_action: 'Payment needs action', pending_verification: 'Verify payment evidence',
  no_open_exception: 'No open payment exception', not_due: 'Payment not yet due',
}

/**
 * A team-wide source list is not evidence that its first row belongs to this Case.
 * Preselect only an explicit choice, the one payment already allocated to this Case,
 * or the one payment whose typed identifier matches with nothing conflicting.
 * Name similarity, import order and equal amounts never choose a payment.
 */
export function selectPaymentOption<T extends { payment_id: string; relation?: string; reliable?: boolean; issues?: string[] }>(options: T[], includedIds: string[], explicit?: string): T | undefined {
  if (explicit !== undefined) return options.find(option => option.payment_id === explicit)
  const related = options.filter(option => includedIds.includes(option.payment_id))
  if (related.length) return related.length === 1 ? related[0] : undefined
  const linked = options.filter(option => option.relation === 'identifier')
  return linked.length === 1 && linked[0].reliable && !linked[0].issues?.length ? linked[0] : undefined
}
