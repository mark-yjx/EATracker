import type { Kind, Values } from './api.ts'

export const policyNames: Record<Kind, string> = { review: 'Difference review', late_payment: 'Delayed-payment follow-up', ps_code: 'PS code' }
export function valueLines(value: Values): [string, string][] {
  if (value.kind === 'review') return [
    ['Amount basis', value.amount_basis === 'absolute_variance' ? 'Absolute payment difference' : value.amount_basis === 'actual_payment_amount' ? 'Actual Above EA payment amount' : 'Not configured'],
    ['Threshold', value.threshold === null || value.threshold === undefined ? 'Not configured' : `${value.currency ?? 'Currency unknown'} ${value.threshold}`],
    ['Boundary', value.boundary === 'greater_than' ? 'Strictly above threshold (>)' : value.boundary === 'greater_than_or_equal' ? 'At or above threshold (≥)' : 'Not configured'],
    ['Decision reference', value.confirmation_reference ?? 'Not supplied'],
  ]
  if (value.kind === 'late_payment') return [['Follow-up threshold', value.follow_up_after_days === null || value.follow_up_after_days === undefined ? 'Not configured' : `${value.follow_up_after_days} Sydney calendar days`], ['Boundary', 'Elapsed days strictly greater than the threshold (>)'], ['Date basis', 'Evidenced expected payment date; independent of payroll cutoff'], ['Decision reference', value.decision_reference ?? 'Not supplied']]
  return [['Required from stage', value.required_from_stage ? `${value.required_from_stage} and subsequent stages` : 'Optional — no mandatory stage'], ['Decision reference', value.decision_reference ?? 'Not supplied']]
}
export default function PolicyValues({ value }: { value: Values }) {
  return <dl className="policy-values">{valueLines(value).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
}

export function PolicyComparison({ before, after }: { before: Values; after: Values }) {
  const previous = new Map(valueLines(before))
  return <div className="policy-comparison"><table><caption className="sr-only">Exact policy values before and after this change</caption><thead><tr><th scope="col">Field</th><th scope="col">Current</th><th scope="col">Proposed</th></tr></thead><tbody>{valueLines(after).map(([label, value]) => <tr key={label} className={previous.get(label) !== value ? 'is-changed' : undefined}><th scope="row">{label}</th><td data-label="Current">{previous.get(label) ?? 'Not supplied'}</td><td data-label="Proposed">{value}{previous.get(label) !== value && <span className="policy-changed-label">Changed</span>}</td></tr>)}</tbody></table></div>
}
