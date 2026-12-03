import type { IconName } from '../ui/Icon.tsx'
import type { Kind, Revision } from './api.ts'

export const policyDescriptions: Record<Kind, string> = {
  review: 'Which payment amounts require a review.',
  late_payment: 'When an expected payment needs follow-up.',
  ps_code: 'When a PS code becomes mandatory.',
}
export const policyIcons: Record<Kind, IconName> = { review: 'compare', late_payment: 'clock', ps_code: 'file' }
export const policyStatus: Record<Revision['status'], string> = {
  unconfigured: 'Not configured', effective: 'In effect', scheduled: 'Scheduled', superseded: 'Superseded',
}

export function policyHighlight(revision: Revision): { value: string; context: string } {
  const value = revision.values
  if (revision.status === 'unconfigured') return { value: 'Not configured', context: 'An authorised rule has not been recorded.' }
  if (revision.kind === 'review') return {
    value: value.threshold == null ? 'Not configured' : `${value.currency ?? 'Currency unknown'} ${value.threshold}`,
    context: `${value.amount_basis === 'absolute_variance' ? 'Absolute payment difference' : value.amount_basis === 'actual_payment_amount' ? 'Actual Above EA payment amount' : 'Amount basis not configured'} · ${value.boundary === 'greater_than' ? 'Above (>)' : value.boundary === 'greater_than_or_equal' ? 'At or above (≥)' : 'Boundary not configured'}`,
  }
  if (revision.kind === 'late_payment') return {
    value: value.follow_up_after_days == null ? 'Not configured' : `${value.follow_up_after_days} ${value.follow_up_after_days === 1 ? 'day' : 'days'}`,
    context: 'Follow up when elapsed Sydney calendar days exceed this threshold.',
  }
  return { value: value.required_from_stage || 'Optional', context: value.required_from_stage ? 'Required from this stage onwards.' : 'No mandatory stage.' }
}
