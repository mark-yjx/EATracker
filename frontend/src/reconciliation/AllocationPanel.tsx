import CommentEditor from '../cases/CommentEditor.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { AllocationDraft, AllocationLine, AllocationWorkspace, GroupPreview, WorkflowServices } from './workflow.ts'
import { reconciliationMoney } from './view.ts'
import { useFinancialOperation } from './useFinancialOperation.ts'
import OperationFeedback from './OperationFeedback.tsx'
import AllocationDrawer from './AllocationDrawer.tsx'
import GroupImpact from './GroupImpact.tsx'
import ProposalReviewPanel from './ProposalReviewPanel.tsx'
import SourceReviewPanel from './SourceReviewPanel.tsx'
import AllocationCasePicker from './AllocationCasePicker.tsx'
import AllocationLineNavigator, { allocationLineIssue } from './AllocationLineNavigator.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import Icon from '../ui/Icon.tsx'
import './workflow.css'

export default function AllocationPanel({ services, scope, actorId, locked = false, onChanged, onDirtyChange, comparisonCaseVersion, comparisonCaseId, expectedPaymentId, compact = false, suggestedAmount, onCaseAmountChange, showSourceReview = true }: {
  services: WorkflowServices; scope: string; actorId: string; locked?: boolean; onChanged?: () => void; onDirtyChange?: (dirty: boolean) => void; comparisonCaseVersion?: number; comparisonCaseId?: number; expectedPaymentId?: string; compact?: boolean
  /** Evidence-based starting amount (the matched payment's available balance); never the Case's expected amount. */
  suggestedAmount?: string
  /** This Case's entered amount, and whether it differs from the confirmed allocation. */
  onCaseAmountChange?: (value: { amount: string; draft: boolean } | null) => void
  /** The in-memory development harness has no retained source-review HTTP service. */
  showSourceReview?: boolean
}) {
  const [workspace, setWorkspace] = useState<AllocationWorkspace | null>(null)
  const [draft, setDraft] = useState<AllocationDraft | null>(null)
  const [lines, setLines] = useState<AllocationLine[]>([])
  const [activeLine, setActiveLine] = useState(0)
  const [showValidation, setShowValidation] = useState(false)
  const editorId = useId()
  const editor = useRef<HTMLFieldSetElement>(null)
  const currentLine = Math.min(activeLine, Math.max(0, lines.length - 1))
  const [reason, setReason] = useState('')
  const [parentProposal, setParentProposal] = useState<string | null>(null)
  const [comparisonReason, setComparisonReason] = useState('')
  const [dirty, setDirty] = useState(false)
  const [autoPreview, setAutoPreview] = useState<{ draft: AllocationDraft; after: number } | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [utilityDialog, setUtilityDialog] = useState<'tools' | 'source' | 'compare' | null>(null)
  const utilityTrigger = useRef<HTMLElement | null>(null)
  function openUtility(value: NonNullable<typeof utilityDialog>) {
    utilityTrigger.current = document.activeElement as HTMLElement | null
    setUtilityDialog(value)
  }
  const [prefilled, setPrefilled] = useState(false)
  const [preview, setPreview] = useState<GroupPreview | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [verifiedServices, setVerifiedServices] = useState<WorkflowServices | null>(null)
  // A refreshed contract is unverified in its first render, before effects run.
  const sourceVerified = verifiedServices === services
  const [checked, setChecked] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loadedAttempt, setLoadedAttempt] = useState(-1)
  const initialized = useRef(false)
  const compactStarted = useRef(false)
  const sourceId = useRef('')
  const previewController = useRef<AbortController | null>(null)
  const previewTrigger = useRef<HTMLElement | null>(null)
  const settled = useCallback(() => { setPreview(null); setChecked(false); setUtilityDialog(null); setAttempt(n => n + 1); onChanged?.() }, [onChanged])
  const operation = useFinancialOperation(workspace ? `${scope}:payment:${workspace.payment_id}:allocation` : null, services, settled)
  const disabled = locked || operation.blocked || loading || !sourceVerified || !workspace?.can_edit || workspace.source_state !== 'usable'
  useUnsavedChanges(dirty)
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setVerifiedServices(null); setError(''); setPreview(null); setChecked(false)
    previewController.current?.abort()
    services.workspace(controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (expectedPaymentId && value.payment_id !== expectedPaymentId) throw new Error('The returned workspace belongs to another payment source. No financial action is enabled.')
      if (sourceId.current && sourceId.current !== value.payment_id) throw new Error('The workspace changed to another payment source. Reopen the correct source; your entered draft is retained.')
      sourceId.current = value.payment_id
      setWorkspace(value)
      setVerifiedServices(services); setLoadedAttempt(attempt)
      if (!initialized.current) {
        setDraft(value.draft); setLines(value.draft?.lines ?? value.current_lines); setReason(value.draft?.reason ?? ''); setParentProposal(value.draft?.based_on_proposal_id ?? null)
        initialized.current = true
        if (value.draft) setNotice('Your private server-saved draft was restored. It reserves no money.')
      }
    }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Source data could not be loaded.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => { controller.abort(); previewController.current?.abort() }
  }, [services, attempt, expectedPaymentId])
  const stale = !!workspace && !!draft && (workspace.source_version !== draft.source_version || workspace.allocation_version !== draft.allocation_version)
  useEffect(() => {
    if (!compact || !workspace || loading || compactStarted.current) return
    compactStarted.current = true
    // A local row for this Case exposes the amount input; it saves or allocates nothing.
    if (!draft && !lines.length && !workspace.current_lines.length && comparisonCaseId && workspace.candidates.some(item => item.case_id === comparisonCaseId)) {
      const matched = !!workspace.candidates.find(item => item.case_id === comparisonCaseId)?.source_attribution
      const amount = matched && suggestedAmount && workspace.remaining && workspace.remaining.amount === suggestedAmount ? suggestedAmount : ''
      setPrefilled(!!amount)
      setLines([{ case_id: comparisonCaseId, amount, attribution: '', attribution_code: matched ? 'source_identifier' : 'supporting_evidence' }])
    }
  }, [compact, workspace, loading, draft, lines.length, comparisonCaseId, suggestedAmount])
  useEffect(() => {
    if (!onCaseAmountChange || !workspace || comparisonCaseId === undefined) return
    const entered = lines.find(line => line.case_id === comparisonCaseId)
    const confirmed = workspace.current_lines.find(line => line.case_id === comparisonCaseId)
    onCaseAmountChange(entered && entered.amount.trim() ? { amount: entered.amount.trim(), draft: entered.amount.trim() !== confirmed?.amount } : null)
  }, [lines, workspace, comparisonCaseId, onCaseAmountChange])
  // The page's own Case is applied without a picker until the user chooses to split the payment.
  const thisCaseOnly = (line: AllocationLine) => compact && lines.length === 1 && comparisonCaseId !== undefined && line.case_id === comparisonCaseId
  function changed() { setAutoPreview(null); setDirty(true); setPreview(null); setChecked(false); previewController.current?.abort(); setNotice('') }
  function update(index: number, patch: Partial<AllocationLine>) { changed(); if ('amount' in patch || 'case_id' in patch) setPrefilled(false); setLines(previous => previous.map((line, i) => index === i ? { ...line, ...patch } : line)) }
  function addLine() {
    if (!workspace) return
    const caseId = comparisonCaseId && workspace.candidates.some(item => item.case_id === comparisonCaseId) && !lines.some(item => item.case_id === comparisonCaseId) ? comparisonCaseId : 0
    changed(); setActiveLine(lines.length)
    setLines(previous => [...previous, { case_id: caseId, amount: '', attribution: '', attribution_code: workspace.candidates.find(item => item.case_id === caseId)?.source_attribution ? 'source_identifier' : 'supporting_evidence' }])
  }
  function removeLine(index: number) {
    changed(); setLines(previous => previous.filter((_, i) => i !== index))
    setActiveLine(Math.max(0, Math.min(currentLine - Number(index < currentLine), lines.length - 2)))
  }
  function focusInvalid() { requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus({ preventScroll: true })) }
  async function save(reviewAfterSave = false) {
    if (disabled || !workspace || stale) return
    if (compact && reviewAfterSave) {
      setShowValidation(true)
      const invalid = lines.findIndex((line, index) => allocationLineIssue(line, index, lines, workspace))
      if (invalid >= 0) { setActiveLine(invalid); focusInvalid(); return }
      if (correctionReasonRequired && !reason.trim()) { focusInvalid(); return }
      if (!lines.length && !workspace.current_lines.length) { setError('Add an allocation line before checking the group.'); return }
    }
    if (reviewAfterSave) previewTrigger.current = document.activeElement as HTMLElement | null
    await operation.run(async id => {
      const saved = await services.saveDraft({ operation_id: id, expected_draft_version: draft?.version ?? 0, draft_id: draft?.id ?? null, source_version: draft?.source_version ?? workspace.source_version, allocation_version: draft?.allocation_version ?? workspace.allocation_version, lines, reason, action_code: 'allocate_payment', based_on_proposal_id: parentProposal })
      if (draft && (saved.id !== draft.id || saved.version <= draft.version)) throw new Error('The saved draft version could not be confirmed.')
      setDraft(saved); setLines(saved.lines.map(line => ({ ...line, attribution_code: lines.find(entered => entered.case_id === line.case_id)?.attribution_code }))); setReason(saved.reason); setDirty(false); if (reviewAfterSave) setAutoPreview({ draft: saved, after: attempt + 1 }); setNotice('Draft saved for your account. No allocation or balance changed.')
      return { id, state: 'succeeded', message: 'Private draft saved.' }
    }, 'save_draft')
  }
  async function inspect(saved = draft, captureFocus = true) {
    if (disabled || !saved || dirty || stale) return
    if (captureFocus) previewTrigger.current = document.activeElement as HTMLElement | null
    if ((!lines.length && !workspace?.current_lines.length) || saved.lines.some(line => !Number.isSafeInteger(line.case_id) || line.case_id <= 0 || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(line.amount) || !/[1-9]/.test(line.amount) || !line.attribution.trim()) || !saved.reason.trim()) { setError('Provide positive exact amounts, authorised Cases, attribution evidence and a group reason before preview. An empty replacement is allowed only when revoking existing allocations.'); return }
    setError(''); setLoading(true)
    const controller = new AbortController(); previewController.current?.abort(); previewController.current = controller
    try {
      const value = await services.preview(saved, controller.signal)
      if (controller.signal.aborted) return
      if (value.draft_version !== saved.version || value.source_version !== saved.source_version || value.allocation_version !== saved.allocation_version) throw new Error('Source or allocation changed. Refresh the source; your draft is retained.')
      setPreview(value); setChecked(false); setDrawerOpen(true)
    } catch (cause) { if (!controller.signal.aborted) { setPreview(null); setError(cause instanceof Error ? cause.message : 'Impact could not be previewed.') } }
    finally { if (!controller.signal.aborted) setLoading(false) }
  }
  useEffect(() => {
    if (!autoPreview || loadedAttempt < autoPreview.after || disabled || dirty || stale || !workspace) return
    setAutoPreview(null)
    void inspect(autoPreview.draft, false)
  }, [autoPreview, loadedAttempt, disabled, dirty, stale, workspace, services])
  const correctionReasonRequired = !!workspace?.current_lines.length || !!parentProposal
  const currentIssue = showValidation && workspace && lines[currentLine] ? allocationLineIssue(lines[currentLine], currentLine, lines, workspace) : null
  const reasonInvalid = compact && showValidation && correctionReasonRequired && !reason.trim()
  const reasonField = <NoteField label="Whole-group reason" title={correctionReasonRequired ? 'Reason for change' : 'Allocation note'} caseId={comparisonCaseId} value={reason} onChange={value => { changed(); setReason(value) }} required={correctionReasonRequired} disabled={disabled || stale} error={reasonInvalid ? 'Explain the change to this allocation group.' : undefined} />
  const restoreDraft = () => {
    if (!workspace?.draft || dirty && !window.confirm('Replace your unsaved entries with your private server-saved draft?')) return
    setDraft(workspace.draft); setLines(workspace.draft.lines); setReason(workspace.draft.reason); setParentProposal(workspace.draft.based_on_proposal_id ?? null); setDirty(false); setPreview(null); setChecked(false); setUtilityDialog(null); setNotice('Private draft restored.')
  }
  const sourceDetails = workspace && <>
    <p><strong>{workspace.source_label}</strong></p>
    <dl className="workflow-summary"><div><dt>Actual payment</dt><dd>{reconciliationMoney(workspace.amount)}</dd></div><div><dt>Already allocated</dt><dd>{reconciliationMoney(workspace.allocated)}</dd></div>{workspace.remaining && /[1-9]/.test(workspace.remaining.amount) && <div><dt>Available</dt><dd>{reconciliationMoney(workspace.remaining)}</dd></div>}</dl>
    {showSourceReview && <SourceReviewPanel paymentId={workspace.payment_id} services={services} scope={scope} onChanged={settled} />}
    <details><summary>Source reference</summary><p>{workspace.source_reference}</p><p>Source version {workspace.source_version} · Allocation version {workspace.allocation_version}</p><p>{workspace.source_explanation}</p></details>
  </>
  return <section className={`workflow-panel${compact ? ' allocation-form-focused' : ''}`} aria-label="Source allocation" data-source-payment-id={workspace?.payment_id}><div className="allocation-panel-title"><h3>Allocate payment</h3></div>
    {loading && <p role="status">Loading allocation…</p>}
    {error && <p role="alert">{error}</p>}
    {notice && <p className="allocation-notice" role="status">{compact && notice.startsWith('Your private server-saved draft') ? 'Private draft restored. No money is reserved.' : notice}</p>}
    {compact && (!preview || !drawerOpen) && <OperationFeedback operation={operation} />}
    {workspace && <>
      {!compact && <details className="open-form-extras" open><summary>Source balances &amp; evidence</summary>{sourceDetails}</details>}
      {workspace.source_state !== 'usable' && <p role="alert">Needs classification or source-conflict review. Positive-payment allocation is disabled.</p>}
      {stale && <div className="allocation-stale" role="alert"><p>{compact ? 'Source or allocations changed. Review before using this draft.' : 'The source or effective allocations changed. Your entered amounts have been retained. Review the source above, then explicitly update the draft basis and save a new version.'}</p><button className="button" aria-label="Use reviewed source basis for this draft" disabled={disabled} onClick={() => { setDraft({ ...draft!, source_version: workspace.source_version, allocation_version: workspace.allocation_version }); changed() }}>{compact ? 'Use reviewed source' : 'Use reviewed source basis for this draft'}</button></div>}
      {parentProposal && <p>Revision of fixed proposal {parentProposal}. Saving keeps the original review history and issue linked.</p>}
      <form className={compact && lines.length > 1 ? 'allocation-multi-form' : undefined} onSubmit={event => { event.preventDefault(); void save(true) }} aria-label="Private allocation draft">
        {compact && lines.length > 1 && <AllocationLineNavigator lines={lines} workspace={workspace} active={currentLine} editorId={editorId} onSelect={setActiveLine} />}
        <fieldset ref={editor} id={editorId} disabled={disabled || stale}><legend className={compact ? 'sr-only' : undefined}>Private allocation draft</legend>
        <div className="workflow-lines">{lines.map((line, index) => (!compact || index === currentLine) && <div className="workflow-line" key={index} data-allocation-line={index + 1}>
          {thisCaseOnly(line) ? null : <AllocationCasePicker label={`Case ${index + 1}`} compact={compact} invalid={compact && currentIssue?.field === 'case'} describedBy={currentIssue?.field === 'case' ? `${editorId}-error` : undefined} value={line.case_id} candidates={workspace.candidates} currentCaseId={comparisonCaseId} allocatedCaseIds={workspace.current_lines.map(item => item.case_id)} onChange={case_id => update(index, { case_id, attribution: '', attribution_code: workspace.candidates.find(item => item.case_id === case_id)?.source_attribution ? 'source_identifier' : 'supporting_evidence' })} />}
          <label className="allocation-amount-field">{thisCaseOnly(line) ? `Amount for Case #${line.case_id} (${workspace.amount?.currency ?? 'currency unknown'})` : compact ? `Amount (${workspace.amount?.currency ?? 'unknown'})` : `Allocation amount ${index + 1} (${workspace.amount?.currency ?? 'currency unknown'})`}<input aria-label={`Allocation amount ${index + 1} (${workspace.amount?.currency ?? 'currency unknown'})`} aria-invalid={compact && currentIssue?.field === 'amount' || undefined} aria-describedby={currentIssue?.field === 'amount' ? `${editorId}-error` : undefined} inputMode="decimal" value={line.amount} onChange={event => update(index, { amount: event.target.value })} />{prefilled && line.case_id === comparisonCaseId && line.amount === suggestedAmount && <small className="allocation-prefill-hint">From the available balance · not saved</small>}</label>
          <label className="allocation-basis-field">{compact ? 'Attribution basis' : `Attribution basis ${index + 1}`}<select aria-label={`Attribution basis ${index + 1}`} aria-invalid={compact && currentIssue?.field === 'attribution' && line.attribution_code === 'source_identifier' || undefined} aria-describedby={currentIssue?.field === 'attribution' && line.attribution_code === 'source_identifier' ? `${editorId}-error` : undefined} value={line.attribution_code ?? 'supporting_evidence'} onChange={event => update(index, { attribution_code: event.target.value as AllocationLine['attribution_code'], attribution: '' })}>
            {workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution && <option value="source_identifier">Payment details match this Case</option>}
            {line.attribution_code === 'source_identifier' && !workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution && <option value="source_identifier" disabled>Payment identifiers no longer match</option>}
            <option value="supporting_evidence">Other supporting evidence</option>
          </select></label>
          {line.attribution_code === 'source_identifier' ? compact && workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution ? null : <p className="attribution matched-attribution" title={workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution ?? undefined}>{workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution ? compact ? 'Payment identifiers match this Case.' : workspace.candidates.find(item => item.case_id === line.case_id)?.source_attribution : 'Choose supporting evidence to explain the link.'}</p> : <div className="attribution"><NoteField label={`Attribution evidence ${index + 1}`} title="Attribution evidence" caseId={line.case_id ?? undefined} value={line.attribution} onChange={value => update(index, { attribution: value })} required disabled={disabled || stale} error={compact && currentIssue?.field === 'attribution' ? currentIssue.message : undefined} /></div>}
          {!thisCaseOnly(line) && <button className="button allocation-remove" type="button" aria-label={`Remove line ${index + 1}`} onClick={() => removeLine(index)}>{compact ? 'Remove' : `Remove line ${index + 1}`}</button>}
          {compact && (currentIssue || reasonInvalid) && <p id={`${editorId}-error`} className="allocation-line-error" role="alert">{currentIssue?.message ?? 'Explain the change to this allocation group.'}</p>}
        </div>)}</div>
        <div className="allocation-group-note">{reasonField}</div>
        <div className={`workflow-actions${compact ? ' case-form-actions' : ''}`}><button className="button" type="button" onClick={addLine}>{compact && lines.length <= 1 ? 'Split across Cases' : 'Add allocation line'}</button><button className="button primary" type="submit" disabled={operation.actionBlocked('save_draft')}>{compact && lines.length > 1 ? `Check all ${lines.length} lines` : 'Check allocation'}</button></div>
      </fieldset></form>

      {preview && drawerOpen && <AllocationDrawer returnFocus={previewTrigger.current} onClose={() => { setDrawerOpen(false); setChecked(false) }}><GroupImpact value={preview} /><div className="allocation-confirmation"><label><input type="checkbox" checked={checked} disabled={disabled} onChange={event => setChecked(event.target.checked)} />I reviewed the full source balance and every affected Case.</label>
        <button className="button primary" disabled={disabled || operation.actionBlocked('confirm') || !checked || !preview.can_confirm || preview.issues.length > 0 || preview.cases.some(item => item.archived) || dirty || !draft} onClick={() => { if (draft) void operation.run(id => services.confirm({ operation_id: id, preview_id: preview.id, draft_id: draft.id, expected_draft_version: draft.version }), 'confirm') }}>{preview.requires_review ? 'Submit complete fixed correction for review' : 'Confirm allocation'}</button></div><OperationFeedback operation={operation} /></AllocationDrawer>}
      {workspace.proposals.map(proposal => <details key={`${proposal.id}:${proposal.version}`} className={compact && ['applied', 'withdrawn', 'preserved'].includes(proposal.state) ? 'allocation-completed-proposal' : 'open-form-extras'} open={!compact || !['applied', 'withdrawn', 'preserved'].includes(proposal.state) || undefined}><summary>Previous allocation · {proposal.state.replace(/_/g, ' ')}</summary>
        <ProposalReviewPanel proposal={proposal} actorId={actorId} onRevise={workspace.can_edit && proposal.lines && proposal.reason !== undefined ? () => { if (dirty && !window.confirm("Replace your unsaved entries with this fixed proposal for revision?")) return; setLines(proposal.lines!.map(line => ({ ...line }))); setActiveLine(0); setReason(proposal.reason!); setParentProposal(proposal.id); setDraft(null); changed() } : undefined} basisCurrent={proposal.preview.source_version === workspace.source_version && proposal.preview.allocation_version === workspace.allocation_version} locked={locked || operation.blocked || operation.actionBlocked(`review:${proposal.id}`) || loading || !sourceVerified} onReview={input => void operation.run(id => services.review({ ...input, operation_id: id }), `review:${proposal.id}`)} />
      </details>)}

    </>}
      {<div className="allocation-secondary-actions">

        <button className="link" type="button" aria-haspopup="dialog" onClick={() => openUtility('tools')}><Icon name="more" size={18} />Allocation options</button>
      </div>}
    {<ResponsiveDialog open={utilityDialog !== null} title={utilityDialog === 'source' ? 'Payment source' : utilityDialog === 'compare' ? 'Recheck evidence' : 'Allocation options'} onClose={() => setUtilityDialog(null)} returnFocus={utilityTrigger.current}
      footer={<>{utilityDialog !== 'tools' && <button className="button" type="button" onClick={() => setUtilityDialog('tools')}>Back</button>}<button className="button" type="button" onClick={() => setUtilityDialog(null)}>Done</button></>}>
      {utilityDialog === 'source' && <div className="workflow-panel">{sourceDetails}</div>}
      {utilityDialog === 'tools' && <><div className="dialog-action-grid">
        <button type="button" disabled={!workspace} onClick={() => setUtilityDialog('source')}><Icon name="file" />Payment source</button>
        <button type="button" disabled={operation.busy} onClick={() => { setUtilityDialog(null); setAttempt(n => n + 1) }}><Icon name="refresh" />Refresh payment</button>
        <button type="button" disabled={disabled || stale || operation.actionBlocked('save_draft')} onClick={() => void save()}><Icon name="save" />Save draft</button>
        <button type="button" disabled={disabled || !draft || dirty || stale} onClick={() => { previewTrigger.current = utilityTrigger.current; setUtilityDialog(null); void inspect(draft, false) }}><Icon name="check" />Review saved draft</button>
        {workspace?.draft && <button type="button" disabled={operation.blocked || loading} onClick={restoreDraft}><Icon name="history" />Restore saved draft</button>}
        {services.compare && comparisonCaseVersion !== undefined && <button type="button" onClick={() => setUtilityDialog('compare')}><Icon name="compare" />Recheck evidence</button>}
      </div><p className="dialog-hint allocation-tools-hint">Drafts are private and reserve no money.</p></>}
      {utilityDialog === 'compare' && services.compare && comparisonCaseVersion !== undefined && <fieldset className="allocation-recheck-dialog" disabled={locked || operation.blocked || loading || !sourceVerified}>
        <CommentEditor label="Comparison reason" caseId={comparisonCaseId} value={comparisonReason} onChange={setComparisonReason} maxLength={1000} disabled={locked || operation.blocked || loading || !sourceVerified} rows={6} />
        <button className="button primary" type="button" disabled={operation.actionBlocked(`compare:${comparisonCaseId ?? 'current'}`)} onClick={() => void operation.run(id => services.compare!({ operation_id: id, expected_case_version: comparisonCaseVersion, reason: comparisonReason.trim() }), `compare:${comparisonCaseId ?? 'current'}`)}>Run check</button>
      </fieldset>}
      {utilityDialog && <>{error && <p role="alert">{error}</p>}<OperationFeedback operation={operation} /></>}
    </ResponsiveDialog>}
    {!compact && (!preview || !drawerOpen) && <OperationFeedback operation={operation} />}
  </section>
}
