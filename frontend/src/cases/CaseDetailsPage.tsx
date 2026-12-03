import { markdownText } from './Markdown.tsx'
import NoteField from '../ui/NoteField.tsx'
import { workspaceReturnPath } from './routes.ts'
import { caseTitle } from './presentation.ts'
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FocusEvent as ReactFocusEvent, FormEvent } from 'react'
import { getCase, patchCase } from '../api/caseDetails.ts'
import type { CaseRecord, OptionalField } from '../api/caseDetails.ts'
import { ownerLabel } from '../api/cases.ts'
import { ApiError, formFieldErrors, NetworkError } from '../api/http.ts'
import { buildPatch, changedFields, displayValue, fields, needsReason, rebaseDraft, toDraft, validateDraft } from './details.ts'
import WorkflowPanel from './WorkflowPanel.tsx'
import CalculationPanel from './CalculationPanel.tsx'
import DraftContractAmount from './DraftContractAmount.tsx'
import LiveReconciliation, { type PaymentTask } from '../reconciliation/LiveReconciliation.tsx'
import CaseCoordination from './CaseCoordination.tsx'
import CasePayrollPanel from './CasePayrollPanel.tsx'
import { useReviewScope } from '../reconciliation/useReconciliation.ts'
import CaseHistory from './CaseHistory.tsx'
import CommentsPanel from './CommentsPanel.tsx'
import { CopyValue, useCaseLayout } from './CaseLayout.tsx'
import { type PayrollFact, type SectionKey } from './checklist.ts'
import { getCasePayroll } from '../api/payroll.ts'
import { moneyText } from '../api/calculations.ts'
import { useReconciliation } from '../reconciliation/useReconciliation.ts'
import { reconciliationMoney } from '../reconciliation/view.ts'
import { useCalculations, useWorkflow } from './useCaseActions.ts'
import { hasWorkflowContent } from './workflowDrafts.ts'
import Icon, { type IconName } from '../ui/Icon.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import { usePhase2Services } from '../phase2/Phase2Provider.tsx'
import { formatDate } from '../dateTime.ts'
import { formatDateTimeSeconds } from '../ui/display.tsx'
import TimeZoneNotice from '../ui/TimeZoneNotice.tsx'
import { ToastProvider, type Toast } from '../ui/Toast.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import './case-details.css'
import './case-layout.css'
import './management.css'
import './task-workspace.css'
import './case-redesign.css'
import './case-journey-forms.css'
import './case-journey.css'
import JourneyStageForm from './JourneyStageForm.tsx'
import JourneyStageRecord, { type JourneyStage } from './JourneyStageRecord.tsx'
import JourneyProgress from './JourneyProgress.tsx'
import { nextJourneyStep, journeyCopy, journeyStageLabels, type JourneyStep, type JourneyTask } from './journey.ts'
import HelpPopover from '../ui/HelpPopover.tsx'
import { clearDetailDraft, loadDetailDraft, saveDetailDraft } from './drafts.ts'
import { usePageTitle } from '../pageTitle.ts'
import AustralianDateInput from '../ui/AustralianDateInput.tsx'
import DelayDetailsPanel from '../phase2/DelayDetailsPanel.tsx'
import CasePhase2Boundary from '../phase2/CasePhase2Boundary.tsx'

function message(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Your session has expired or you are not signed in. Sign in through the team application, then retry. Your inputs are kept while this page remains open.'
    if (error.status === 403) return 'This request is not permitted. Ask your administrator to check your Operations access.'
    if (error.status === 404) return 'Case not found or unavailable to your team.'
    return error.message
  }
  return error instanceof Error ? error.message : 'The request failed. Try again.'
}

const TERM_FIELDS: OptionalField[] = ['approved_hours', 'agreed_rate', 'expected_pay_cycle', 'work_start_date', 'work_end_date']
const REFERENCE_FIELDS: OptionalField[] = ['business_reference', 'ps_code', 'chartfield']
const CALCULATION_INPUTS: OptionalField[] = ['approved_hours', 'agreed_rate', 'work_start_date', 'work_end_date']
const labelOf = (key: OptionalField) => fields.find(field => field.key === key)?.label ?? key

/** Stable section IDs shared by task navigation, deep links and the guide. */
type FoldKey = SectionKey | 'corrections' | 'comments' | 'next-action' | 'history'
const FOLDS: readonly { key: FoldKey; title: string; panelId: string }[] = [
  { key: 'next-action', title: 'Next action and owner', panelId: 'case-coordination' },
  { key: 'details', title: 'Details', panelId: 'case-details' },
  { key: 'calculation', title: 'Calculation', panelId: 'case-calculations' },
  { key: 'payroll', title: 'Payroll', panelId: 'case-payroll' },
  { key: 'payment', title: 'Payment review', panelId: 'case-payment-review' },
  { key: 'blockers', title: 'Blockers', panelId: 'case-blockers' },
  { key: 'corrections', title: 'Move back or record an outcome', panelId: 'case-workflow' },
  { key: 'comments', title: 'Comments', panelId: 'case-comments' },
  { key: 'history', title: 'Update history', panelId: 'case-history' },
]
const TOOL_ICONS: Record<FoldKey, IconName> = { 'next-action': 'person', details: 'file', calculation: 'calculator', payroll: 'calendar', payment: 'compare', blockers: 'warning', corrections: 'flow', comments: 'comment', history: 'history' }
// Coordination tools open beside the current step; step records stay on the progress bar.
type SideKey = 'next-action' | 'blockers' | 'comments' | 'history'
const SIDE_TITLES: Record<SideKey, string> = { 'next-action': 'Owner and next action', blockers: 'Blockers', comments: 'Comments', history: 'History' }
const isSide = (key: FoldKey | null): key is SideKey => !!key && key in SIDE_TITLES

