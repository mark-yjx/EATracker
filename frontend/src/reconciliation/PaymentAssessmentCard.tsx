import type { PaymentAssessment } from './assessment.ts'
import { assessmentLabels } from './assessment.ts'
import { basisLabels, reconciliationMoney } from './view.ts'
import CheckRow from './CheckRow.tsx'

export default function PaymentAssessmentCard({ value, pending = false }: { value: PaymentAssessment; pending?: boolean }) {
  const current = !pending && value.freshness === 'current'
  if (!pending && value.state === 'not_due' && value.freshness === 'not_compared') return <section className="payment-assessment" aria-label="Current payment assessment"><h3>Awaiting payment stage</h3>{value.reasons.map(reason => <p key={reason.code}>{reason.message}</p>)}</section>
  if (current && ['no_open_exception', 'not_due'].includes(value.state) && value.reasons.every(reason => reason.kind === 'information')) return <section className="payment-assessment" aria-label="Current payment assessment"><CheckRow>{assessmentLabels[value.state]}</CheckRow><details><summary>View assessment basis</summary><p>{value.amount_basis && value.amount_basis in basisLabels ? basisLabels[value.amount_basis as keyof typeof basisLabels] : 'Amount basis not established'} · Policy {value.policy_version}</p>{value.reasons.map(reason => <p key={reason.code}>{reason.message}</p>)}</details></section>
  return <section className={`payment-assessment assessment-${pending ? 'pending_verification' : value.state}`} aria-label="Current payment assessment">
    <h3>{pending ? 'Refreshing payment evidence' : assessmentLabels[value.state]}</h3>
    <dl className="workflow-summary">
      <div><dt>Expected</dt><dd>{reconciliationMoney(current ? value.expected : null)}</dd></div>
      <div><dt>Actual allocated</dt><dd>{reconciliationMoney(current ? value.actual : null)}</dd></div>
      {value.actual && /[1-9]/.test(value.actual.amount) && <div><dt>Difference</dt><dd>{reconciliationMoney(current ? value.variance : null, true)}</dd></div>}
    </dl>
    {!pending && <ul>{value.reasons.filter(reason => reason.kind !== 'information').map(reason => <li key={reason.code}>{reason.message}</li>)}</ul>}
    {!pending && value.next_action && <p><strong>Next: {value.next_action.label}</strong></p>}
    <details><summary>Assessment basis and information</summary>
      <p>{value.amount_basis && value.amount_basis in basisLabels ? basisLabels[value.amount_basis as keyof typeof basisLabels] : 'Amount basis not established'} · Policy {value.policy_version} · Case version {value.case_version} · {value.freshness.replace('_', ' ')}</p>
      <ul>{value.reasons.filter(reason => reason.kind === 'information').map(reason => <li key={reason.code}>{reason.message}</li>)}</ul>
      <p>A clear assessment does not record final payment or complete reconciliation.</p>
    </details>
  </section>
}
