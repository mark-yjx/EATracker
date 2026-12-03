import { useEffect, useState, type ReactNode } from 'react'
import type { CaseRecord } from '../api/caseDetails.ts'
import type { CaseAvailability, Phase2Services, ReviewEvaluation } from './contracts.ts'
import { usePhase2Services } from './Phase2Provider.tsx'
import CaseAvailabilityPanel from './CaseAvailabilityPanel.tsx'
import ReviewDecisionPanel from './ReviewDecisionPanel.tsx'
import CaseHistory from '../cases/CaseHistory.tsx'
import LiveReconciliation from '../reconciliation/LiveReconciliation.tsx'
import RetainedCaseRecords from './RetainedCaseRecords.tsx'
import CommentsPanel from '../cases/CommentsPanel.tsx'
import { workspaceReturnPath } from '../cases/routes.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { displayValue, fields } from '../cases/details.ts'
import { formatDate } from '../dateTime.ts'
import DelayDetailsPanel from './DelayDetailsPanel.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'

const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The request failed.'

type ReviewDialogProps = { reviewOpen?: boolean; onReviewClose?: () => void }

function ConnectedCase({ record, services, children, locked, reviewOpen, onReviewClose }: { record: CaseRecord; services: Phase2Services; children: ReactNode; locked: boolean } & ReviewDialogProps) {
  const [availability, setAvailability] = useState<CaseAvailability | null>(() => services.availabilityFromRecord?.(record) ?? null)
  const [evaluation, setEvaluation] = useState<ReviewEvaluation | null>(null)
  const [error, setError] = useState('')
  const [reviewError, setReviewError] = useState('')
  const [restored, setRestored] = useState(false)
  const userId = useOptionalAuth()?.identity?.user.id ?? ''
  const [acknowledged, setAcknowledged] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [localReviewOpen, setLocalReviewOpen] = useState(false)
  const open = reviewOpen ?? localReviewOpen
  useEffect(() => { if (open) setAttempt(n => n + 1) }, [open])
  useEffect(() => {
    const controller = new AbortController()
    setAvailability(previous => services.availabilityFromRecord?.(record) ?? (previous?.version === record.version ? previous : null)); setEvaluation(null); setError(''); setReviewError('')
    const availabilityRequest = services.availabilityFromRecord ? Promise.resolve(services.availabilityFromRecord(record)) : services.getAvailability(record.id, controller.signal)
    availabilityRequest.then(value => {
      if (controller.signal.aborted) return
      if (value.caseId !== record.id || value.version !== record.version || value.originalStage !== record.stage) throw new Error('Case status and details are from different versions. Reload the Case before continuing.')
      setAvailability(value)
    }).catch(cause => { if (!controller.signal.aborted) setError(errorMessage(cause)) })
    if (!(record.archived ?? record.deprecated)) services.getReviewEvaluation(record.id, controller.signal).then(value => { if (!controller.signal.aborted) setEvaluation(value) })
      .catch(cause => { if (!controller.signal.aborted) setReviewError(errorMessage(cause)) })
    return () => controller.abort()
  }, [services, record.id, record.version, record.stage, record.deprecated, record.archived, attempt])
  if (acknowledged) return <section className="surface phase2-panel" role="status"><h1>Case marked Archived</h1><p>The original stage, evidence and Update history are permanently retained.</p><a className="button" href={workspaceReturnPath()}>Back to workspace</a></section>
  if (restored) return <section className="surface phase2-panel" role="status"><h1>Case restored</h1><p>Deadlines, ownership and financial checks are re-evaluated when the Case reopens.</p><a className="button primary" href={window.location.href}>Open restored Case</a></section>
  if (error) return <section className="surface phase2-panel" role="alert"><h1>Case status unavailable</h1><p>{error}</p><a className="button" href={window.location.href}>Reload Case</a></section>
  if (!availability) return <p role="status">Loading Case status…</p>
  return <>
    {availability.state === 'deprecated' ? <>
      <CaseAvailabilityPanel value={availability} services={services} onChange={latest => { if (latest.state === 'active') setRestored(true); else setAvailability(latest) }} />
      <section className="surface phase2-panel" aria-label="Archived Case details">
        <a className="back-link" href={workspaceReturnPath()}>Back to workspace</a>
        <h1>{record.subject}</h1><p>{record.description}</p>
        <p>Payment ID: {record.payment_id}</p><p>Original business stage: <strong>{availability.originalStage}</strong></p>
        <p>These details are read-only.</p>
        <dl className="phase2-facts">{fields.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{['work_start_date', 'work_end_date'].includes(key) && record[key] ? formatDate(record[key]!) : displayValue(record[key], key)}</dd></div>)}</dl>
      </section>
      {services.availabilityFromRecord && <RetainedCaseRecords caseId={record.id} />}
      <LiveReconciliation caseId={record.id} revision={availability.version} locked />
      <DelayDetailsPanel record={record} locked onRecord={() => {}} />
      {services.availabilityFromRecord && <CommentsPanel id={record.id} userId={userId} active readOnly message={errorMessage} />}
      <CaseHistory id={record.id} version={availability.version} message={errorMessage} />
    </> : <>
      {children}
      {reviewOpen === undefined && <button className="button" type="button" aria-haspopup="dialog" onClick={() => setLocalReviewOpen(true)}>Review and retention</button>}
      <ResponsiveDialog open={open} title="Review and retention" onClose={() => { setLocalReviewOpen(false); onReviewClose?.() }} wide>
      <CaseAvailabilityPanel value={availability} services={services} onChange={latest => { if (latest.state === 'deprecated') setAcknowledged(true); else if (latest.version !== record.version) setError('The Case changed. Reload to review its latest details.'); else setAvailability(latest) }} onAcknowledged={() => setAcknowledged(true)} locked={locked} />
      {evaluation && <ReviewDecisionPanel value={evaluation} caseId={record.id} caseVersion={record.version} />}
      <button className="button" onClick={() => setAttempt(n => n + 1)}>Refresh review decision</button>
      {reviewError && <section className="surface phase2-panel" role="alert"><h2>Additional review unavailable</h2><p>{reviewError}</p><p>Existing review requirements remain in effect.</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry review decision</button></section>}
      </ResponsiveDialog>
    </>}
  </>
}

/** Without an approved adapter the existing production Case flow is preserved. */
export default function CasePhase2Boundary({ record, children, locked = false, ...review }: { record: CaseRecord; children: ReactNode; locked?: boolean } & ReviewDialogProps) {
  const services = usePhase2Services()
  // A newer version must update permissions without remounting the working forms.
  // In particular, a 409 refresh keeps the operator's evidence and correction draft.
  return services ? <ConnectedCase key={record.id} record={record} services={services} locked={locked} {...review}>{children}</ConnectedCase> : <>{children}</>
}
