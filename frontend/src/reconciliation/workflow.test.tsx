// @vitest-environment jsdom
import { allocationTool, allocationToolDisabled } from '../test/allocationTools.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { useLayoutEffect } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AllocationPanel from './AllocationPanel.tsx'
import PaymentHelp from './PaymentHelp.tsx'
import FieldComparisonPanel, { fallbackComparison } from './FieldComparisonPanel.tsx'
import ProposalReviewPanel from './ProposalReviewPanel.tsx'
import EvidencedCompletionPanel from './EvidencedCompletionPanel.tsx'
import { sampleDetails, samplePreview, sampleProposal, sampleWorkspace } from './workflowFixtures.ts'
import type { WorkflowServices } from './workflow.ts'
import { createLifecycleServices, createPaymentWorkflowServices, createWorkflowServices } from './workflowServices.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import { reconciliation } from '../test/fixtures.ts'
import { mockNativeDialog } from '../test/dialogEnvironment.ts'

const services = (): WorkflowServices => ({
  workspace: vi.fn().mockResolvedValue(sampleWorkspace()),
  saveDraft: vi.fn().mockImplementation(async input => ({ id: input.draft_id ?? 'draft-1', version: input.expected_draft_version + 1, source_version: input.source_version, allocation_version: input.allocation_version, lines: input.lines, reason: input.reason })),
  preview: vi.fn().mockResolvedValue(samplePreview()),
  confirm: vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Whole group applied.' })),
  review: vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Fixed outcome recorded.' })),
  operation: vi.fn().mockImplementation(async id => ({ id, state: 'succeeded', message: 'Original operation recovered once.' })),
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
beforeEach(() => { localStorage.clear(); mockNativeDialog() })

test('allocation notes stay in a dialog and closing retains entries without saving or confirming', async () => {
  const api = services()
  vi.mocked(api.workspace).mockResolvedValue({ ...sampleWorkspace(), draft: null, current_lines: [] })
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" compact comparisonCaseId={1} />)
  await screen.findByRole('button', { name: 'Add Allocation note' })
  expect(screen.queryByRole('textbox', { name: 'Whole-group reason' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Add Allocation note' }))
  const dialog = screen.getByRole('dialog', { name: 'Allocation note' })
  await userEvent.type(within(dialog).getByRole('textbox'), 'Confirmed with payroll')
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Edit Allocation note' }))
  expect((screen.getByRole('textbox', { name: 'Whole-group reason' }) as HTMLTextAreaElement).value).toBe('Confirmed with payroll')
  expect(api.saveDraft).not.toHaveBeenCalled()
  expect(api.confirm).not.toHaveBeenCalled()
})

test('allocation options keep refresh reachable after a failed initial read', async () => {
  const api = services()
  vi.mocked(api.workspace).mockRejectedValueOnce(new Error('Payment temporarily unavailable'))
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" compact />)
  await screen.findByText('Payment temporarily unavailable')
  await userEvent.click(screen.getByRole('button', { name: 'Allocation options' }))
  const dialog = screen.getByRole('dialog', { name: 'Allocation options' })
  expect(within(dialog).getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Refresh payment' }))
  await screen.findByLabelText('Allocation amount 1 (AUD)')
  expect(api.workspace).toHaveBeenCalledTimes(2)
  expect(api.saveDraft).not.toHaveBeenCalled()
  expect(api.confirm).not.toHaveBeenCalled()
})

test('payment help opens on hover and focus, stays hoverable and dismisses with Escape', async () => {
  render(<PaymentHelp title="Allocation help">Drafts reserve no money.</PaymentHelp>)
  const button = screen.getByRole('button', { name: 'Allocation help' })
  await userEvent.hover(button)
  expect(screen.getByRole('tooltip').textContent).toBe('Drafts reserve no money.')
  await userEvent.hover(screen.getByRole('tooltip'))
  expect(screen.getByRole('tooltip')).toBeTruthy()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('tooltip')).toBeNull()
  await userEvent.unhover(button)
  button.focus()
  expect(await screen.findByRole('tooltip')).toBeTruthy()
})

test('allocation preview is a dismissible dialog and closing never confirms money', async () => {
  const api = services()
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  const trigger = await allocationTool('Review saved draft')
  await userEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: 'Check allocation' })
  expect(within(dialog).getByRole('region', { name: 'Allocation differences' }).textContent).toContain('+$200.00')
  await userEvent.click(within(dialog).getByLabelText('I reviewed the full source balance and every affected Case.'))
  // jsdom does not synthesize the native dialog cancel event from Escape.
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog', { name: 'Check allocation' })).toBeNull()
  expect(api.confirm).not.toHaveBeenCalled()
  await userEvent.click(await allocationTool('Review saved draft'))
  expect((screen.getByLabelText('I reviewed the full source balance and every affected Case.') as HTMLInputElement).checked).toBe(false)
})

test('a matching preview collapses to a check while unknown differences remain unknown', async () => {
  const api = services()
  vi.mocked(api.preview).mockResolvedValue({ ...samplePreview(), cases: [samplePreview().cases[0]] })
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await allocationTool('Review saved draft'))
  expect(screen.getByText('Matches expected')).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Allocation differences' })).toBeNull()
  expect(api.confirm).not.toHaveBeenCalled()
})

test('a refreshed workspace contract locks comparison in its first committed frame', async () => {
  const observedLocks: boolean[] = []
  function Probe({ api }: { api: WorkflowServices }) {
    useLayoutEffect(() => {
      const input = screen.queryByRole('textbox', { name: 'Comparison reason' })
      if (input) observedLocks.push(input.matches(':disabled'))
    }, [api])
    return <AllocationPanel services={api} scope="u:team:source" actorId="u" comparisonCaseId={1} comparisonCaseVersion={7} />
  }
  const original = { ...services(), compare: vi.fn() }
  const view = render(<Probe api={original} />)
  await allocationTool('Run check')
  const input = await screen.findByRole('textbox', { name: 'Comparison reason' })
  fireEvent.change(input, { target: { value: 'Retain the entered comparison evidence' } })
  const refreshed = { ...services(), compare: vi.fn() }
  let resolveWorkspace!: (value: ReturnType<typeof sampleWorkspace>) => void
  vi.mocked(refreshed.workspace).mockReturnValue(new Promise(resolve => { resolveWorkspace = resolve }))
  view.rerender(<Probe api={refreshed} />)
  expect(observedLocks.at(-1)).toBe(true)
  expect((input as HTMLTextAreaElement).value).toBe('Retain the entered comparison evidence')
  resolveWorkspace(sampleWorkspace())
  await waitFor(() => expect(input.matches(':disabled')).toBe(false))
  expect((input as HTMLTextAreaElement).value).toBe('Retain the entered comparison evidence')
})

test('accepted one-cent difference and missing project stay visible independently of Case stage', () => {
  render(<FieldComparisonPanel value={sampleDetails()} caseId={1} />)
  expect(screen.getByText('AUD 999.99')).toBeTruthy()
  expect(screen.getByText(/Actual − Expected = AUD −0.01/)).toBeTruthy()
  expect(screen.getByText('? Missing or uncertain')).toBeTruthy()
  expect(screen.getByText('✓ Difference accepted; amount retained')).toBeTruthy()
  expect(screen.getByText('Paid — reconciliation not completed')).toBeTruthy()
  expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['About independent payment checks'])
})

test('legacy monetary agreement cannot invent missing identity or foreign-basis comparability', () => {
  const snapshot = reconciliation().snapshot!
  snapshot.expected.basis = 'agreed_amount'
  snapshot.comparison.kind = 'equal'
  const model = fallbackComparison(snapshot)
  expect(model.sections.find(section => section.key === 'identity')!.fields.every(field => field.status === 'unknown')).toBe(true)
  expect(model.sections.find(section => section.key === 'money')!.fields[0].status).toBe('not_comparable')
})

test('partial allocation previews authoritative 1400 remainder and permits overpayment of one Case', async () => {
  const api = services(); render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await allocationTool('Review saved draft'))
  const impact = screen.getByRole('region', { name: 'Whole-group impact' })
  expect(impact.textContent).toContain('$1,400.00')
  expect(impact.textContent).toContain('+$200.00')
  expect(api.confirm).not.toHaveBeenCalled()
  await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(1))
  expect(api.confirm).toHaveBeenCalledWith({ operation_id: expect.any(String), preview_id: 'fixed-preview-1', draft_id: 'private-draft-42', expected_draft_version: 1 })
})