function CaseEditor({ initial, userId }: { initial: CaseRecord; userId: string }) {
  const [notice, setNotice] = useState<Toast | null>(null)
  const notify = useCallback((value: Toast) => setNotice(value), [])
  const [recovered] = useState(() => loadDetailDraft(userId, initial.id))
  const [base, setBase] = useState(() => recovered ? { ...initial, ...recovered.base } : initial)
  const [draft, setDraft] = useState(() => recovered?.values ?? toDraft(initial))
  const [editing, setEditing] = useState(!!recovered)
  const [reason, setReason] = useState(recovered?.reason ?? '')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // A fresh GET is compared with the original baseline; never silently rebase a restored draft.
  const [latest, setLatest] = useState<CaseRecord | null>(recovered ? initial : null)
  const [uncertain, setUncertain] = useState(false)
  const current = latest ?? base
  const stageIndex = journeyStageLabels.findIndex(item => item.stage === current.stage)
  usePageTitle(`#${current.id} ${current.subject}`)
  const changes = changedFields(base, draft)
  const reasonRequired = needsReason(base, draft)
  const editedKeys = Object.keys(changes) as OptionalField[]
  useUnsavedChanges(editing && editedKeys.length > 0)
  const onRecord = useCallback((record: CaseRecord) => { setBase(record); setDraft(toDraft(record)); setLatest(null); setNotice(null) }, [])
  // The journey opens the editor by itself at the details step. Other writes wait only for real,
  // unsaved detail edits (they would conflict); an untouched editor must not lock follow-up or handover.
  const hasEdits = editedKeys.length > 0 || reason.trim() !== ''
  const detailLock = editing && hasEdits || busy
  const calc = useCalculations(current, { locked: detailLock, onRecord, notify })
  const flow = useWorkflow(current, { userId, locked: detailLock, onRecord, notify })
  const missing = CALCULATION_INPUTS.filter(key => current[key] === null)

  const pageRef = useRef<HTMLDivElement>(null)
  const workRef = useRef<HTMLDivElement>(null)
  const layout = useCaseLayout(pageRef)
  const [picked, setPicked] = useState<FoldKey | null>(() => recovered ? 'details' : flow.review && flow.open && flow.draft.action !== 'stage' && !flow.draft.action.includes('blocker') ? 'corrections' : null)
  const [sideTool, setSideTool] = useState<SideKey | null>(() => flow.review && flow.open && flow.draft.action.includes('blocker') ? 'blockers' : null)
  const [selectedStage, setViewedStage] = useState<JourneyStage | null>(null)
  // A saved record must stop being visible if the Case is moved back behind it.
  const viewedStage = selectedStage && stageIndex >= 0 && journeyStageLabels.findIndex(item => item.stage === selectedStage) <= stageIndex ? selectedStage : null
  const [payrollEditRequest, setPayrollEditRequest] = useState(0)
  const [moreOpen, setMoreOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)
  const phase2Services = usePhase2Services()
  const [paymentTask, setPaymentTask] = useState<PaymentTask | null>(null)
  const [paymentDirty, setPaymentDirty] = useState(false)
  const [referencesOpen, setReferencesOpen] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const moreArea = useRef<HTMLDivElement>(null)
  const sideHeading = useRef<HTMLHeadingElement>(null)
  const sideOpener = useRef<HTMLElement | null>(null)
  const sideFocus = useRef(false)
  // A person who chose a record or step gets focus on its heading. Otherwise focus
  // moves only when the control that had it was replaced, never away from typing.
  const focusRequested = useRef(false)
  // An edit shortcut (e.g. "Add PS code") focuses its own field; the heading must not take focus first.
  const fieldFocusPending = useRef(false)
  // When a person last chose a payment step, and when this page last asked for fresh evidence.
  const paymentChoiceAt = useRef(0)
  const evidenceRequestedAt = useRef(0)
  const openSection = (key: FoldKey, focus = true) => {
    setMoreOpen(false)
    if (isSide(key)) { setSideTool(key); sideFocus.current ||= focus; return }
    setViewedStage(null); setPicked(key)
    if (key === 'payroll') setPayrollEditRequest(n => n + 1)
    if (key === 'payment') { setPaymentTask('evidence'); paymentChoiceAt.current = performance.now() }
    focusRequested.current ||= focus
    requestAnimationFrame(() => { if (workRef.current) workRef.current.scrollTop = 0 })
  }
  useLayoutEffect(() => {
    const reveal = (id: string) => {
      const found = FOLDS.find(item => item.panelId === id)
      if (found) openSection(found.key, false)
    }
    const change = () => reveal(window.location.hash.slice(1))
    const guided = (event: Event) => reveal((event as CustomEvent<string>).detail)
    change()
    window.addEventListener('hashchange', change)
    window.addEventListener('donut:open-case-section', guided)
    return () => { window.removeEventListener('hashchange', change); window.removeEventListener('donut:open-case-section', guided) }
  }, [])

  const startEdit = (focus?: OptionalField) => {
    const trigger = document.activeElement
    fieldFocusPending.current = true
    setEditing(true); setError(''); setViewedStage(null); setPicked('details')
    if (focus && (REFERENCE_FIELDS.includes(focus) || focus === 'expected_pay_cycle')) setReferencesOpen(true)
    // Two frames: the details part may first need to open.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      fieldFocusPending.current = false
      // A person may already have selected a field while the form was opening.
      // Delayed autofocus must not move a keystroke to a different input.
      if (document.activeElement !== trigger && document.activeElement !== document.body) return
      const target = focus ? document.querySelector<HTMLElement>(`#case-details input[data-field="${focus}"]`) : null
      const element = target ?? document.querySelector<HTMLElement>('#case-details input')
      element?.focus(); element?.scrollIntoView({ block: 'nearest' })
    }))
  }
  const goToDetails = () => startEdit()
  // Only real edits are kept as a draft; otherwise a reload would "restore" an empty draft
  // and demand a version review for nothing.
  useEffect(() => {
    if (editing && hasEdits) saveDetailDraft(userId, base, draft, reason)
    else clearDetailDraft(userId, base.id)
  }, [userId, editing, hasEdits, base, draft, reason])

  const cancel = () => {
    setBase(current); setDraft(toDraft(current)); setLatest(null); setReason('')
    setErrors({}); setError(''); setEditing(false)
  }
  const reviewLatest = () => {
    if (!latest) return
    setDraft(rebaseDraft(base, draft, latest)); setBase(latest); setLatest(null); setErrors({})
    setError('Your edits now compare against the latest version. Save when ready.')
  }
  const checkLatest = async () => {
    setBusy(true)
    try {
      setLatest(await getCase(base.id)); setUncertain(false)
      setError('Latest saved values loaded. Compare them with your edits before saving.')
    } catch (error) { setError(message(error)) }
    finally { setBusy(false) }
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || latest || uncertain || !editedKeys.length) return
    const validation = validateDraft(base, draft, reason)
    setErrors(validation)
    setError('')
    if (Object.keys(validation).length) { requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="Edit case details"] [aria-invalid="true"]')?.focus()); return }
    // Persist before PATCH: its 401 handler can unmount the editor before this promise rejects.
    saveDetailDraft(userId, base, draft, reason)
    setBusy(true)
    try {
      const record = await patchCase(base.id, buildPatch(base, draft, reason))
      // Use the entire server response; do not invent a new ID, stage or owner.
      setBase(record); setDraft(toDraft(record)); setReason('')
      clearDetailDraft(userId, base.id)
      setEditing(false); setPicked(null)
      // Recalculating stays a deliberate choice (S05): it is offered, never run automatically.
      const touchedInputs = editedKeys.some(key => CALCULATION_INPUTS.includes(key))
      const complete = CALCULATION_INPUTS.every(key => record[key] !== null)
      notify({ message: 'Details saved.', action: touchedInputs && complete ? { label: calc.latest ? 'Recalculate now' : 'Calculate now', run: () => void calc.calculate() } : undefined })
    } catch (error) {
      setError(message(error))
      if (error instanceof ApiError) {
        setErrors(formFieldErrors(error))
        if (error.status === 409 && error.code === 'CASE_VERSION_CONFLICT') {
          const record = error.extra.current as CaseRecord | undefined
          if (record && record.id === base.id) setLatest(record)
          else setUncertain(true)
        }
      }
      // A lost acknowledgement may mean the write committed. Read before retrying.
      if (error instanceof NetworkError || error instanceof ApiError && error.status >= 500) setUncertain(true)
    } finally { setBusy(false) }
  }

  // Saved business facts determine the next inline form; the API still authorises each write.
  const [payroll, setPayroll] = useState<{ fact: PayrollFact; caseVersion: number | null; active: boolean }>({ fact: { state: 'loading' }, caseVersion: null, active: false })
  useEffect(() => {
    const controller = new AbortController()
    getCasePayroll(current.id, controller.signal).then(data => {
      if (!controller.signal.aborted) setPayroll({ fact: { state: 'ready', cycle: data.cycle ? `${data.cycle.label}${data.cycle.active ? '' : ' (inactive)'}` : null }, caseVersion: data.case_version, active: !!data.cycle?.active })
    }).catch(() => { if (!controller.signal.aborted) setPayroll({ fact: { state: 'error' }, caseVersion: null, active: false }) })
    return () => controller.abort()
  }, [current.id, current.version])
  const review = useReconciliation(current.id, `${current.version}:${calc.latest?.id ?? 'none'}`)
  const refreshCase = useCallback(() => {
    setError('')
    evidenceRequestedAt.current = performance.now()
    review.refresh()
    void getCase(current.id).then(onRecord).catch(cause => setError(message(cause)))
  }, [current.id, onRecord, review.refresh])
  const recommended = nextJourneyStep({ record: current, calculation: calc.latest, payroll: { ready: payroll.fact.state === 'ready' && payroll.caseVersion === current.version, selected: payroll.fact.state === 'ready' && payroll.active }, payment: review.state, reconciliation: review.data })
  const stageTask = ({ Approved: 'approval', 'Submitted to HR': 'hr', 'Payroll Processing': 'processing' } as const)[flow.draft.stage as 'Approved' | 'Submitted to HR' | 'Payroll Processing']
  const recoveringStage = flow.draft.action === 'stage' && !!stageTask && (flow.uncertain || flow.review || flow.stale)
  const nextStep: JourneyStep = recoveringStage ? { task: stageTask, ...journeyCopy[stageTask], title: 'Check the last confirmation', why: `The saved Case is ${current.stage}. Your confirmation draft is retained; check the saved record before continuing.`, alert: true }
    : calc.uncertain || calc.review ? { task: 'calculation', ...journeyCopy.calculation, title: 'Check the saved calculation', why: 'Confirm the latest saved result before continuing to approval.', alert: true } : recommended
  const suggestedPayment: PaymentTask = nextStep.task === 'allocate' ? 'allocate' : nextStep.task === 'investigation' ? 'followup' : ['payment', 'reconcile', 'complete'].includes(nextStep.task) ? 'complete' : 'evidence'
  const focusedPayment = paymentTask ?? suggestedPayment
  const paymentDraftChanged = useCallback((dirty: boolean) => { setPaymentDirty(dirty); if (dirty) setPaymentTask(focusedPayment) }, [focusedPayment])
  const currentSection: FoldKey | 'stage' | 'done' | 'stage-record' = viewedStage ? 'stage-record' : picked ?? (nextStep.task === 'details' ? 'details' : nextStep.task === 'calculation' ? 'calculation' : nextStep.task === 'payroll' ? 'payroll' : ['approval', 'hr', 'processing'].includes(nextStep.task) ? 'stage' : nextStep.task === 'blockers' ? 'blockers' : nextStep.task === 'ownership' ? 'next-action' : nextStep.task === 'complete' ? 'done' : nextStep.task === 'unavailable' ? 'history' : 'payment')
  const lastSection = useRef(currentSection)
  useEffect(() => {
    if (lastSection.current !== currentSection) {
      if (workRef.current) workRef.current.scrollTop = 0
      lastSection.current = currentSection
    }
    if (!picked && !viewedStage && nextStep.task === 'details' && !editing) { setEditing(true); setError('') }
    if (!picked && nextStep.task === 'payroll' && currentSection === 'payroll') setPayrollEditRequest(n => n + 1)
  }, [currentSection, nextStep.task, picked, viewedStage])
  const paymentRun = review.data?.snapshot ? `${review.data.snapshot.run_id}:${review.data.snapshot.run_version}` : null
  const paymentReadReady = !review.pending && ['ready', 'stale', 'unavailable'].includes(review.state.kind)
  const lastPaymentRecord = useRef({ stage: current.stage, run: null as string | null, loaded: false })
  useEffect(() => {
    const previous = lastPaymentRecord.current
    const changed = previous.stage !== current.stage || paymentReadReady && previous.loaded && previous.run !== paymentRun
    lastPaymentRecord.current = { stage: current.stage, run: paymentReadReady ? paymentRun : previous.run, loaded: previous.loaded || paymentReadReady }
    // Initial reads must not undo a deliberate task choice. Only new saved
    // business evidence can resume the automatic guide, and entered work wins.
    // The latest deliberate action wins: a choice made after this refresh was requested is kept.
    if (changed && !paymentDirty && paymentChoiceAt.current <= evidenceRequestedAt.current) setPaymentTask(null)
  }, [current.stage, paymentRun, paymentReadReady, paymentDirty])
  // WCAG 2.4.11: the action bar overlays the bottom of the work area, so browsers treat a field
  // under it as visible. Scroll only by the measured overlap; nested lists and overlays are left alone.
  const keepFocusClear = (event: ReactFocusEvent<HTMLDivElement>) => {
    const body = event.currentTarget, target = event.target as HTMLElement
    if (!body.contains(target) || target.closest('.journey-submit, .case-form-actions, .heading-actions, .allocation-case-options')) return
    requestAnimationFrame(() => {
      const bar = [...body.closest('.journey-current')?.querySelectorAll<HTMLElement>('.journey-submit, .case-form-actions, .heading-actions') ?? []]
        .filter(node => typeof node.checkVisibility === 'function' ? node.checkVisibility() : true).at(-1)
      if (!bar || !target.isConnected) return
      const field = target.getBoundingClientRect(), barTop = bar.getBoundingClientRect().top
      if (field.bottom <= barTop + 1) return
      const overlap = Math.min(field.bottom - barTop + 8, field.top - Math.max(body.getBoundingClientRect().top, 0) - 8)
      if (overlap <= 0) return
      if (body.scrollHeight > body.clientHeight) body.scrollTop += overlap
      else window.scrollBy(0, overlap)
    })
  }
  const returnToCurrent = () => { if (!viewedStage) setPaymentTask(null); setViewedStage(null); setPicked(null); setMoreOpen(false); focusRequested.current = true; if (workRef.current) workRef.current.scrollTop = 0 }
  const viewStage = (stage: JourneyStage) => {
    const targetIndex = journeyStageLabels.findIndex(item => item.stage === stage)
    if (targetIndex < 0 || targetIndex > stageIndex) return
    if (stage === current.stage) { returnToCurrent(); return }
    setViewedStage(stage); setPicked(null); setMoreOpen(false); focusRequested.current = true
    if (workRef.current) workRef.current.scrollTop = 0
  }
  const choosePaymentTask = (task: PaymentTask) => { setPaymentTask(task); paymentChoiceAt.current = performance.now(); focusRequested.current = true }
  // Payment steps follow the evidence: the difference step appears only when there is a difference,
  // and recording payment opens once an allocation is confirmed. Paid and Reconciled keep separate confirmations.
  const paymentSnapshot = review.data?.snapshot
  const hasAllocation = !!paymentSnapshot?.sources.some(source => source.allocation === 'included') || ['Paid', 'Reconciled'].includes(current.stage)
  const hasDifference = nextStep.task === 'investigation' || focusedPayment === 'followup' || !!review.data?.investigation.entries.length || !!paymentSnapshot && ['under', 'over'].includes(paymentSnapshot.comparison.kind)
  const paymentSteps: { key: PaymentTask; label: string; ready: boolean }[] = [
    { key: 'allocate', label: 'Check payment', ready: true },
    ...hasDifference ? [{ key: 'followup' as const, label: 'Resolve difference', ready: true }] : [],
    { key: 'complete', label: current.stage === 'Paid' ? 'Reconcile' : current.stage === 'Reconciled' ? 'Reopen' : 'Record payment', ready: hasAllocation },
  ]

  // Case tools: a side panel for coordination, a More menu for rare or risky actions.
  const closeSide = () => { setSideTool(null); const opener = sideOpener.current; requestAnimationFrame(() => opener?.focus({ preventScroll: true })) }
  const toggleSide = (key: SideKey, opener: HTMLElement) => {
    if (key === currentSection) { setSideTool(null); headingRef.current?.focus({ preventScroll: true }); return }
    if (sideTool === key) { closeSide(); return }
    sideOpener.current = opener; openSection(key)
  }
  useEffect(() => { if (sideFocus.current) { sideFocus.current = false; requestAnimationFrame(() => (sideHeading.current ?? headingRef.current)?.focus({ preventScroll: true })) } }, [sideTool])
  useEffect(() => {
    if (!moreOpen) return
    const outside = (event: Event) => { if (event.target instanceof Node && !moreArea.current?.contains(event.target)) setMoreOpen(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside) }
  }, [moreOpen])
  // A blocker or correction form replaces the shared workflow draft: never drop a started stage confirmation silently.
  const keepsStageDraft = () => !(flow.draft.action === 'stage' && !flow.draft.reason && hasWorkflowContent(flow.draft)) || window.confirm('Discard the confirmation you started on this step?')
  const sideFlow: typeof flow = { ...flow, openForm: (action, patch) => { if (keepsStageDraft()) flow.openForm(action, patch) } }
  const stageOrder: string[] = journeyStageLabels.map(item => item.stage)
  const backward = current.allowed_next_stages.filter(stage => stageOrder.includes(stage) && stageOrder.indexOf(stage) < stageOrder.indexOf(current.stage)).at(-1)
  const startCorrection = (kind: 'back' | 'outcome') => {
    if (!keepsStageDraft()) return
    openSection('corrections', false)
    if (kind === 'back' && backward) flow.openForm('stage', { stage: backward })
    else flow.openForm('outcome')
  }
  const ownerProblem = current.owner_needs_assignment || !current.owner_active
  const action = current.current_action?.status === 'active' ? current.current_action : null
  const actionDue = !action ? '' : action.due_state === 'overdue' ? ' · overdue' : action.due_state === 'due_today' ? ' · due today' : action.deadline ? ` · due ${formatDate(action.deadline)}` : ''
  const blockerCount = current.open_blockers.length
  const blockerLabel = blockerCount ? `${blockerCount} open ${blockerCount === 1 ? 'blocker' : 'blockers'}` : 'No blockers'

  const result = calc.latest
  const aboveEa = result?.amounts.above_ea ? moneyText(result.amounts.above_ea) : null
  const valueItem = (key: OptionalField) => {
    const value = current[key]
    const label = labelOf(key)
    const missingValue = value === null
    return <div key={key} className={`value-item is-${key.replace(/_/g, '-')} ${missingValue && CALCULATION_INPUTS.includes(key) ? 'is-required-missing' : ''}`}>
      <dt>{label}</dt>
      <dd className={missingValue ? 'missing-value' : ''}><button type="button" className="value-button" disabled={uncertain || flow.busy || calc.busy} aria-label={`${missingValue ? 'Add' : 'Edit'} ${label}`} onClick={() => startEdit(key)}>
        {missingValue ? displayValue(value, key)
          : key === 'approved_hours' ? <>{value}<span className="unit"> hrs</span></>
          : key === 'agreed_rate' ? <>${value}<span className="unit">/hr</span></>
          : key === 'work_start_date' || key === 'work_end_date' ? <time dateTime={value}>{formatDate(value)}</time>
          : value}</button></dd>
    </div>
  }
  const inputFor = (key: OptionalField) => {
    const field = fields.find(item => item.key === key)!
    return <label className={`field ${errors[key] ? 'has-error' : ''}`} key={key}>
      <span>{field.label}</span>
      <span className={`input-affix ${key === 'agreed_rate' ? 'has-prefix' : ''}`}>{key === 'agreed_rate' && <span className="affix" aria-hidden="true">$</span>}
        {field.type === 'date' ? <AustralianDateInput data-field={key} aria-label={`${field.label} (DD/MM/YYYY)`} value={draft[key]} onChange={value => { setDraft(previous => ({ ...previous, [key]: value })); setErrors(previous => ({ ...previous, [key]: '' })) }} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? `error-${key}` : undefined} /> : <input data-field={key} aria-label={field.label} type={field.type ?? 'text'} maxLength={field.maxLength} value={draft[key]}
          inputMode={key === 'approved_hours' || key === 'agreed_rate' ? 'decimal' : undefined}
          aria-invalid={!!errors[key]} aria-describedby={[errors[key] ? `error-${key}` : '', key === 'approved_hours' || key === 'agreed_rate' ? `preview-${key}` : ''].filter(Boolean).join(' ') || undefined}
          onChange={event => { setDraft(previous => ({ ...previous, [key]: event.target.value })); setErrors(previous => ({ ...previous, [key]: '' })) }} />}
        {key === 'approved_hours' && <span className="affix" aria-hidden="true">hrs</span>}{key === 'agreed_rate' && <span className="affix" aria-hidden="true">/hr</span>}</span>
      {errors[key] && <small className="field-error" id={`error-${key}`}>{errors[key]}</small>}
    </label>
  }

  const detailsSection = <>
    <section id="case-details" className="surface case-details-card case-section" aria-label="Case details" tabIndex={-1}>
      <div className="details-head"><h2>Details</h2>{!editing && <button className="button subtle" disabled={uncertain || flow.busy || calc.busy} onClick={() => startEdit()}><Icon name="file" size={15} />Edit details</button>}</div>
      {!editing && <div className="details-groups">
        <div className="journey-request-record"><p>{current.description}</p><span>Internal Payment ID: </span><CopyValue label="Internal Payment ID" value={current.payment_id} text={current.payment_id} /></div>
        <section className="details-group is-terms" aria-labelledby="details-terms">
          <div className="details-group-head"><h3 id="details-terms">Payment terms</h3>
            <span className={`readiness ${missing.length ? 'is-missing' : 'is-ready'}`}><Icon name={missing.length ? 'info' : 'check'} size={15} />{missing.length === 4 ? 'Calculation inputs not supplied' : missing.length ? `${missing.length} calculation ${missing.length === 1 ? 'input' : 'inputs'} missing` : 'Ready to calculate'}</span>
          </div>
          <dl className="case-values terms-values">{TERM_FIELDS.map(valueItem)}</dl>
          <DraftContractAmount hours={current.approved_hours ?? ''} rate={current.agreed_rate ?? ''} editing={false} />
        </section>
        <section className="details-group is-references" aria-labelledby="details-references">
          <div className="details-group-head"><h3 id="details-references">References</h3></div>
          <dl className="case-values reference-values">{REFERENCE_FIELDS.map(valueItem)}</dl>
        </section>
      </div>}
      {editing && <form onSubmit={save} noValidate aria-label="Edit case details">
        {error && <p className="case-feedback" role="alert">{error}</p>}
        {uncertain && <div className="case-feedback" role="alert"><p>Couldn't confirm whether your changes were saved.</p>
          <button className="button" type="button" disabled={busy} onClick={checkLatest}>Check latest</button></div>}
        {latest && <section className="case-feedback" aria-label="Version comparison">
          <h3>Review latest version {latest.version}</h3>
          {recovered && <p>Your unsaved edits were restored. Originally loaded version: {recovered.base.version}. Nothing has been sent.</p>}
          <p>Compare the latest saved values with your edits.</p>
          <table className="details-list"><thead><tr><th>Field</th><th>Originally loaded</th><th>Latest saved</th><th>Your draft</th></tr></thead>
            <tbody>{fields.map(({ key, label }) => <tr key={key}><th scope="row">{label}</th><td>{displayValue(base[key], key)}</td>
              <td>{displayValue(latest[key], key)}</td><td>{key in changes ? displayValue(changes[key], key) : 'Unchanged by you'}</td></tr>)}</tbody></table>
          <button className="button" type="button" disabled={busy} onClick={reviewLatest}>Keep my edits</button>
        </section>}
        <fieldset disabled={busy} className="case-edit-fields">
          <legend className="sr-only">Case details</legend>
          <div className="details-groups is-editing">
            <section className="details-group is-terms" aria-label="Payment terms"><div className="details-group-head"><h3>Payment terms</h3></div>
              <div className="edit-grid">{CALCULATION_INPUTS.map(inputFor)}</div>
              <DraftContractAmount hours={draft.approved_hours} rate={draft.agreed_rate} editing />
              {reasonRequired && ['Approved', 'Submitted to HR', 'Payroll Processing'].includes(base.stage) && <p role="alert" className="case-feedback">Saving returns this Case to Requested for a new calculation and approval.</p>}
              {reasonRequired && <NoteField label="Reason for changing hours / rate" caseId={current.id} value={reason} onChange={setReason} required disabled={busy || uncertain || !!latest} error={errors.reason} />}
            </section>
            <details className="details-group is-references journey-optional" open={referencesOpen} onToggle={event => setReferencesOpen(event.currentTarget.open)}><summary>References &amp; request context</summary>
              <div className="edit-grid">{[...REFERENCE_FIELDS, 'expected_pay_cycle' as OptionalField].map(inputFor)}</div><div className="journey-request-record"><p>{current.description}</p><span>Internal Payment ID: </span><CopyValue label="Internal Payment ID" value={current.payment_id} text={current.payment_id} /></div></details>
          </div>
          {errors.reason && !reasonRequired && <p role="alert">{errors.reason}</p>}
          <div className="surface-actions save-bar journey-submit">
            <button className="button primary" type="submit" disabled={busy || !!latest || uncertain || !editedKeys.length}>{busy ? 'Saving…' : 'Save details & continue'}</button>
            <button className="button" type="button" disabled={busy || uncertain} onClick={cancel}>Discard changes</button>
            <span className="edit-count"><span>{editedKeys.length} {editedKeys.length === 1 ? 'field' : 'fields'} changed</span> · blank fields are saved as not supplied</span>
          </div>
        </fieldset>
      </form>}
    </section>
  </>
  const coordination = <><CaseCoordination record={current} locked={detailLock || flow.busy || calc.busy} onRecord={onRecord} /><DelayDetailsPanel record={current} locked={detailLock || flow.busy || calc.busy} onRecord={onRecord} /></>
  const history = <CaseHistory id={base.id} version={current.version} message={message}  />
  const section = (key: FoldKey) => {
    switch (key) {
      case 'details': return detailsSection
      case 'calculation': return <CalculationPanel guided record={current} draftInputs={editing ? { approved_hours: draft.approved_hours.trim() || null, agreed_rate: draft.agreed_rate.trim() || null, work_start_date: draft.work_start_date || null, work_end_date: draft.work_end_date || null } : undefined} calc={calc} locked={detailLock || flow.busy} onEdit={() => startEdit()} onUnlock={goToDetails} />
      case 'payroll': return <CasePayrollPanel compact editRequest={payrollEditRequest} record={current} locked={detailLock || flow.busy || calc.busy} onRecord={onRecord} />
      case 'payment': return <LiveReconciliation caseStage={current.stage} expectedAmount={aboveEa} guidedTask={focusedPayment} onTaskChange={task => { setPaymentTask(task); paymentChoiceAt.current = performance.now() }} onDraftDirtyChange={paymentDraftChanged} onEditPSCode={() => startEdit('ps_code')} caseId={current.id} revision={`${current.version}:${calc.latest?.id ?? 'none'}`} locked={detailLock || calc.busy || calc.latest === undefined || flow.busy} onChanged={refreshCase} />
      case 'blockers': return <WorkflowPanel part="blockers" record={current} flow={sideFlow} locked={detailLock || calc.busy} onUnlock={goToDetails} />
      case 'corrections': return <WorkflowPanel part="stage" record={current} flow={flow} locked={detailLock || calc.busy} onUnlock={goToDetails} />
      case 'comments': return <CommentsPanel id={base.id} userId={userId} active message={message} />
      case 'next-action': return coordination
      case 'history': return history
    }
  }
  const showingCurrent = picked === null && viewedStage === null
  // When the current step is itself a coordination tool (a blocker or a missing owner), it stays in the work area.
  const sideShown = sideTool && sideTool !== currentSection ? sideTool : null
  const manualPaymentTask: JourneyTask | null = currentSection === 'payment' && paymentTask && paymentTask !== suggestedPayment ? paymentTask === 'allocate' ? 'allocate' : paymentTask === 'followup' ? 'investigation' : paymentTask === 'complete' ? current.stage === 'Paid' ? 'reconcile' : 'payment' : 'evidence' : null
  const visibleStep: JourneyStep = manualPaymentTask ? { task: manualPaymentTask, ...journeyCopy[manualPaymentTask] } : nextStep
  const heading = viewedStage ? journeyStageLabels.find(item => item.stage === viewedStage)?.short : showingCurrent ? visibleStep.title : FOLDS.find(item => item.key === picked)?.title ?? nextStep.title
  const detail = showingCurrent ? visibleStep.why : ''
  const detailIsAlert = showingCurrent && !!visibleStep.alert
  const nextText = showingCurrent && !['complete', 'unavailable'].includes(nextStep.task) ? visibleStep.next : ''
  const stageTarget = nextStep.task === 'approval' ? 'Approved' : nextStep.task === 'hr' ? 'Submitted to HR' : 'Payroll Processing'

  // WCAG 2.4.3: when the step or record changes, keyboard and screen-reader users land on its heading.
  const view = `${currentSection}|${heading}`
  const lastView = useRef(view)
  const pendingFocus = useRef<'always' | 'if-lost' | null>(null)
  // Data arriving on page load must not move focus; only after the person has acted on the page.
  const interacted = useRef(false)
  useEffect(() => {
    const acted = () => { interacted.current = true }
    window.addEventListener('pointerdown', acted, true)
    window.addEventListener('keydown', acted, true)
    return () => { window.removeEventListener('pointerdown', acted, true); window.removeEventListener('keydown', acted, true) }
  }, [])
  useEffect(() => {
    if (lastView.current !== view) { lastView.current = view; pendingFocus.current ??= 'if-lost' }
    if (focusRequested.current) { focusRequested.current = false; pendingFocus.current = 'always' }
    if (!pendingFocus.current) return
    const frame = requestAnimationFrame(() => {
      const mode = pendingFocus.current
      pendingFocus.current = null
      if (fieldFocusPending.current) return
      const active = document.activeElement as HTMLElement | null
      const hidden = !!active && (typeof active.checkVisibility === 'function' ? !active.checkVisibility() : !!active.closest('[hidden]'))
      const lost = !active || active === document.body || !active.isConnected || hidden
      if (mode === 'always' || interacted.current && lost) headingRef.current?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  })
  return <div ref={pageRef} className={`case-page journey-page is-${layout}`}><CasePhase2Boundary record={current} locked={detailLock || calc.busy || flow.busy} reviewOpen={reviewOpen} onReviewClose={() => { setReviewOpen(false); moreButton.current?.focus() }}>
    <header className="journey-header">
      <a className="back-link" href={workspaceReturnPath()} aria-label="Back to workspace"><Icon name="arrow" size={15} /><span>Workspace</span></a>
      <div className="journey-case-title"><h1 title={caseTitle(current)}>{caseTitle(current)}</h1><span className="journey-case-facts">Case #{current.id} · {ownerLabel(current)}<span className="journey-case-updated"> · Updated <time dateTime={current.updated_at}>{formatDateTimeSeconds(current.updated_at)}</time> · <TimeZoneNotice /></span><span className="journey-zone-compact"> · <TimeZoneNotice compact /></span></span></div>
      <span className="journey-saved-stage">{current.stage}</span>
    </header>
    <div className="journey-layout">
      <JourneyProgress stage={current.stage} viewedStage={viewedStage} showingCurrent={showingCurrent} onView={viewStage}>
        <div className="case-progress-facts"><span>Expected Above EA</span><strong>{aboveEa ?? (result === null ? 'Not calculated' : 'Checking…')}</strong><span>Payroll cycle</span><b>{payroll.fact.state === 'ready' ? payroll.fact.cycle ?? 'Not selected' : 'Checking…'}</b></div>
      </JourneyProgress>
      <nav className="journey-strip" aria-label="Case status and tools">
        <button type="button" className={`journey-chip is-owner${ownerProblem ? ' is-warning' : ''}`} aria-expanded={sideShown === 'next-action'} aria-controls="journey-side" onClick={event => toggleSide('next-action', event.currentTarget)}>
          <Icon name="person" size={15} /><span className="journey-chip-text">{ownerProblem ? 'Owner needed' : ownerLabel(current)}{action ? <span className="journey-chip-detail"> · Next: {markdownText(action.description)}{actionDue}</span> : <span className="journey-chip-detail"> · No next action</span>}</span></button>
        {/* Phones show the icon and open count only, so the tool row stays on one line. */}
        <button type="button" className={`journey-chip${blockerCount ? ' is-alert' : ''}`} aria-label={blockerLabel} aria-expanded={sideShown === 'blockers'} aria-controls="journey-side" onClick={event => toggleSide('blockers', event.currentTarget)}>
          <Icon name="warning" size={15} /><span className="journey-chip-text">{blockerLabel}</span>{blockerCount > 0 && <span className="journey-chip-count" aria-hidden="true">{blockerCount}</span>}</button>
        <button type="button" className="journey-chip" aria-label="Comments" aria-expanded={sideShown === 'comments'} aria-controls="journey-side" onClick={event => toggleSide('comments', event.currentTarget)}><Icon name="comment" size={15} /><span className="journey-chip-text">Comments</span></button>
        <button type="button" className="journey-chip" aria-label="History" aria-expanded={sideShown === 'history'} aria-controls="journey-side" onClick={event => toggleSide('history', event.currentTarget)}><Icon name="history" size={15} /><span className="journey-chip-text">History</span></button>
        <div ref={moreArea} className="journey-more" onKeyDown={event => { if (event.key === 'Escape' && moreOpen) { event.preventDefault(); event.stopPropagation(); setMoreOpen(false); moreButton.current?.focus() } }}>
          <button ref={moreButton} type="button" className="journey-chip" aria-label="More Case actions" aria-expanded={moreOpen} aria-controls="journey-more-menu" onClick={() => setMoreOpen(value => !value)}><Icon name="more" size={15} /><span className="journey-chip-text">More</span></button>
          {moreOpen && <div id="journey-more-menu" className="journey-more-menu">
            <button type="button" onClick={() => openSection('details')}><Icon name={TOOL_ICONS.details} size={16} />Saved details</button>
            {stageIndex >= stageOrder.indexOf('Payroll Processing') && <button type="button" onClick={() => openSection('payment')}><Icon name={TOOL_ICONS.payment} size={16} />Payment review</button>}
            <hr />
            <button type="button" className="is-risk" disabled={!backward} onClick={() => startCorrection('back')}><Icon name={TOOL_ICONS.corrections} size={16} />{backward ? `Move back to ${backward}` : 'Move back (not available)'}</button>
            <button type="button" onClick={() => startCorrection('outcome')}><Icon name="file" size={16} />Record an outcome</button>
            {phase2Services && <><hr /><button type="button" onClick={() => { setMoreOpen(false); setReviewOpen(true) }}><Icon name="shield" size={16} />Review and retention</button></>}
          </div>}
        </div>
      </nav>
      <div className="journey-main">
      <section className="journey-current" aria-label="Current guided step" data-journey-task={viewedStage ? 'stage-record' : showingCurrent ? visibleStep.task : picked}>
        <header className="journey-step-heading">
          <div className="journey-step-location"><span>{showingCurrent ? `Stage ${Math.max(1, stageIndex + 1)} of 6 · ${current.stage}` : null}</span>{editing && hasEdits && <span className="dirty-pill"><Icon name="info" size={14} />Unsaved changes</span>}<span className="journey-save-notice" role="status">{!viewedStage && notice?.message}{!viewedStage && notice?.action && nextStep.task !== 'calculation' && <> <button type="button" className="link" onClick={() => { notice.action!.run(); setNotice(null) }}>{notice.action.label}</button></>}</span>{!showingCurrent && <button className="link" onClick={returnToCurrent}>Back to current step</button>}</div>
          <div className="journey-step-title"><h2 ref={headingRef} tabIndex={-1}>{heading}</h2>
            {detail && !detailIsAlert && <span className="journey-step-help"><HelpPopover title="About this step"><p>{detail}</p>{nextText && <p>Next: {nextText}</p>}</HelpPopover></span>}</div>
          {detail && <p className={detailIsAlert ? 'journey-step-alert' : 'journey-step-why'}>{detail}</p>}
          {error && currentSection !== 'details' && <p className="case-feedback" role="alert">{error}</p>}
          {showingCurrent && nextStep.task === 'approval' && result && <div className="journey-result-strip" role="status">Calculation saved · <strong>Above EA {aboveEa}</strong><button className="link" onClick={() => openSection('calculation')}>Review calculation</button></div>}
          {showingCurrent && nextStep.task === 'hr' && payroll.fact.state === 'ready' && <div className="journey-result-strip">Payroll selected · <strong>{payroll.fact.cycle}</strong></div>}
          {(showingCurrent && ['allocate', 'evidence', 'investigation', 'payment', 'reconcile'].includes(nextStep.task) || picked === 'payment') && <div className="journey-payment-path" role="group" aria-label="Payment steps">{paymentSteps.map((item, index) => <Fragment key={item.key}>{index > 0 && <span className="journey-payment-arrow" aria-hidden="true">→</span>}<button type="button" className={focusedPayment === item.key ? 'is-current' : ''} aria-pressed={focusedPayment === item.key} disabled={!item.ready} title={item.ready ? undefined : 'Available after the allocation is confirmed'} onClick={() => choosePaymentTask(item.key)}>{item.label}</button></Fragment>)}</div>}
        </header>
        <div className="journey-work-body" ref={workRef} onFocus={keepFocusClear}>
          {viewedStage && <div className="journey-panel" data-journey-panel="stage-record"><JourneyStageRecord key={viewedStage} record={current} stage={viewedStage} calculation={result} aboveEa={aboveEa} payrollCycle={payroll.fact.state === 'ready' ? payroll.fact.cycle ?? 'Not selected' : 'Checking…'} message={message} onOpen={openSection} /></div>}
          {FOLDS.filter(item => !isSide(item.key) || currentSection === item.key).map(item => <div key={item.key} className="journey-panel" data-journey-panel={item.key} hidden={currentSection !== item.key}>{section(item.key)}</div>)}
          <div className="journey-panel" hidden={currentSection !== 'stage'}>{['approval', 'hr', 'processing'].includes(nextStep.task) && <JourneyStageForm key={stageTarget} record={current} target={stageTarget} flow={flow} locked={detailLock || calc.busy} onFollowUp={() => openSection('next-action')} workspaceHref={workspaceReturnPath()} />}</div>
          <div className="journey-panel journey-complete" hidden={currentSection !== 'done'}><span className="journey-complete-icon"><AnimatedCheck size={64} animate={currentSection === 'done'} /></span><dl><div><dt>Case</dt><dd>#{current.id}</dd></div><div><dt>Expected Above EA</dt><dd>{aboveEa ?? 'See saved calculation'}</dd></div><div><dt>Recorded payment</dt><dd>{review.state.kind === 'ready' ? reconciliationMoney(review.state.snapshot.actual.amount) : 'Checking…'}</dd></div><div><dt>Payment difference</dt><dd>{review.state.kind === 'ready' ? review.state.snapshot.difference_reviewed ? 'Approved by Supervisor' : review.state.snapshot.comparison.kind === 'equal' ? 'Amounts match' : 'Review current evidence' : 'Checking…'}</dd></div><div><dt>Payroll</dt><dd>{payroll.fact.state === 'ready' ? payroll.fact.cycle ?? 'Not selected' : 'Checking…'}</dd></div></dl><div className="journey-submit"><button className="button" onClick={() => openSection('history')}>View full history</button><a className="button primary" href={workspaceReturnPath()}>Back to workspace</a></div></div>
        </div>
      </section>
      {sideShown && <aside id="journey-side" className="journey-side" aria-labelledby="journey-side-title" onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeSide() } }}>
        <div className="journey-side-head"><h2 id="journey-side-title" ref={sideHeading} tabIndex={-1}><Icon name={TOOL_ICONS[sideShown]} size={16} />{SIDE_TITLES[sideShown]}</h2><button type="button" className="journey-side-close" aria-label={`Close ${SIDE_TITLES[sideShown]}`} onClick={closeSide}><Icon name="close" size={16} /></button></div>
        <div className="journey-side-body">{section(sideShown)}</div>
      </aside>}
      </div>
    </div>
  </CasePhase2Boundary></div>
}

