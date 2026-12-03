import type { MatchingState, AmountState, HandlingState, PaymentSource, SourceCase } from '../api/paymentSources.ts'

// How a payment source and its Cases are read in the work queue. Pure functions, so the rules are tested without a browser.

/** Exact money: a decimal string in minor units, never a float. */
export function cents(value: string | null): bigint | null {
  if (value === null) return null
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) return null
  const amount = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0')
  return match[1] ? -amount : amount
}

export const isArchivedWork = (item: SourceCase): boolean => item.archived && !item.reconciled

/** Archived work stays in the queue and needs a Supervisor to Restore it before any Case write. */
export const restoreRequired = (source: PaymentSource): SourceCase[] => source.cases.filter(isArchivedWork)

export type Outcome = { reconciled: boolean; label: string }

/**
 * Money being all allocated is not reconciliation. A source is complete only when every linked Case is reconciled,
 * nothing is left unallocated, the source is usable and fully covered, and no archived work is outstanding.
 */
export function sourceOutcome(source: PaymentSource): Outcome {
  const total = source.cases.length
  const done = source.cases.filter(item => item.reconciled).length
  const left = cents(source.unallocated_amount)
  if (!source.usable) return { reconciled: false, label: 'Source cannot be used yet' }
  if (total === 0) return { reconciled: false, label: 'No Case is linked yet' }
  if (done === total && left === 0n && source.coverage_status === 'complete' && !restoreRequired(source).length) return { reconciled: true, label: `Reconciled · all ${total} ${total === 1 ? 'Case' : 'Cases'}` }
  return { reconciled: false, label: `In progress · ${done} of ${total} ${total === 1 ? 'Case' : 'Cases'} reconciled` }
}

/** The actionable default: anything unfinished, unallocated, uncertain or awaiting Restore. */
export function isActionable(source: PaymentSource): boolean {
  if (source.assessment) return ['needs_action', 'pending_verification'].includes(source.assessment.state)
    || restoreRequired(source).length > 0 || source.cases.some(item => item.owner_needs_assignment)
  const left = cents(source.unallocated_amount)
  return !sourceOutcome(source).reconciled || (left !== null && left !== 0n) || source.issues.length > 0
}

const MATCHING: Record<MatchingState, string> = { matched: 'Matched', uncertain: 'Uncertain match', conflict: 'Match conflict', missing_data: 'Data missing', not_compared: 'Not compared' }
const AMOUNT: Record<AmountState, string> = { agrees: 'Amount agrees', differs: 'Amount differs', accepted_difference: 'Difference accepted', not_comparable: 'Cannot compare' }
const HANDLING: Record<HandlingState, string> = { none: 'No handling needed', needs_evidence: 'Needs evidence', in_review: 'In review', accepted: 'Accepted', resolved: 'Resolved' }

/** Matching, amount and handling stay separate; an accepted difference keeps its amount result. */
export const caseStates = (item: SourceCase): { matching: string; amount: string; handling: string } => ({ matching: MATCHING[item.matching], amount: AMOUNT[item.amount], handling: HANDLING[item.handling] })

/** Needs, in plain words, for one linked Case. Ownership is never invented. */
export function caseNeeds(item: SourceCase): string[] {
  const needs: string[] = []
  if (isArchivedWork(item)) needs.push('Archived: a Supervisor must Restore this Case before it can be changed')
  if (item.owner_needs_assignment) needs.push('Needs assignment')
  for (const reason of item.assessment?.reasons ?? []) if (reason.kind !== 'information') needs.push(reason.message)
  return needs
}

export function unallocatedText(source: PaymentSource): string {
  const left = cents(source.unallocated_amount)
  if (left === null) return 'Unallocated amount unknown'
  return left === 0n ? 'Fully allocated' : `${source.unallocated_amount} ${source.currency ?? ''} unallocated`.trim()
}