test('draft edits are exact strings and must be durably saved before another impact preview', async () => {
  const api = services(); render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  const input = await screen.findByLabelText('Allocation amount 2 (AUD)')
  fireEvent.change(input, { target: { value: '1200.01' } })
  expect(await allocationToolDisabled('Review saved draft')).toBe(true)
  await userEvent.click(await allocationTool('Save draft'))
  await waitFor(() => expect(api.saveDraft).toHaveBeenCalledTimes(1))
  expect(vi.mocked(api.saveDraft).mock.calls[0][0].lines[1].amount).toBe('1200.01')
  expect(api.confirm).not.toHaveBeenCalled()
})

test('changed source preserves amounts and requires explicit reviewed basis and a new save', async () => {
  const api = services(); render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await screen.findByLabelText('Allocation amount 2 (AUD)')
  vi.mocked(api.workspace).mockResolvedValue({ ...sampleWorkspace(), source_version: 'changed-source' })
  await userEvent.click(await allocationTool('Refresh payment'))
  await screen.findByRole('button', { name: 'Use reviewed source basis for this draft' })
  expect((screen.getByLabelText('Allocation amount 2 (AUD)') as HTMLInputElement).value).toBe('1200.00')
  expect(await allocationToolDisabled('Review saved draft')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Use reviewed source basis for this draft' }))
  await userEvent.click(await allocationTool('Save draft'))
  expect(vi.mocked(api.saveDraft).mock.calls[0][0].source_version).toBe('changed-source')
})

test('reviewed draft basis stays locked until the refreshed source contract is verified', async () => {
  const observedLocks: boolean[] = []
  function Probe({ api }: { api: WorkflowServices }) {
    useLayoutEffect(() => {
      const button = screen.queryByRole('button', { name: 'Use reviewed source basis for this draft' })
      if (button) observedLocks.push(button.matches(':disabled'))
    }, [api])
    return <AllocationPanel services={api} scope="u:team:source" actorId="u" />
  }
  const original = services()
  vi.mocked(original.workspace).mockResolvedValue({ ...sampleWorkspace(), source_version: 'changed-source' })
  const view = render(<Probe api={original} />)
  const button = await screen.findByRole('button', { name: 'Use reviewed source basis for this draft' })
  expect(button.matches(':disabled')).toBe(false)
  const refreshed = services()
  let rejectWorkspace!: (reason: Error) => void
  vi.mocked(refreshed.workspace).mockReturnValue(new Promise((_, reject) => { rejectWorkspace = reject }))
  view.rerender(<Probe api={refreshed} />)
  expect(observedLocks.at(-1)).toBe(true)
  rejectWorkspace(new Error('Current source unavailable'))
  await screen.findByText('Current source unavailable')
  expect(button.matches(':disabled')).toBe(true)
  expect((screen.getByLabelText('Allocation amount 2 (AUD)') as HTMLInputElement).value).toBe('1200.00')
  expect(refreshed.saveDraft).not.toHaveBeenCalled()
})

test('a failed authoritative source refresh keeps the entered draft but disables financial writes', async () => {
  const api = services(); render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await screen.findByLabelText('Allocation amount 2 (AUD)')
  vi.mocked(api.workspace).mockRejectedValue(new Error('Source access changed'))
  await userEvent.click(await allocationTool('Refresh payment'))
  await screen.findByText('Source access changed')
  expect((screen.getByLabelText('Allocation amount 2 (AUD)') as HTMLInputElement).value).toBe('1200.00')
  expect(await allocationToolDisabled('Save draft')).toBe(true)
})

test('a changed proposal basis cannot be approved even by an independent authorised reviewer', () => {
  render(<ProposalReviewPanel proposal={sampleProposal()} actorId="independent" basisCurrent={false} locked={false} onReview={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('basis changed')
  expect(screen.queryByRole('option', { name: 'Approve whole correction group' })).toBeNull()
})

test.each([
  ['applied', 'Applied — allocation updated'],
  ['returned', 'Not applied — returned for changes'],
  ['rejected', 'Not applied — rejected'],
  ['preserved', 'Not applied — original conclusion preserved'],
  ['withdrawn', 'Not applied — withdrawn'],
] as const)('%s proposal history retains amounts and decisions without presenting review work as pending', (state, outcome) => {
  const proposal = sampleProposal()
  proposal.state = state
  proposal.decision_reason = 'Reviewed the complete group and retained the evidence.'
  proposal.independence_error = 'A different reviewer must approve this proposal.'
  proposal.preview.cases[0].state_effect = 'Requires independent review'
  render(<ProposalReviewPanel proposal={proposal} actorId="submitter" basisCurrent={false} locked={false} onReview={vi.fn()} />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.queryByText(/refresh the impact and submit a new version/)).toBeNull()
  expect(screen.queryByText(/Independent Supervisor approval required/)).toBeNull()
  expect(screen.queryByText('Requires independent review')).toBeNull()
  expect(screen.getByRole('columnheader', { name: 'Recorded outcome' })).toBeTruthy()
  expect(screen.getByText(`Recorded outcome: ${outcome}. The amounts below retain the fixed proposal at the time of submission.`)).toBeTruthy()
  expect(screen.getByText(proposal.decision_reason!)).toBeTruthy()
  const row = screen.getByRole('row', { name: /Synthetic Case 2/ })
  expect(row.textContent).toContain('$1,200.00')
  expect(row.textContent).toContain('+$200.00')
  expect(row.textContent).toContain('Original impact reason: Explicit attribution B')
})

test('a needs-update proposal still explains the changed basis and permits explicit revision', () => {
  render(<ProposalReviewPanel proposal={{ ...sampleProposal(), state: 'needs_update' }} actorId="independent" basisCurrent={false} locked={false} onReview={vi.fn()} onRevise={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('basis changed')
  expect(screen.getByRole('button', { name: 'Revise this fixed proposal' }).matches(':disabled')).toBe(false)
  expect(screen.queryByRole('form')).toBeNull()
})

test('lost confirmation survives remount and recovers the original id without a replacement write', async () => {
  const api = services(); vi.mocked(api.confirm).mockRejectedValue(new NetworkError())
  const first = render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await allocationTool('Review saved draft'))
  await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  await screen.findByRole('button', { name: 'Recover original operation' })
  const operationId = vi.mocked(api.confirm).mock.calls[0][0].operation_id
  first.unmount()
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  const recover = await screen.findByRole('button', { name: 'Recover original operation' })
  await userEvent.click(recover)
  await waitFor(() => expect(api.operation).toHaveBeenCalledWith(operationId))
  expect(api.confirm).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('donut.operation.v1:u:team:source:payment:synthetic-source-42:allocation')).toBeNull()
})

test('unknown recovery cannot unlock writes or another user scope', async () => {
  const api = services(); localStorage.setItem('donut.operation.v1:u:team:source:payment:synthetic-source-42:allocation', 'original-op')
  vi.mocked(api.operation).mockResolvedValue({ id: 'original-op', state: 'unknown', message: 'Awaiting result' })
  const view = render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Recover original operation' }))
  expect(await allocationToolDisabled('Save draft')).toBe(true)
  expect(api.confirm).not.toHaveBeenCalled()
  view.unmount()
  render(<AllocationPanel services={api} scope="other:team:source" actorId="other" />)
  await screen.findByLabelText('Allocation amount 1 (AUD)')
  expect(screen.queryByRole('button', { name: 'Recover original operation' })).toBeNull()
})

test.each([false, true])('an unsent confirmation can retry the same operation ID after 404 (remount=%s)', async remount => {
  const api = services()
  vi.mocked(api.confirm).mockRejectedValueOnce(new NetworkError())
  vi.mocked(api.operation).mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'No operation receipt found', {}, undefined, {}))
  const view = render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await allocationTool('Review saved draft'))
  await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  await screen.findByRole('button', { name: 'Recover original operation' })
  const original = vi.mocked(api.confirm).mock.calls[0][0]
  if (remount) { view.unmount(); render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />) }
  await userEvent.click(await screen.findByRole('button', { name: 'Recover original operation' }))
  await screen.findByText(/No result is recorded yet/)
  expect(await allocationToolDisabled('Save draft')).toBe(true)
  if (remount) {
    await userEvent.click(await allocationTool('Review saved draft'))
    await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  } else await userEvent.click(screen.getByRole('button', { name: 'Retry original operation with the same ID' }))
  await waitFor(() => expect(api.confirm).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.confirm).mock.calls[1][0]).toEqual(original)
  expect(localStorage.getItem('donut.operation.v1:u:team:source:payment:synthetic-source-42:allocation')).toBeNull()
})