function ScopedCaseDetailsPage({ id, userId }: { id: number | null; userId: string }) {
  const scope = useReviewScope()
  const [record, setRecord] = useState<CaseRecord | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  usePageTitle(record ? `#${record.id} ${record.subject}` : id === null ? 'Invalid case address' : `Case #${id}`)
  useEffect(() => {
    const controller = new AbortController()
    setRecord(null)
    setError('')
    if (id !== null) getCase(id, controller.signal).then(record => {
      if (!controller.signal.aborted) setRecord(record)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [id, attempt, scope])
  return <main className="real-case page" aria-label="Payment case" data-demo-case-id={record?.id}>
    {id === null ? <section className="surface padded" role="alert"><h1>Invalid case address</h1><p>Use /cases/ followed by a positive numeric case id.</p><a href="/">Back to workspace</a></section>
      : error ? <section className="surface padded" role="alert"><h1>Case could not be loaded</h1><p>{error}</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry case</button><a href="/">Back to workspace</a></section>
      : record ? <ToastProvider><CaseEditor key={`${scope}:${record.id}`} initial={record} userId={userId} /></ToastProvider> : <p role="status" className="loading-line"><span className="mini-spinner" />Loading case…</p>}
  </main>
}

export default function CaseDetailsPage(props: { id: number | null; userId: string }) {
  const scope = useReviewScope()
  return <ScopedCaseDetailsPage key={`${scope}:${props.id}`} {...props} />
}
