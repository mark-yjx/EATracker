import { useEffect, useMemo, useState } from 'react'
import Icon from '../ui/Icon.tsx'
import { loadPaymentSources, SOURCE_PAGE, type PaymentSourceList, type SourceView } from '../api/paymentSources.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import AllocationPanel from '../reconciliation/AllocationPanel.tsx'
import { createPaymentWorkflowServices } from '../reconciliation/workflowServices.ts'
import HelpPopover from '../ui/HelpPopover.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import PaymentSourceTable from './PaymentSourceTable.tsx'
import '../phase2/phase2.css'
import './payment-sources.css'

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'Payment sources could not be loaded.'

/** Payment sources and the Cases they fund. Each Case keeps its own result; the source is never done just because its money is allocated. */
export default function PaymentSources({ revision }: { revision: number }) {
  const initial = new URLSearchParams(window.location.search)
  const identity = useOptionalAuth()?.identity
  const [paymentId, setPaymentId] = useState(() => initial.get('payment_id') ?? '')
  const [draftDirty, setDraftDirty] = useState(false)
  const workflow = useMemo(() => { try { return paymentId ? createPaymentWorkflowServices(paymentId) : null } catch { return null } }, [paymentId])
  const changePayment = (id: string) => { if (draftDirty && !window.confirm('Leave this payment and discard unsaved allocation edits? Your server-saved draft is retained.')) return; setPaymentId(id); setDraftDirty(false) }
  const [view, setView] = useState<SourceView>(() => initial.get('source_view') === 'all' ? 'all' : 'actionable')
  const [offset, setOffset] = useState(() => { const value = Number(initial.get('offset') ?? 0); return Number.isSafeInteger(value) && value >= 0 ? value : 0 })
  const [page, setPage] = useState<PaymentSourceList | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const returnTo = `/?${new URLSearchParams({ view: 'workspace', queue: 'sources', source_view: view, offset: String(offset) })}`
  useEffect(() => {
    window.history.replaceState(null, '', paymentId ? `${returnTo}&payment_id=${encodeURIComponent(paymentId)}` : returnTo)
  }, [returnTo, paymentId])
  useEffect(() => {
    const controller = new AbortController()
    setPage(null); setError('')
    loadPaymentSources(view, offset, controller.signal).then(value => { if (!controller.signal.aborted) setPage(value) }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)) })
    return () => controller.abort()
  }, [view, offset, attempt, revision])
  const counts = page?.assessment_counts
  return <section className="payment-sources ps-page" aria-label="Payment sources">
    <header className="ps-head">
      <div className="ps-heading-title"><h2>Payment sources</h2><HelpPopover title="About payment sources">Each row is one payment source. Expand its details to see the linked Cases and their individual checks. Fully allocated money does not mean the Cases are reconciled.</HelpPopover></div>
      <div className="ps-head-actions"><a className="button" href="/?view=imports&source=email"><Icon name="comment" size={15} />Review received email</a><a className="button primary" href="/?view=imports&source=payments"><Icon name="upload" size={16} />Upload payment evidence</a></div>
    </header>
    <div className="ps-toolbar">
      <div className="ps-switch" role="group" aria-label="Payment source view">
        <button type="button" aria-pressed={view === 'actionable'} onClick={() => { setView('actionable'); setOffset(0) }}>Needs action</button>
        <button type="button" aria-pressed={view === 'all'} onClick={() => { setView('all'); setOffset(0) }}>All sources</button>
      </div>
      {page && <p className="ps-total" role="status">{page.total} {page.total === 1 ? 'source' : 'sources'}{view === 'actionable' ? (page.total === 1 ? ' needs action' : ' need action') : ''}</p>}
    </div>
    {page && counts && <dl className="ps-stats" aria-label="Case assessment counts">
      <div className="is-action"><dt><span className="ps-warning-emoji" aria-hidden="true">⚠️</span>Cases need action</dt><dd>{counts.needs_action}</dd></div>
      <div className="is-verify"><dt><span className="ps-warning-emoji" aria-hidden="true">⚠️</span>Cases to verify</dt><dd>{counts.pending_verification}</dd></div>
      <div className="is-ok"><dt><AnimatedCheck size={18} />Cases without exceptions</dt><dd>{counts.no_open_exception + counts.not_due}</dd></div>
      <div className="is-unlinked"><dt>Unlinked sources</dt><dd>{page.unlinked_sources ?? 0}</dd></div>
    </dl>}
    <ResponsiveDialog open={!!paymentId} title="Allocation workspace" wide onClose={() => changePayment('')}>
    {paymentId && <section className="ps-workspace" aria-label="Selected payment source">
      {workflow && identity ? <AllocationPanel key={`${identity.user.id}:${identity.operations_team_id}:${paymentId}`} services={workflow} scope={`${identity.user.id}:${identity.operations_team_id}`} actorId={identity.user.id} expectedPaymentId={paymentId} onDirtyChange={setDraftDirty} onChanged={() => setAttempt(n => n + 1)} /> : <p role="alert">This payment workspace is unavailable. Check the source and your Operations access.</p>}
    </section>}
    </ResponsiveDialog>
    {error && <div className="ps-error" role="alert"><span className="ps-warning-emoji" aria-hidden="true">⚠️</span><span>{error}</span><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry payment sources</button></div>}
    {!page && !error && <div className="ps-loading" aria-hidden="true">{[0, 1, 2].map(index => <div key={index} className="ps-skeleton"><span /><span /><span /><span /></div>)}</div>}
    {!page && !error && <p className="sr-only" role="status">Loading payment sources…</p>}
    {page && <>
      {!page.items.length && <div className="ps-empty"><Icon name="check" size={20} /><p>{view === 'actionable' ? 'Nothing needs action. Choose All sources to see every record.' : 'No payment sources yet. Upload payment evidence to start.'}</p></div>}
      {page.items.length > 0 && <PaymentSourceTable sources={page.items} returnTo={returnTo} onOpen={changePayment} />}
      {(offset > 0 || offset + page.items.length < page.total) && <nav aria-label="Payment source pagination" className="ps-pages"><button className="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - SOURCE_PAGE))}>Previous</button><span>Page {Math.floor(offset / SOURCE_PAGE) + 1}</span><button className="button" disabled={offset + page.items.length >= page.total} onClick={() => setOffset(offset + SOURCE_PAGE)}>Next</button></nav>}
    </>}
  </section>
}