test('a conflicting retry retains the original ID for recovery instead of creating a replacement operation', async () => {
  const api = services()
  vi.mocked(api.confirm).mockRejectedValueOnce(new NetworkError()).mockRejectedValueOnce(new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Original operation input differs', {}, undefined, {}))
  vi.mocked(api.operation).mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'No receipt yet', {}, undefined, {}))
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await allocationTool('Review saved draft'))
  await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Recover original operation' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Retry original operation with the same ID' }))
  await screen.findByText('Original operation input differs')
  const original = vi.mocked(api.confirm).mock.calls[0][0].operation_id
  expect(localStorage.getItem('donut.operation.v1:u:team:source:payment:synthetic-source-42:allocation')).toBe(original)
  expect(await allocationToolDisabled('Save draft')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Recover original operation' }))
  await waitFor(() => expect(localStorage.getItem('donut.operation.v1:u:team:source:payment:synthetic-source-42:allocation')).toBeNull())
  expect(api.confirm).toHaveBeenCalledTimes(2)
})

test.each(['editor', 'submitter'])('%s cannot approve even when the server supplies a general approve permission', actor => {
  render(<ProposalReviewPanel proposal={sampleProposal()} actorId={actor} locked={false} onReview={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('cannot approve your own')
  expect(screen.queryByRole('option', { name: 'Approve whole correction group' })).toBeNull()
  expect(screen.queryByRole('option', { name: /preserve original/ })).toBeNull()
})

test.each([['returned', 'Amend your retained draft'], ['rejected', 'underlying issue remains unresolved'], ['preserved', 'revalidated and preserved the original conclusion']] as const)('%s has a distinct task and never edits the fixed amounts', (state, text) => {
  render(<ProposalReviewPanel proposal={{ ...sampleProposal(), state }} actorId="independent" locked={false} onReview={vi.fn()} />)
  expect(screen.getByText(new RegExp(text))).toBeTruthy()
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getByText('Unchanged — no automatic recheck')).toBeTruthy()
})

test('an archived affected Case blocks whole-group approval rather than applying half', async () => {
  const proposal = sampleProposal(); proposal.preview.cases[0].archived = true
  const review = vi.fn(); render(<ProposalReviewPanel proposal={proposal} actorId="independent" locked={false} onReview={review} />)
  await userEvent.selectOptions(screen.getByLabelText('Decision'), 'approve')
  fireEvent.change(screen.getByLabelText('Decision reason', { selector: 'textarea' }), { target: { value: 'Checked group' } })
  await userEvent.click(screen.getByLabelText('I reviewed every affected Case and the complete fixed version.'))
  await userEvent.click(screen.getByRole('button', { name: 'Record explicit review outcome' }))
  expect(review).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toContain('restored affected Cases')
})

test.each(['returned', 'rejected', 'needs_update'] as const)('revising a %s proposal keeps its frozen source lines and parent review chain', async state => {
  const api = services()
  const proposal = { ...sampleProposal(), state, lines: [{ case_id: 2, amount: '800.00', attribution: 'Verified source attribution' }], reason: 'Original fixed proposal reason' }
  vi.mocked(api.workspace).mockResolvedValue({ ...sampleWorkspace(), proposals: [proposal] })
  render(<AllocationPanel services={api} scope="u:team:source" actorId="submitter" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Revise this fixed proposal' }))
  expect((screen.getByLabelText('Allocation amount 1 (AUD)') as HTMLInputElement).value).toBe('800.00')
  expect(screen.queryByLabelText('Allocation amount 2 (AUD)')).toBeNull()
  expect(screen.getByText(/Revision of fixed proposal proposal-42/)).toBeTruthy()
  await userEvent.click(await allocationTool('Save draft'))
  expect(vi.mocked(api.saveDraft).mock.calls[0][0]).toMatchObject({ based_on_proposal_id: proposal.id, lines: proposal.lines, reason: proposal.reason })
  expect(api.confirm).not.toHaveBeenCalled()
})

test('completion has no ordinary stage or automatic approval fallback', async () => {
  const api = services()
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={1} scope="u:team:case1" />)
  expect(screen.getByText('Checking payment eligibility…')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Record payment' })).toBeNull()
})

test('recording Paid requires eligible selected evidence but no invented note', async () => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 7, record_paid: { allowed: true, explanation: 'Final payment evidence available', evidence: [{ id: 'actual-42', label: 'Final actual payment 42' }] }, complete: { allowed: false, explanation: 'Unresolved attribution', evidence: [] } })
  api.recordPaid = vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Final payment explicitly recorded' }))
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={7} scope="u:team:case1" />)
  const paid = await screen.findByRole('button', { name: 'Record payment' })
  expect(paid.matches(':disabled')).toBe(true)
  await userEvent.click(screen.getByLabelText('Final actual payment 42'))
  expect(screen.getByRole('button', { name: 'Mark as reconciled' }).matches(':disabled')).toBe(true)
  await userEvent.click(paid)
  await waitFor(() => expect(api.recordPaid).toHaveBeenCalledWith({ operation_id: expect.any(String), expected_version: 7, evidence_ids: ['actual-42'], action_code: 'record_final_payment', reason: '' }))
})

