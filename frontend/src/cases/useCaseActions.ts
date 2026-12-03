import { useEffect, useRef, useState, type FormEvent } from 'react'
import { calculateCase, listCalculations, listRules, type Calculation, type Rule } from '../api/calculations.ts'
import { addBlocker, getCase, getCaseHistory, patchCase, updateBlocker, reviewBlocker, withdrawBlockerResolution, type CaseRecord } from '../api/caseDetails.ts'
import { ApiError, NetworkError, formFieldErrors } from '../api/http.ts'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { inputsChanged, lifecycleStages } from './lifecycle.ts'
import { blankWorkflow, hasWorkflowContent, loadWorkflowDraft, saveWorkflowDraft, type WorkflowDraft } from './workflowDrafts.ts'

type Notify = (toast: { message: string; action?: { label: string; run: () => void } }) => void
const isUncertain = (cause: unknown) => cause instanceof NetworkError || cause instanceof ApiError && cause.status >= 500

/** Saved Above EA results for one case. Lives at page level so the next-step card and the section share it. */
export function useCalculations(record: CaseRecord, { locked, onRecord, notify }: { locked: boolean; onRecord: (record: CaseRecord) => void; notify: Notify }) {
  const [results, setResults] = useState<Calculation[] | null>(null)
  const [rules, setRules] = useState<Rule[]>([])
  const [selected, setSelected] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [review, setReview] = useState(false)
  const [attempt, setAttempt] = useState(0)
  // Actions read the newest record and lock state: "Recalculate now" is created while the details form is still
  // locked, but runs after the save has unlocked it and must send the saved version.
  const latestRecord = useRef(record)
  latestRecord.current = record
  useEffect(() => {
    const controller = new AbortController()
    setResults(null); setError('')
    Promise.all([listCalculations(record.id, controller.signal), listRules(controller.signal)]).then(([history, rules]) => {
      if (!controller.signal.aborted) { setResults(history); setRules(rules) }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Calculations could not be loaded.') })
    return () => controller.abort()
  }, [record.id, attempt])
  const current = results?.find(item => item.id === selected) ?? results?.[0]
  const latest = results?.[0] ?? (results ? null : undefined)
  const stale = !!latest && inputsChanged(latest.inputs, record)
  const blocked = locked || busy || uncertain || review || !results
  const latestBlocked = useRef(blocked)
  latestBlocked.current = blocked

  async function calculate() {
    if (latestBlocked.current) return
    const target = latestRecord.current
    setBusy(true); setError('')
    try {
      const result = await calculateCase(target.id, target.version)
      setResults(previous => [result, ...(previous ?? []).filter(item => item.id !== result.id)])
      setSelected(result.id)
      notify({ message: 'Calculation saved.' })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Calculation could not be saved.')
      if (isUncertain(cause) || cause instanceof ApiError && cause.status === 409) setUncertain(true)
    } finally { setBusy(false) }
  }
  async function readLatest() {
    setBusy(true); setError('')
    try {
      const [latestCase, history, latestRules] = await Promise.all([getCase(record.id), listCalculations(record.id), listRules()])
      onRecord(latestCase); setResults(history); setRules(latestRules); setSelected(null)
      setUncertain(false); setReview(true)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not read the latest results.') }
    finally { setBusy(false) }
  }
  return { results, rules, current, latest, selected, setSelected, error, busy, uncertain, review, setReview, stale, blocked, calculate, readLatest, refresh: () => setAttempt(n => n + 1) }
}
export type Calculations = ReturnType<typeof useCalculations>

export type WorkflowAction = WorkflowDraft['action']
const index = (stage: string) => lifecycleStages.indexOf(stage as typeof lifecycleStages[number])

/** Stage moves, outcomes and blockers. Each action is direct; only the ones that need words open a small form. */
export function useWorkflow(record: CaseRecord, { userId, locked, onRecord, notify }: { userId: string; locked: boolean; onRecord: (record: CaseRecord) => void; notify: Notify }) {
  const [restored] = useState(() => loadWorkflowDraft(userId, record.id))
  const [draft, setDraft] = useState(() => restored ?? blankWorkflow(record.version))
  const [open, setOpen] = useState<WorkflowAction | null>(restored ? restored.action : null)
  const [review, setReview] = useState(!!restored)
  const [uncertain, setUncertain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const stale = hasWorkflowContent(draft) && draft.version !== record.version
  const latestRecord = useRef(record)
  latestRecord.current = record
  useUnsavedChanges(hasWorkflowContent(draft))
  useEffect(() => { saveWorkflowDraft(userId, record.id, draft) }, [userId, record.id, draft])

  const update = (patch: Partial<WorkflowDraft>) => {
    setDraft(previous => ({ ...previous, version: hasWorkflowContent(previous) ? previous.version : latestRecord.current.version, ...patch, submissionId: '' }))
    setErrors({})
  }
  const reset = () => {
    const empty = blankWorkflow(latestRecord.current.version)
    setDraft(empty); saveWorkflowDraft(userId, record.id, empty)
    setOpen(null); setReview(false); setErrors({}); setError('')
  }
  const openForm = (action: WorkflowAction, patch: Partial<WorkflowDraft> = {}) => {
    setDraft({ ...blankWorkflow(latestRecord.current.version), action, ...(action === 'resolve-blocker' || action === 'withdraw-blocker' ? { submissionId: crypto.randomUUID() } : {}), ...patch })
    setOpen(action); setReview(false); setErrors({}); setError('')
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-form="${action}"] [role="textbox"], [data-form="${action}"] textarea, [data-form="${action}"] input`)?.focus())
  }
  /** A restored or out-of-date draft is kept; the user confirms it before it is sent. */
  const keepDraft = () => { setDraft(previous => ({ ...previous, version: latestRecord.current.version })); setReview(false) }

  async function perform(next: WorkflowDraft, { saved }: { saved?: string } = {}) {
    const current = latestRecord.current
    if (locked || busy || uncertain) return
    const invalid: Record<string, string> = {}
    if (next.action === 'stage' && ['Paid', 'Reconciled'].includes(next.stage)) invalid.stage = 'Use the evidenced final-payment or explicit reconciliation-completion action. Ordinary stage changes cannot establish payment completion.'
    if (next.action === 'stage' && ['Paid', 'Reconciled'].includes(current.stage)) invalid.stage = 'A payment or completed reconciliation can only be reopened through the authorised evidence/review workflow. Ordinary stage edits cannot invalidate payment completion.'
    if (next.action === 'stage' && !current.allowed_next_stages.includes(next.stage)) invalid.stage = 'That stage move is not available now.'
    if (next.action === 'stage' && index(next.stage) < index(current.stage) && !next.reason.trim()) invalid.reason = 'Say why the case is moving back.'
    if (next.action === 'outcome' && !next.source.trim()) invalid.source = 'Say who or where the outcome came from.'
    if (['add-blocker', 'edit-blocker'].includes(next.action) && !next.description.trim()) invalid.description = 'Describe the blocker.'
    if (['edit-blocker', 'resolve-blocker', 'review-blocker', 'withdraw-blocker'].includes(next.action) && !current.open_blockers.some(item => String(item.id) === next.blockerId)) invalid.blockerId = 'That blocker is no longer open.'
    if (['resolve-blocker', 'review-blocker', 'withdraw-blocker'].includes(next.action) && (!next.note.trim() || next.note.length > 2000)) invalid.note = 'Add a clear note within 2,000 characters.'
    if (next.action === 'resolve-blocker' && !next.evidence.trim() && !next.evidenceIds.length) invalid.evidence = 'Attach supporting files or add a source reference.'
    setErrors(invalid)
    if (Object.keys(invalid).length) {
      if (invalid.stage || invalid.blockerId) setError(invalid.stage ?? invalid.blockerId)
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-form] [aria-invalid="true"], #advance-form [aria-invalid="true"]')?.focus())
      return
    }
    if (['resolve-blocker', 'review-blocker', 'withdraw-blocker'].includes(next.action)) { next = { ...next, submissionId: next.submissionId || crypto.randomUUID() }; setDraft(next) }
    saveWorkflowDraft(userId, current.id, next)
    setBusy(true); setError('')
    try {
      if (next.action === 'stage' || next.action === 'outcome') {
        onRecord(await patchCase(current.id, {
          expected_version: current.version,
          ...(next.action === 'stage' && next.reason.trim() ? { reason: next.reason.trim() } : {}),
          // A forward move from the checklist carries its evidence in the same save.
          ...(next.action === 'stage' ? { stage: next.stage } : {}),
          ...(next.action === 'outcome' || next.action === 'stage' && next.source.trim() ? { outcome: { source: next.source.trim(), reference: next.reference.trim() || undefined, note: next.note.trim() || undefined } } : {}),
        }))
      } else {
        if (next.action === 'add-blocker') await addBlocker(current.id, { expected_version: current.version, description: next.description.trim(), kind: next.blockerKind })
        else if (next.action === 'review-blocker') await reviewBlocker(current.id, Number(next.blockerId), { expected_version: current.version, submission_id: next.submissionId, decision: next.decision, note: next.note.trim(), note_format: 'markdown' })
        else if (next.action === 'withdraw-blocker') await withdrawBlockerResolution(current.id, Number(next.blockerId), { expected_version: current.version, submission_id: next.submissionId, note: next.note.trim(), note_format: 'markdown' })
        else await updateBlocker(current.id, Number(next.blockerId), { expected_version: current.version, ...(next.action === 'resolve-blocker' ? { resolved: true, resolution_note: next.note.trim(), evidence_reference: next.evidence.trim(), evidence_ids: next.evidenceIds, note_format: 'markdown', submission_id: next.submissionId } : { description: next.description.trim() }) })
        // The blocker response is not a complete case; read the full record after the write.
        setUncertain(true)
        onRecord(await getCase(current.id))
      }
      const back = next.action === 'stage' && index(next.stage) < index(current.stage)
      reset(); setUncertain(false)
      notify({ message: saved ? `${saved} Case moved to ${next.stage}.` : next.action === 'stage' ? `${back ? 'Moved back to' : 'Moved to'} ${next.stage}.` : next.action === 'outcome' ? 'Outcome recorded.'
        : next.action === 'add-blocker' ? 'Blocker added.' : next.action === 'edit-blocker' ? 'Blocker updated.' : next.action === 'withdraw-blocker' ? 'Request withdrawn. The blocker remains open.' : next.action === 'review-blocker' ? next.decision === 'approve' ? 'Resolution approved.' : 'Changes requested. The blocker remains open.' : current.open_blockers.find(item => String(item.id) === next.blockerId)?.kind === 'business_exception' ? 'Submitted for supervisor review. The blocker remains open.' : 'Blocker resolved with evidence.' })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The action could not be saved.')
      if (cause instanceof ApiError) {
        setErrors(formFieldErrors(cause))
        if (cause.status === 409) {
          const latest = cause.extra.current as CaseRecord | undefined
          if (latest?.id === current.id) { onRecord(latest); setError('This case changed since you loaded it. Check the latest details, then try again.') }
          else setUncertain(true)
          if (hasWorkflowContent(next) && next.action !== 'stage' || next.reason) { setDraft(next); setOpen(next.action); setReview(true) }
        }
      }
      if (isUncertain(cause)) { setUncertain(true); if (next.action !== 'stage' || next.reason) { setDraft(next); setOpen(next.action) } }
    } finally { setBusy(false) }
  }
  const submit = (event: FormEvent) => { event.preventDefault(); if (!review && !stale) void perform(draft) }
  /** Forward moves happen at once; moving back is a correction, so it asks for a reason first. */
  const moveTo = (stage: string) => index(stage) < index(latestRecord.current.stage) ? openForm('stage', { stage }) : void perform({ ...blankWorkflow(latestRecord.current.version), action: 'stage', stage })
  async function readLatest() {
    setBusy(true); setError('')
    try {
      // Both reads must succeed before a retry: history reveals a write whose reply was lost.
      const [latest, history] = await Promise.all([getCase(record.id), getCaseHistory(record.id)])
      onRecord(latest); setUncertain(false)
      if (draft.submissionId && history.some(event => event.details.submission_id === draft.submissionId)) { reset(); notify({ message: 'The original submission was saved. Review its entry in History.' }); return }
      if (hasWorkflowContent(draft)) setReview(true)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load the latest case.') }
    finally { setBusy(false) }
  }
  return { draft, update, open, openForm, reset, review, stale, keepDraft, uncertain, busy, error, errors, submit, moveTo, readLatest, perform }
}
export type Workflow = ReturnType<typeof useWorkflow>
