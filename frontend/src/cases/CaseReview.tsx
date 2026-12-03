import { markdownText } from './Markdown.tsx'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { getCase, type CaseRecord } from '../api/caseDetails.ts'
import { ownerLabel } from '../api/cases.ts'
import { useReconciliation } from '../reconciliation/useReconciliation.ts'
import { comparisonLabels, displayVariance, reconciliationMoney } from '../reconciliation/view.ts'
import { formatDeadline } from '../ui/display.tsx'
import { businessTodayLabel } from '../dateTime.ts'
import { investigationLabel } from '../reconciliation/investigation.ts'
import Icon from '../ui/Icon.tsx'
import { attentionOf } from './inlineReview.ts'
import { caseDetailPath } from './routes.ts'
import { initials } from './workspaceList.ts'
import './case-preview.css'

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; record: CaseRecord }
const currentMinute = () => Math.floor(Date.now() / 60_000)

/** Read-only summary. All amounts, matches and due states come from the service. */
export default function CaseReview({ summary, regionId, showReasons = true, attention }: {
  summary: { id: number; subject: string; version: number | string }; regionId: string
  /** The workspace list shows the server's reasons above this summary, so it hides its own list. */
  showReasons?: boolean
  attention?: ReactNode
}) {
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  const review = useReconciliation(summary.id, `${summary.version}:${attempt}`)
  useEffect(() => {
    const controller = new AbortController()
    setLoad({ state: 'loading' })
    getCase(summary.id, controller.signal).then(record => {
      if (!controller.signal.aborted) setLoad({ state: 'ready', record })
    }).catch(cause => {
      if (!controller.signal.aborted) setLoad({ state: 'error', message: cause instanceof Error ? cause.message : 'The case could not be loaded.' })
    })
    return () => controller.abort()
  }, [summary.id, summary.version, review.scope, attempt])
  useEffect(() => {
    let minute = currentMinute()
    const refreshDate = () => {
      const next = currentMinute()
      if (next !== minute) { minute = next; setAttempt(n => n + 1) }
    }
    const timer = setInterval(refreshDate, 30_000)
    document.addEventListener('visibilitychange', refreshDate)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refreshDate) }
  }, [])

  const record = load.state === 'ready' ? load.record : null
  const action = record?.current_action
  const dueLabels = { no_deadline: 'No deadline set', due: 'Upcoming deadline', due_today: businessTodayLabel(), overdue: 'Overdue' }
  const snapshot = review.state.kind === 'ready' || review.state.kind === 'stale' ? review.state.snapshot : null
  const variance = snapshot ? displayVariance(snapshot) : null
  const latestFollowUp = review.data?.investigation.entries.at(-1)
  const reasons = record ? attentionOf(record).map(reason => reason.text) : []
  if (action?.due_state === 'due_today' || action?.due_state === 'overdue') reasons.push(`${dueLabels[action.due_state]}: ${markdownText(action.description)}`)
  if (snapshot) {
    if (variance && /[1-9]/.test(variance.amount) && !snapshot.difference_reviewed) reasons.push(`Payment difference ${reconciliationMoney(variance, true)}`)
    reasons.push(...snapshot.findings.filter(f => f.state === 'open' && f.id !== 'AMOUNT_DIFFERENCE').map(f => f.title))
    if (review.state.kind === 'stale') reasons.push('Saved payment comparison is out of date.')
    if (!variance && !snapshot.findings.length) reasons.push('Payment difference is not established by the available evidence.')
  }
  if (latestFollowUp && latestFollowUp.status !== 'accepted_difference') reasons.push(investigationLabel(latestFollowUp))
  const status = snapshot ? comparisonLabels[!variance && ['equal', 'under', 'over', 'missing'].includes(snapshot.comparison.kind) ? 'unknown' : snapshot.comparison.kind] : null
  const followUp = latestFollowUp ? latestFollowUp.status === 'accepted_difference' && latestFollowUp.review_of_id && !snapshot?.difference_reviewed ? 'Earlier approval · current comparison needs review' : investigationLabel(latestFollowUp) : review.data ? 'Not yet investigated' : 'Unavailable'
  const hasDifference = !!variance && /[1-9]/.test(variance.amount)
  return <section id={regionId} className="case-review case-preview" role="region" aria-label={`Review of ${summary.subject}`} aria-busy={load.state === 'loading'}>
    {load.state === 'loading' && <p className="case-review-status" role="status"><span className="mini-spinner" />Loading case…</p>}
    {load.state === 'error' && <div className="case-review-status is-error" role="alert"><span>{load.message}</span><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></div>}
    {record && <>
      <div className="preview-task-grid">
        <div className="preview-task">
          <div className="preview-task-heading"><h3>Current task</h3><a className="button primary preview-open" href={caseDetailPath(summary.id)}>Open case<Icon name="arrow" size={16} /></a></div>
          <p className={`preview-task-text ${action ? '' : 'is-unavailable'}`}>{action === undefined ? 'Action information unavailable' : action === null ? 'No current action' : markdownText(action.description)}</p>
          <div className="preview-responsibility"><span className="preview-avatar" aria-hidden="true">{initials(record.owner_display_name)}</span><span><span className="preview-meta-label">Owner</span> {ownerLabel(record)}</span></div>
        </div>
        <div className={`preview-deadline ${action?.due_state === 'overdue' ? 'is-overdue' : ''}`}>
          <span className="preview-due-label"><Icon name="clock" size={16} />{action?.due_state ? dueLabels[action.due_state] : action ? 'Action deadline' : 'Action deadline not applicable'}</span>
          {action?.deadline && <time dateTime={action.deadline}>{formatDeadline(action.deadline)}</time>}
          {action?.deadline_source && <details className="preview-source"><summary>Deadline source</summary><p>Source: {action.deadline_source}</p></details>}
        </div>
      </div>
      {attention}
      <div className="preview-payment" aria-label="Saved payment comparison">
        <div className="preview-payment-heading"><h3>Saved Above EA comparison</h3></div>
        {review.state.kind === 'loading' && <p role="status">Loading payment comparison…</p>}
        {(review.state.kind === 'error' || review.state.kind === 'unavailable') && <p role={review.state.kind === 'error' ? 'alert' : undefined}>{review.state.explanation} <button className="link" onClick={review.refresh}>Retry comparison</button></p>}
        {snapshot && <>
          <p className={`preview-comparison-state ${hasDifference && !snapshot.difference_reviewed ? 'needs-review' : ''}`}>{review.state.kind === 'stale' ? 'Earlier result — ' : ''}{status?.label}{snapshot.difference_reviewed && ' · Difference approved; amount retained'}</p>
          <dl className="preview-amounts">
            <div><dt>Expected</dt><dd>{reconciliationMoney(snapshot.expected.amount)}</dd></div>
            <div><dt>Actual</dt><dd>{reconciliationMoney(snapshot.actual.amount)}</dd></div>
            <div className={hasDifference && !snapshot.difference_reviewed ? 'needs-review' : ''}><dt>Variance <span>(Actual − Expected)</span></dt><dd>{reconciliationMoney(variance, true)}</dd></div>
          </dl>
          <p className="preview-payment-source">Above EA supplement · {snapshot.coverage.status} coverage · saved calculation v{snapshot.expected.calculation_version ?? 'unknown'}</p>
        </>}
        <div className="preview-follow-up"><Icon name={latestFollowUp?.status === 'pending_review' ? 'shield' : 'comment'} size={15} /><p>Finance follow-up: {followUp}</p></div>
      </div>
      {showReasons && <div className="preview-attention"><h3>Needs attention</h3>
        {reasons.length ? <ul className="case-review-reasons">{[...new Set(reasons)].map(reason => <li key={reason}><Icon name="warning" size={14} /><span>{reason}</span></li>)}</ul>
          : <p>{snapshot && review.state.kind === 'ready' ? 'No attention reasons in the available saved evidence.' : 'Payment attention is unknown until a comparison is available.'}</p>}
      </div>}
      <details className="preview-context"><summary>Case description & references</summary>
        <p className="case-review-description">{record.description}</p>
        <dl className="preview-identifiers"><div><dt>Payment ID</dt><dd>{record.payment_id}</dd></div>{record.import_reference && <div><dt>Imported as</dt><dd>{record.import_reference}</dd></div>}{record.business_reference && <div><dt>Business reference</dt><dd>{record.business_reference}</dd></div>}</dl>
      </details>
    </>}
    {!record && <a className="button primary preview-fallback-open" href={caseDetailPath(summary.id)}>Open case<Icon name="arrow" size={16} /></a>}
  </section>
}