test('stale completion eligibility cannot enable payment recording', async () => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 6, record_paid: { allowed: true, explanation: '', evidence: [] }, complete: { allowed: true, explanation: '', evidence: [] } })
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={7} scope="u:team:case1" />)
  await screen.findByRole('alert')
  expect(screen.queryByRole('button', { name: 'Mark as reconciled' })).toBeNull()
})

test('new payment evidence locks completion immediately even when the Case version is unchanged', async () => {
  const api = services()
  const state = { case_id: 1, case_version: 7, record_paid: { allowed: true, explanation: '', evidence: [{ id: 'actual-42', label: 'Final actual payment 42' }] }, complete: { allowed: false, explanation: 'Unresolved attribution', evidence: [] } }
  api.lifecycle = vi.fn().mockResolvedValue(state)
  api.recordPaid = vi.fn()
  const observed: boolean[] = []
  function Probe({ revision }: { revision: object }) {
    useLayoutEffect(() => {
      const paid = screen.queryByRole('button', { name: 'Record payment' })
      if (paid) observed.push(paid.matches(':disabled'))
    }, [revision])
    return <EvidencedCompletionPanel services={api} caseId={1} caseVersion={7} scope="u:team:case1" evidenceRevision={revision} />
  }
  const view = render(<Probe revision={{}} />)
  await userEvent.click(await screen.findByLabelText('Final actual payment 42'))
  fireEvent.change(screen.getByLabelText('Completion evidence / reason'), { target: { value: 'Checked final execution evidence' } })
  expect(screen.getByRole('button', { name: 'Record payment' }).matches(':disabled')).toBe(false)
  let resolve!: (value: typeof state) => void
  vi.mocked(api.lifecycle).mockReturnValue(new Promise(done => { resolve = done }))
  view.rerender(<Probe revision={{}} />)
  expect(observed.at(-1)).toBe(true)
  resolve({ ...state, record_paid: { allowed: false, explanation: 'Source evidence changed', evidence: [] } })
  await screen.findByText('Source evidence changed')
  expect(screen.getByRole('button', { name: 'Record payment' }).matches(':disabled')).toBe(true)
  expect(api.recordPaid).not.toHaveBeenCalled()
})

