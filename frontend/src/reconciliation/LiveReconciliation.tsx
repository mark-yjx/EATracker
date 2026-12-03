import { getReconciliation, recordInvestigation, reviewInvestigation } from '../api/reconciliation.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { useCallback, useMemo, useState } from 'react'
import { createLifecycleServices, createWorkflowServices } from './workflowServices.ts'
import FieldComparisonPanel, { fallbackComparison } from './FieldComparisonPanel.tsx'
import AllocationPanel from './AllocationPanel.tsx'
import EvidencedCompletionPanel from './EvidencedCompletionPanel.tsx'
import ReconciliationPanel from './ReconciliationPanel.tsx'
import InvestigationPanel from './InvestigationPanel.tsx'
import PaymentAssessmentCard from './PaymentAssessmentCard.tsx'
import CheckRow from './CheckRow.tsx'
import { selectPaymentOption } from './assessment.ts'
import PaymentChoice from './PaymentChoice.tsx'
import { subtractDecimal } from '../money.ts'
import { useReconciliation } from './useReconciliation.ts'
import { displayVariance, reconciliationMoney } from './view.ts'

export type PaymentTask = 'evidence' | 'allocate' | 'complete' | 'followup'

export default function LiveReconciliation({ caseId, revision, locked = false, onChanged, onEditPSCode, guidedTask, onTaskChange, onDraftDirtyChange, caseStage, expectedAmount }: {
  caseId: number; revision: string | number; locked?: boolean; onChanged?: () => void; onEditPSCode?: () => void
  guidedTask?: PaymentTask; onTaskChange?: (task: PaymentTask) => void; onDraftDirtyChange?: (dirty: boolean) => void; caseStage?: string
  /** Saved Above EA text; shown before a payment comparison exists so nobody has to recall it. */
  expectedAmount?: string | null
}) {
  const review = useReconciliation(caseId, revision)
  const identity = useOptionalAuth()?.identity
  const snapshot = review.data?.snapshot
  const [selection, setSelection] = useState<{ caseId: number; paymentId: string } | null>(() => {
    const paymentId = new URLSearchParams(window.location.search).get('payment_source')
    return paymentId ? { caseId, paymentId } : null
  })
  const [draftDirty, setDraftDirty] = useState(false)
  const [caseAmount, setCaseAmount] = useState<{ amount: string; draft: boolean } | null>(null)
  const [taskChoice, setTaskChoice] = useState({ caseId, value: 'evidence' })
  const [followupCase, setFollowupCase] = useState<number | null>(null)
  const task = guidedTask ?? (taskChoice.caseId === caseId ? taskChoice.value : 'evidence')
  const taskFlow = !!guidedTask || !!review.data?.assessment
  const options = review.data?.workflow_options ?? []
  const selected = selectPaymentOption(options, snapshot?.sources.filter(source => source.allocation === 'included').map(source => source.id) ?? [], selection?.caseId === caseId ? selection.paymentId : undefined)
  const advertised = selected?.workflow ?? (options.length === 0 ? review.data?.workflow : undefined)
  const workflow = useMemo(() => {
    try { return advertised ? createWorkflowServices(advertised) : null } catch { return null }
  }, [advertised])
  const lifecycle = useMemo(() => createLifecycleServices(caseId), [caseId])
  // Capabilities and the Case route can change without changing the actor or shared payment.
  const actorScope = `${identity?.user.id ?? ''}:${identity?.operations_team_id ?? ''}`
  const caseScope = `${actorScope}:case:${caseId}`
  const changed = useCallback(() => { review.refresh(); onChanged?.() }, [review.refresh, onChanged])
  const actionsLocked = locked || review.pending || review.state.kind === 'loading' || review.state.kind === 'error'
  const noFollowup = !actionsLocked && review.data?.assessment?.freshness === 'current' && review.data.assessment.state === 'no_open_exception'
  const dirtyChanged = useCallback((dirty: boolean) => { setDraftDirty(dirty); onDraftDirtyChange?.(dirty) }, [onDraftDirtyChange])
  const choose = (paymentId: string) => {
    if (draftDirty && !window.confirm('Switch payment source and discard unsaved allocation edits? Your server-saved draft is retained.')) return
    setSelection({ caseId, paymentId }); setCaseAmount(null); dirtyChanged(false)
  }
  // Only a uniquely matched, usable Above EA source suggests an amount: its own available balance, never the expected amount.
  const suggestedAmount = selected?.relation === 'identifier' && selected.reliable && !selected.issues?.length && selected.usable && selected.amount_basis === 'above_ea_supplement' && selected.available?.currency === 'AUD' && /[1-9]/.test(selected.available.amount) ? selected.available.amount : undefined
  const expected = review.data?.detail_comparison?.expected_amount ?? (snapshot && review.state.kind === 'ready' ? snapshot.expected.amount : null)
  const draft = caseAmount?.draft && /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(caseAmount.amount) ? { amount: caseAmount.amount, currency: selected?.amount?.currency ?? expected?.currency ?? 'AUD' } : null
  const draftDifference = draft && expected && expected.currency === draft.currency ? subtractDecimal(draft.amount, expected.amount) : null
  return <section id="case-payment-review" className={`case-section${guidedTask ? ' journey-payment' : ''}`} data-payment-task={task} tabIndex={-1} aria-label="Payment review">
    {guidedTask && (draft ? <dl className="journey-payment-amounts is-draft"><div><dt>Expected</dt><dd>{expected ? reconciliationMoney(expected) : expectedAmount ?? 'Not calculated'}</dd></div><div><dt>For this Case · draft</dt><dd>{reconciliationMoney(draft)}</dd></div><div><dt>Difference · draft</dt><dd>{draftDifference === null ? 'Not comparable' : reconciliationMoney({ amount: draftDifference, currency: draft.currency }, true)}</dd></div></dl>
      : snapshot ? <dl className="journey-payment-amounts"><div><dt>Expected</dt><dd>{reconciliationMoney(review.state.kind === 'ready' ? snapshot.expected.amount : null)}</dd></div><div><dt>Allocated</dt><dd>{reconciliationMoney(review.state.kind === 'ready' ? snapshot.actual.amount : null)}</dd></div><div><dt>Difference</dt><dd>{reconciliationMoney(review.state.kind === 'ready' ? displayVariance(snapshot) : null, true)}</dd></div></dl>
      : <dl className="journey-payment-amounts"><div><dt>Expected</dt><dd>{expectedAmount ?? 'Not calculated'}</dd></div><div><dt>Allocated</dt><dd>None yet</dd></div><div><dt>Difference</dt><dd>Not compared</dd></div></dl>)}
    {guidedTask && review.state.kind === 'stale' && <p className="journey-payment-alert">{review.state.explanation}</p>}
    {review.data?.assessment && (!guidedTask || task === 'evidence') && <PaymentAssessmentCard value={review.data.assessment} pending={actionsLocked} />}
    {onEditPSCode && (!guidedTask || task === 'evidence') && review.data?.assessment?.reasons.some(reason => reason.code === 'PS_CODE_NOT_RECORDED') && <button className="button" disabled={actionsLocked} onClick={onEditPSCode}>Add PS code</button>}
    {taskFlow && !guidedTask && <nav className="payment-tasks" aria-label="Payment tasks">{[['evidence', 'Review evidence'], ['allocate', 'Allocate or correct'], ['complete', 'Confirm completion'], ['followup', 'Follow up or review']].map(([value, label]) => <button type="button" className={task === value ? 'button primary' : 'button'} aria-pressed={task === value} aria-expanded={task === value} aria-controls={`payment-task-${caseId}-${value}`} key={value} onClick={() => { setTaskChoice({ caseId, value }); if (value === 'followup') setFollowupCase(caseId) }}>{label}</button>)}</nav>}
    <div className="payment-task-panel" data-task="evidence" id={`payment-task-${caseId}-evidence`} hidden={taskFlow && task !== 'evidence'}>
    <details open={!taskFlow || undefined}><summary>Amounts, source evidence and history</summary><ReconciliationPanel state={review.state} onRefresh={review.refresh} /></details>
    {(review.data?.detail_comparison || snapshot) && <FieldComparisonPanel value={review.data?.detail_comparison ? { ...review.data.detail_comparison, current: review.data.detail_comparison.current && review.state.kind === 'ready' } : fallbackComparison(snapshot!)} caseId={caseId} />}
    {guidedTask && <div className="journey-submit"><button className="button" onClick={changed}>Refresh payment checks</button><button className="button primary" onClick={() => onTaskChange?.('allocate')}>Review source allocation</button></div>}
    </div>
    <div className="payment-task-panel" data-task="allocate" id={`payment-task-${caseId}-allocate`} hidden={taskFlow && task !== 'allocate'}>
    <PaymentChoice options={options} selected={selected} caseId={caseId} locked={actionsLocked} onSelect={choose} onRefresh={review.refresh} onFollowUp={guidedTask ? () => onTaskChange?.('followup') : undefined} />
    {workflow && identity && <AllocationPanel key={`${caseScope}:${selected?.payment_id ?? 'default'}`} compact={!!guidedTask} services={workflow} scope={actorScope} actorId={identity.user.id} locked={actionsLocked} onDirtyChange={dirtyChanged} onChanged={changed} comparisonCaseId={caseId} comparisonCaseVersion={review.data?.detail_comparison?.case_version} expectedPaymentId={selected?.payment_id} suggestedAmount={suggestedAmount} onCaseAmountChange={setCaseAmount} />}
    </div>
    <div className="payment-task-panel" data-task="complete" id={`payment-task-${caseId}-complete`} hidden={taskFlow && task !== 'complete'}>
    {identity && review.data?.detail_comparison && <EvidencedCompletionPanel key={`${caseScope}:completion`} guided={!!guidedTask} caseStage={caseStage} caseId={caseId} caseVersion={review.data.detail_comparison.case_version} evidenceRevision={review.data} services={lifecycle} scope={caseScope} locked={actionsLocked} onChanged={changed} />}
    </div>
    <div className="payment-task-panel" data-task="followup" id={`payment-task-${caseId}-followup`} hidden={taskFlow && task !== 'followup'}>
    {noFollowup && <CheckRow>No difference to follow up</CheckRow>}
    <details className={guidedTask ? 'journey-open-form' : undefined} open={!!guidedTask || !noFollowup || undefined}><summary>Follow-up and review history</summary>
    {snapshot && review.data && (!!guidedTask || !taskFlow || followupCase === caseId) && <InvestigationPanel key={`${review.scope}:${caseId}`}
      compact={!!guidedTask}
      caseId={caseId}
      historyOnly={noFollowup}
      initial={review.data.investigation} run={{ id: snapshot.run_id, version: snapshot.run_version }}
      acceptanceCurrent={!!snapshot.difference_reviewed}
      canAcceptDifference={!!review.data.permissions.can_accept_difference}
      canReviewDifference={!noFollowup && !locked && review.state.kind === 'ready' && !!review.data.permissions.can_review_difference}
      currentUserId={identity?.user.id}
      canRecord={!noFollowup && !locked && review.state.kind === 'ready' && review.data.permissions.can_record_investigation}
      onSave={async submission => { const result = await recordInvestigation(caseId, submission); changed(); return result }}
      onReview={async (entryId, submission) => { const result = await reviewInvestigation(caseId, entryId, submission); changed(); return result }}
      onReload={async () => {
        const latest = await getReconciliation(caseId)
        review.refresh()
        return latest.investigation
      }} />}
    </details>
    </div>
  </section>
}
