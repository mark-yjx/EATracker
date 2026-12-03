import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { getCase, getCaseHistory, type CaseRecord, type HistoryEvent } from '../api/caseDetails.ts'
import { getCasePayroll, getPayrollCycles, selectPayrollCycle, type CasePayroll, type Cycle } from '../api/payroll.ts'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { DraftReview, FieldError, fieldErrorProps, responseFields, writeFailure, type WriteFailure } from '../ui/formRecovery.tsx'
import './coordination.css'
import { formatDeadline, formatDate } from '../ui/display.tsx'
import { businessTodayLabel } from '../dateTime.ts'
import { ApiError } from '../api/http.ts'

export default function CasePayrollPanel({ record, locked, onRecord, editRequest = 0, compact = false }: { record: CaseRecord; locked: boolean; onRecord: (record: CaseRecord) => void; editRequest?: number; compact?: boolean }) {
  const auth = useOptionalAuth()
  const identity = auth?.identity
  const canOperate = auth === null || !!identity?.capabilities.includes('operations')
  const [data, setData] = useState<CasePayroll | null>(null)
  const [cycles, setCycles] = useState<Cycle[]>([])
  const [editing, setEditing] = useState(false)
  const [cycleId, setCycleId] = useState('')
  const [reason, setReason] = useState('')
  const [version, setVersion] = useState(record.version)
  const [error, setError] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<WriteFailure | null>(null)
  const [reviewData, setReviewData] = useState<{ record: CaseRecord; risk: CasePayroll; history: HistoryEvent[] } | null>(null)
  const pending = useRef<{ cycleId: string | null; reason: string; version: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const epoch = useRef(0)
  const handledEditRequest = useRef(0)
  useEffect(() => {
    if (!editRequest || editRequest === handledEditRequest.current || !data) return
    handledEditRequest.current = editRequest
    if (editing) return
    setEditing(true)
    if (pending.current && review) return
    setVersion(record.version); setCycleId(data.cycle?.id ?? ''); setReason(''); setReview(null); setReviewData(null); setFields({}); setError(''); pending.current = null
  }, [editRequest, data, editing, record.version, review])
  useEffect(() => () => { ++epoch.current }, [])
  useUnsavedChanges(editing)
  useEffect(() => { const timer = setInterval(() => setAttempt(n => n + 1), 60_000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    const controller = new AbortController()
    Promise.all([getCasePayroll(record.id, controller.signal), getPayrollCycles(controller.signal)])
      .then(([risk, rows]) => { if (!controller.signal.aborted) { setData(risk); setCycles(rows); if (!editing) setError('') } })
      .catch(cause => { if (!controller.signal.aborted) { setData(null); setError(cause instanceof Error ? cause.message : 'Payroll information unavailable.') } })
    return () => controller.abort()
  }, [record.id, record.version, attempt, editing])
  const refresh = async () => {
    if (busy || locked) return
    setBusy(true); setReviewData(null)
    const generation = epoch.current
    try {
      const [latest, risk, history, rows] = await Promise.all([getCase(record.id), getCasePayroll(record.id), getCaseHistory(record.id), getPayrollCycles()])
      if (generation !== epoch.current) return
      if (risk.case_version !== latest.version || history.some(entry => entry.case_version > latest.version)) throw new Error('The Case changed while loading. Review it again; your draft is kept.')
      onRecord(latest); setData(risk); setCycles(rows); setReviewData({ record: latest, risk, history }); setReview(previous => previous ?? 'conflict'); setError('')
    }
    catch (cause) { if (generation === epoch.current) setError(cause instanceof Error ? cause.message : 'Could not refresh the Case.') }
    finally { if (generation === epoch.current) setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!canOperate || locked || busy || review || version !== record.version || data?.case_version !== version) return
    const invalid: Record<string, string> = {}
    if (!reason.trim()) invalid.reason = 'Explain why this payroll cycle applies.'
    if (cycleId && !cycles.some(cycle => cycle.id === cycleId && cycle.active)) invalid.cycle_id = 'Choose an active payroll cycle.'
    if (Object.keys(invalid).length) { setFields(invalid); setError('Check the highlighted fields. Your draft has been kept.'); return }
    const generation = epoch.current
    setBusy(true); setError(''); setFields({})
    pending.current = { cycleId: cycleId || null, reason: reason.trim(), version }
    let writeConfirmed = false
    try {
      const result = await selectPayrollCycle(record.id, { expected_case_version: version, cycle_id: cycleId || null, reason: reason.trim() })
      writeConfirmed = true
      const latest = await getCase(record.id)
      if (generation !== epoch.current) return
      setData(result); onRecord(latest); setEditing(false); setNotice('Payroll cycle selection saved.')
    } catch (cause) { if (generation === epoch.current) {
      const kind = writeConfirmed ? 'uncertain' : writeFailure(cause)
      const rejectedFields = responseFields(cause)
      if (!writeConfirmed && cause instanceof ApiError && cause.status === 422 && cause.code === 'VALIDATION_ERROR' && !Object.keys(rejectedFields).length) rejectedFields.cycle_id = cause.message
      setReview(kind === 'rejected' ? null : kind); setReviewData(null); setFields(writeConfirmed ? {} : rejectedFields); setError(cause instanceof Error ? cause.message : 'The selection could not be confirmed.')
      if (kind === 'rejected') pending.current = null
    } }
    finally { if (generation === epoch.current) setBusy(false) }
  }
  const clearField = (name: string) => setFields(previous => { const next = { ...previous }; delete next[name]; return next })
  const matched = !!(pending.current && reviewData && ((reviewData.risk.cycle?.id ?? null) === pending.current.cycleId || reviewData.history.some(entry => entry.event_type === 'case.payroll_cycle_selected' && entry.case_version === pending.current!.version + 1 && entry.actor_user_id === identity?.user.id && (entry.changes.payroll_cycle_id?.new ?? null) === pending.current!.cycleId && entry.reason === pending.current!.reason)))
  const stale = version !== record.version || !!data && data.case_version !== version
  const canResume = !locked && review !== 'authorization' && !!reviewData && reviewData.record.version === record.version && !!identity?.capabilities.includes('operations')
  const resumeDraft = () => {
    if (!reviewData || !canResume || matched) return
    setVersion(reviewData.record.version); setReview(null); setReviewData(null); setError(''); setFields({}); pending.current = null
  }
  const selectedCycle = cycles.find(item => item.id === cycleId)
  return <section id="case-payroll" className={`surface padded case-section coordination${compact && editing ? ' payroll-form-focused' : ''}`} tabIndex={-1} aria-label="Payroll deadline reminders"><h2>Payroll deadline reminders</h2>
    {error && <p role="alert">{error} <button className="button" onClick={() => setAttempt(n => n + 1)}>Refresh payroll reminder</button></p>}{notice && <p role="status">{notice}</p>}
    {data && <details className={compact && editing ? 'payroll-info-details' : 'open-form-extras'} open={!compact || !editing || undefined}><summary>Saved cycle &amp; reminder details</summary><p><strong>{data.state === 'attention' ? 'Needs attention' : data.state === 'not_configured' ? 'Not configured' : data.state === 'not_applicable' ? 'Reminder not applicable' : 'Outside reminder window'}</strong></p>
      <dl className="coordination-summary"><div><dt>Selected payroll cycle</dt><dd>{data.cycle ? `${data.cycle.label}${data.cycle.active ? '' : ' (inactive)'}` : 'Not selected'}</dd></div><div><dt>Payroll cutoff</dt><dd>{data.cycle ? formatDeadline(data.cycle.cutoff) : 'Unknown'}</dd>{data.cycle && <small>Source: {data.cycle.source}</small>}</div><div><dt>Pay date</dt><dd>{data.cycle ? formatDate(data.cycle.pay_date) : 'Unknown'}</dd></div><div><dt>Advance reminder</dt><dd>{data.settings.warning_days === null ? 'Not configured' : `${data.settings.warning_days} calendar ${data.settings.warning_days === 1 ? 'day' : 'days'} before cutoff`}</dd></div></dl>
      {data.state === 'attention' && data.settings.escalation_contact && <p className="payroll-contact"><strong>Escalation contact</strong> · {data.settings.escalation_contact}</p>}
      <ul>{data.reasons.map(reason => <li key={reason.code}><strong>{reason.label}: {reason.state === 'cutoff_today' ? businessTodayLabel('cutoff today') : reason.state === 'due_today' ? businessTodayLabel('due today') : reason.state.replace(/_/g, ' ')}</strong> · {formatDeadline(reason.deadline)}<p>Source: {reason.source}</p></li>)}</ul>
      {!editing && <button className="button" disabled={locked || busy} onClick={() => { setEditing(true); if (pending.current && review) return; setVersion(record.version); setCycleId(data.cycle?.id ?? ''); setReason(''); setReview(null); setReviewData(null); setFields({}); setError(''); pending.current = null }}>Select applicable payroll cycle</button>}
    </details>}
    {editing && <form noValidate onSubmit={save} aria-label="Select payroll cycle">{(review || stale) && <p role="alert">{review === 'authorization' ? 'Your access changed. Your draft is kept while you check access.' : 'Read the saved selection and history before another change. Your draft is kept.'} <button type="button" className="button" disabled={busy || locked} onClick={refresh}>Review latest payroll selection</button></p>}
      {reviewData && <DraftReview rows={[{ label: 'Payroll cycle', saved: reviewData.risk.cycle?.label ?? 'Not selected', draft: cycles.find(item => item.id === cycleId)?.label ?? (cycleId || 'Not selected') }, { label: 'Reason', saved: reviewData.history.find(item => item.event_type === 'case.payroll_cycle_selected')?.reason ?? '—', draft: reason }]} matched={matched} canResume={canResume} onResume={resumeDraft} onClose={() => { setEditing(false); setReview(null); setReviewData(null); pending.current = null }} busy={busy} historyCount={reviewData.history.length} />}
      {compact && <p className="payroll-selection-context">Choose the cycle for this Case and record why it applies.</p>}
      <fieldset disabled={!canOperate || !data || locked || busy || !!review || stale}><legend className={compact ? 'sr-only' : undefined}>Applicable payroll cycle</legend><label>Payroll cycle<select value={cycleId} onChange={e => { setCycleId(e.target.value); clearField('cycle_id') }} {...fieldErrorProps('case-payroll', 'cycle_id', fields)}><option value="">Not selected / clear selection</option>{cycles.filter(c => c.active || c.id === data?.cycle?.id || c.id === cycleId).map(c => <option key={c.id} value={c.id} disabled={!c.active}>{c.label} · cutoff {formatDeadline(c.cutoff)}{c.active ? '' : ' (inactive)'}</option>)}</select></label><FieldError prefix="case-payroll" name="cycle_id" errors={fields} />
      {compact && selectedCycle && <dl className="payroll-choice-summary"><div><dt>Cutoff</dt><dd>{formatDeadline(selectedCycle.cutoff)}</dd></div><div><dt>Pay date</dt><dd>{formatDate(selectedCycle.pay_date)}</dd></div></dl>}
      <NoteField label="Cycle selection reason" caseId={record.id} value={reason} onChange={value => { setReason(value); clearField('reason') }} required disabled={!canOperate || !data || locked || busy || !!review || stale} error={fields.reason} /></fieldset>
      <div className={compact ? 'case-form-actions' : 'workflow-actions'}><button className="button primary" type="submit" disabled={!canOperate || !data || locked || busy || !!review || stale || cycleId === (data?.cycle?.id ?? '')}>Save cycle selection</button><button type="button" className="button" disabled={busy} onClick={() => setEditing(false)}>Cancel</button></div>
    </form>}
  </section>
}