test.each(['https://external.example/api/write', '//external.example/api', '/api/../secret', '/api/%2e%2e/write'])('rejects untrusted advertised endpoint %s before any request', endpoint => {
  expect(() => createWorkflowServices({ version: 'phase3-v1', workspace: endpoint, save_draft: '/api/draft', preview: '/api/preview', confirm: '/api/confirm', review: '/api/review', operations: '/api/operations' })).toThrow()
})

test('advertised financial adapter keeps the exact group and stable operation id', async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json({ id: 'stable-op', state: 'succeeded', message: 'Recorded' })); vi.stubGlobal('fetch', fetch)
  const api = createWorkflowServices({ version: 'phase3-v1', workspace: '/api/workspace', save_draft: '/api/draft', preview: '/api/preview', confirm: '/api/confirm', review: '/api/review', operations: '/api/operations' })
  await api.confirm({ operation_id: 'stable-op', preview_id: 'full-group', draft_id: 'private-draft', expected_draft_version: 8 })
  expect(fetch.mock.calls[0][0]).toBe('/api/confirm')
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ operation_id: 'stable-op', preview_id: 'full-group', draft_id: 'private-draft', expected_draft_version: 8 })
})

test('the source entry and Case lifecycle adapters use the published backend routes', async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json({ id: 'stable-op', state: 'succeeded', message: 'Recorded' })); vi.stubGlobal('fetch', fetch)
  await createPaymentWorkflowServices('payment-42').operation('stable-op')
  expect(fetch.mock.calls[0][0]).toBe('/api/payment-workflow-operations?operation_id=stable-op')
  const lifecycle = createLifecycleServices(12)
  await lifecycle.recordPaid!({ operation_id: 'stable-op', expected_version: 3, evidence_ids: ['payment-42'], reason: 'Final execution checked' })
  expect(fetch.mock.calls[1][0]).toBe('/api/cases/12/payment-completion')
  expect(JSON.parse(fetch.mock.calls[1][1].body).evidence_ids).toEqual(['payment-42'])
  await lifecycle.operation('stable-op')
  expect(fetch.mock.calls[2][0]).toBe('/api/case-financial-operations/stable-op')
})

