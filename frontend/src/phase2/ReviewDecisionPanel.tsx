import type { ReviewEvaluation } from './contracts.ts'
import './phase2.css'

export default function ReviewDecisionPanel({ value, caseId, caseVersion }: { value: ReviewEvaluation; caseId: number; caseVersion: number }) {
  const stale = value.caseId !== caseId || value.caseVersion !== caseVersion
  return <section className="surface phase2-panel" aria-label="Additional review">
    <h2>Additional review</h2>
    {stale ? <p role="alert">This review decision is out of date. Refresh the Case before relying on it.</p> : <>
      <strong>{value.decision === 'required' ? 'Additional review required' : value.decision === 'not_required' ? 'Below the review threshold — payment differences still need Supervisor review' : 'Review rule awaiting confirmation'}</strong>
      <p>{value.explanation}</p>
      {value.evaluatedAmount !== null && <p>Evaluated amount: {value.currency} {value.evaluatedAmount}</p>}
      {value.independentReviewer && <p>A different authorised reviewer must complete the review.</p>}
    </>}
  </section>
}
