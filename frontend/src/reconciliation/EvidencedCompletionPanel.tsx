import NoteField from '../ui/NoteField.tsx'
import { useCallback, useEffect, useState } from 'react'
import type { LifecycleActions, LifecycleServices } from './workflow.ts'
import { useFinancialOperation } from './useFinancialOperation.ts'
import OperationFeedback from './OperationFeedback.tsx'
import { useToast } from '../ui/Toast.tsx'

export default function EvidencedCompletionPanel({ caseId, caseVersion, evidenceRevision, services, scope, locked = false, onChanged, guided = false, caseStage }: { caseId: number; caseVersion: number; evidenceRevision?: object; services: LifecycleServices; scope: string; locked?: boolean; onChanged?: () => void; guided?: boolean; caseStage?: string }) {
  const [actions, setActions] = useState<LifecycleActions | null>(null)
  const [loadedEvidenceRevision, setLoadedEvidenceRevision] = useState<object | undefined>()
  const [error, setError] = useState('')
  const [reason, setReason] = useState('')
  const [reopenReason, setReopenReason] = useState('')
  const [evidence, setEvidence] = useState<string[]>([])
  const [invalidatePayment, setInvalidatePayment] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const toast = useToast()
  const changed = useCallback(() => { setActions(null); setEvidence([]); setAttempt(n => n + 1); onChanged?.() }, [onChanged])
  const succeeded = useCallback((kind: string) => {
    if (kind === 'complete') toast({ variant: 'reconciled', message: `Case #${caseId} is complete. All reconciliation checks are saved.` })
  }, [caseId, toast])
  const operation = useFinancialOperation(`${scope}:completion`, services, changed, succeeded)
  useEffect(() => {
    const controller = new AbortController(); setActions(null); setEvidence([]); setInvalidatePayment(false); setError('')
    services.lifecycle?.(controller.signal).then(value => { if (!controller.signal.aborted) { if (value.case_id !== caseId || value.case_version !== caseVersion) throw new Error('Completion eligibility is out of date. Reload the Case.'); setActions(value); setLoadedEvidenceRevision(evidenceRevision) } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Eligibility unavailable.') })
    return () => controller.abort()
  // Allocations and comparisons can change without incrementing the Case
  // version. Refresh eligibility from the latest reconciliation read as well.
  }, [services, caseId, caseVersion, evidenceRevision, attempt])
  return <section className={`workflow-panel${guided ? ' journey-completion-form' : ''}`} aria-label="Evidenced payment and reconciliation completion"><h3>Confirm final payment and completion</h3>
    {!actions && !error && <p>Checking payment eligibility…</p>}
    {error && <p role="alert">{error}</p>}
    {actions && <form onSubmit={event => event.preventDefault()}><fieldset disabled={locked || operation.blocked || actions.case_version !== caseVersion || loadedEvidenceRevision !== evidenceRevision}>
      {(!guided || caseStage !== 'Paid') && <p>{actions.record_paid.explanation}</p>}{(!guided || caseStage === 'Paid') && <p>{actions.complete.explanation}</p>}
      {(!guided || caseStage !== 'Paid') && actions.record_paid.evidence.map(item => <label key={item.id} className="journey-evidence-choice"><input type="checkbox" value={item.id} checked={evidence.includes(item.id)} onChange={event => setEvidence(previous => event.target.checked ? [...previous, item.id] : previous.filter(id => id !== item.id))} />{item.label}</label>)}
      <NoteField label="Completion evidence / reason" title="Completion note" caseId={caseId} value={reason} onChange={setReason} disabled={locked || operation.blocked || actions.case_version !== caseVersion || loadedEvidenceRevision !== evidenceRevision} />
      <div className={guided ? 'journey-submit' : 'workflow-actions'}>{(!guided || caseStage !== 'Paid') && <button className={`button${guided ? ' primary' : ''}`} type="button" disabled={operation.actionBlocked("record_paid") || !actions.record_paid.allowed || !services.recordPaid || !evidence.length} onClick={() => void operation.run(id => services.recordPaid!({ operation_id: id, expected_version: caseVersion, evidence_ids: evidence, action_code: 'record_final_payment', reason: reason.trim() }), 'record_paid')}>Record payment</button>}
        {(!guided || caseStage === 'Paid') && <button className="button primary" type="button" disabled={operation.actionBlocked("complete") || !actions.complete.allowed || !services.complete} onClick={() => void operation.run(id => services.complete!({ operation_id: id, expected_version: caseVersion, action_code: 'complete_reconciliation', reason: reason.trim() }), 'complete')}>Mark as reconciled</button>}</div>
      {actions.reopen?.allowed && services.reopen && <div><p>{actions.reopen.explanation}</p><NoteField label="Reason for reopening" caseId={caseId} value={reopenReason} onChange={setReopenReason} required disabled={locked || operation.blocked || actions.case_version !== caseVersion || loadedEvidenceRevision !== evidenceRevision} />
        {actions.reopen.can_invalidate_payment && <label><input type="checkbox" checked={invalidatePayment} onChange={event => setInvalidatePayment(event.target.checked)} />The evidence no longer establishes final payment; return to Payroll Processing.</label>}
        <button className="button" type="button" disabled={operation.actionBlocked("reopen") || !actions.reopen.allowed || !services.reopen || !reopenReason.trim()} onClick={() => void operation.run(id => services.reopen!({ operation_id: id, expected_version: caseVersion, reason: reopenReason.trim(), payment_invalidated: invalidatePayment }), 'reopen')}>Reopen reconciliation with a reason</button>
      </div>}
    </fieldset></form>}
    <OperationFeedback operation={operation} />
  </section>
}