test('retrying a comparison is versioned and accepts an optional note', async () => {
  const api = services()
  api.compare = vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Comparison recorded' }))
  render(<AllocationPanel services={api} scope="u:team" actorId="u" comparisonCaseVersion={7} />)
  const compare = await allocationTool('Run check')
  expect(compare.matches(':disabled')).toBe(false)
  fireEvent.change(screen.getByLabelText('Comparison reason'), { target: { value: 'Compare confirmed allocation with current calculation' } })
  await userEvent.click(compare)
  expect(api.compare).toHaveBeenCalledWith({ operation_id: expect.any(String), expected_case_version: 7, reason: 'Compare confirmed allocation with current calculation' })
  expect(api.confirm).not.toHaveBeenCalled()
})

test('Review allocation saves a source-backed choice and previews without confirming money', async () => {
  const api = services()
  const workspace = { ...sampleWorkspace(), draft: null, candidates: [{ ...sampleWorkspace().candidates[0], source_attribution: 'Source identifiers match Case #1.' }] }
  vi.mocked(api.workspace).mockResolvedValue(workspace)
  vi.mocked(api.saveDraft).mockImplementation(async input => ({ id: 'new-draft', version: 1, source_version: input.source_version, allocation_version: input.allocation_version, lines: input.lines.map(line => ({ ...line, attribution: 'Source identifiers match Case #1.' })), reason: 'Allocate retained payment evidence to the selected Cases.' }))
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" comparisonCaseId={1} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add allocation line' }))
  fireEvent.change(screen.getByLabelText('Allocation amount 1 (AUD)'), { target: { value: '1000.00' } })
  await userEvent.selectOptions(screen.getByLabelText('Attribution basis 1'), 'source_identifier')
  expect(screen.queryByLabelText('Attribution evidence 1')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Check allocation' }))
  await screen.findByRole('region', { name: 'Whole-group impact' })
  expect(api.saveDraft).toHaveBeenCalledWith(expect.objectContaining({ reason: '', action_code: 'allocate_payment', lines: [expect.objectContaining({ attribution_code: 'source_identifier', amount: '1000.00' })] }))
  expect(api.preview).toHaveBeenCalledTimes(1)
  expect(api.confirm).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Confirm allocation' }).matches(':disabled')).toBe(true)
})

test('one-step review retains the saved draft and stops when source changes after save', async () => {
  const api = services()
  vi.mocked(api.workspace).mockResolvedValueOnce(sampleWorkspace()).mockResolvedValue({ ...sampleWorkspace(), source_version: 'new-source' })
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Check allocation' }))
  await screen.findByRole('button', { name: 'Use reviewed source basis for this draft' })
  expect(api.saveDraft).toHaveBeenCalledTimes(1)
  expect(api.preview).not.toHaveBeenCalled()
  expect(api.confirm).not.toHaveBeenCalled()
  expect((screen.getByLabelText('Allocation amount 1 (AUD)') as HTMLInputElement).value).toBe('1000.00')
})

test('an optional completion note cannot satisfy a new reopening reason', async () => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 7, record_paid: { allowed: false, explanation: '', evidence: [] }, complete: { allowed: false, explanation: '', evidence: [] }, reopen: { allowed: true, explanation: 'Retain the old conclusion', evidence: [] } })
  api.reopen = vi.fn()
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={7} scope="u:team:case1" />)
  fireEvent.change(await screen.findByLabelText('Completion evidence / reason'), { target: { value: 'Optional earlier note' } })
  const reopen = screen.getByRole('button', { name: 'Reopen reconciliation with a reason' })
  expect(reopen.matches(':disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('Reason for reopening', { selector: 'textarea' }), { target: { value: 'New evidence invalidates the previous conclusion' } })
  expect(reopen.matches(':disabled')).toBe(false)
})

test('a matched payment pre-fills its own available balance for this Case only; nothing is saved', async () => {
  const api = services()
  const matched = { ...sampleWorkspace(), draft: null, amount: { amount: '390.00', currency: 'AUD' }, remaining: { amount: '390.00', currency: 'AUD' }, candidates: sampleWorkspace().candidates.map(item => item.case_id === 1 ? { ...item, source_attribution: 'Source identifiers match Case #1.' } : item) }
  vi.mocked(api.workspace).mockResolvedValue(matched)
  const amounts: ({ amount: string; draft: boolean } | null)[] = []
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" compact comparisonCaseId={1} suggestedAmount="390.00" onCaseAmountChange={value => amounts.push(value)} />)
  // The evidenced 390.00 is kept even though the Case expects 1000.00; the Case is applied without a picker.
  const amount = await screen.findByLabelText('Allocation amount 1 (AUD)')
  expect((amount as HTMLInputElement).value).toBe('390.00')
  expect(screen.getByText('Amount for Case #1 (AUD)')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Case 1 / })).toBeNull()
  expect(screen.getByText('From the available balance · not saved')).toBeTruthy()
  expect(amounts.at(-1)).toEqual({ amount: '390.00', draft: true })
  expect(api.saveDraft).not.toHaveBeenCalled()
  fireEvent.change(amount, { target: { value: '380.00' } })
  expect(screen.queryByText('From the available balance · not saved')).toBeNull()
  expect(screen.getByRole('button', { name: 'Split across Cases' })).toBeTruthy()
})

test('no amount is suggested when the suggestion no longer equals the authoritative balance', async () => {
  const api = services()
  vi.mocked(api.workspace).mockResolvedValue({ ...sampleWorkspace(), draft: null, candidates: sampleWorkspace().candidates.map(item => item.case_id === 1 ? { ...item, source_attribution: 'Source identifiers match Case #1.' } : item) })
  render(<AllocationPanel services={api} scope="u:team:source" actorId="u" compact comparisonCaseId={1} suggestedAmount="390.00" />)
  expect(((await screen.findByLabelText('Allocation amount 1 (AUD)')) as HTMLInputElement).value).toBe('')
})
