// @vitest-environment jsdom
import { allocationTool, allocationToolDisabled } from '../test/allocationTools.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LiveReconciliation from './LiveReconciliation.tsx'
import EvidencedCompletionPanel from './EvidencedCompletionPanel.tsx'
import { getReconciliation } from '../api/reconciliation.ts'
import { createWorkflowServices, createLifecycleServices } from './workflowServices.ts'
import { sampleDetails, samplePreview, sampleWorkspace } from './workflowFixtures.ts'
import { NetworkError } from '../api/http.ts'
import type { WorkflowAdvertisement, WorkflowServices } from './workflow.ts'

vi.mock('../auth/AuthContext.tsx', () => ({ useOptionalAuth: () => ({ identity: { user: { id: 'actor' }, operations_team_id: 'team', capabilities: ['operations'] } }) }))
vi.mock('../api/reconciliation.ts', () => ({ getReconciliation: vi.fn(), recordInvestigation: vi.fn(), reviewInvestigation: vi.fn() }))
vi.mock('./workflowServices.ts', () => ({ createWorkflowServices: vi.fn(), createLifecycleServices: vi.fn() }))
const advertised: WorkflowAdvertisement = { version: 'phase3-v1', workspace: '/api/workspace', save_draft: '/api/draft', preview: '/api/preview', confirm: '/api/confirm', review: '/api/review', operations: '/api/operations' }
const services = (): WorkflowServices => ({
  workspace: vi.fn().mockResolvedValue(sampleWorkspace()),
  saveDraft: vi.fn(), preview: vi.fn().mockResolvedValue(samplePreview()),
  confirm: vi.fn().mockRejectedValue(new NetworkError()), review: vi.fn(),
  operation: vi.fn().mockImplementation(async id => ({ id, state: 'succeeded', message: 'Recovered original operation' })),
})
afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  vi.mocked(getReconciliation).mockImplementation(async caseId => ({ case_id: caseId, snapshot: null, detail_comparison: { ...sampleDetails(), case_id: caseId, current: false }, workflow: advertised, investigation: { version: 0, entries: [] }, permissions: { can_record_investigation: false } }))
  vi.mocked(createLifecycleServices).mockReturnValue({ operation: vi.fn() })
})

test('initial allocation is available without an existing comparison and recovery follows the shared payment across Cases', async () => {
  const api = services()
  vi.mocked(createWorkflowServices).mockReturnValue(api)
  const view = render(<LiveReconciliation caseId={1} revision={1} />)
  await userEvent.click(await allocationTool('Review saved draft'))
  expect(api.preview).toHaveBeenCalledTimes(1)
  await userEvent.click(screen.getByLabelText('I reviewed the full source balance and every affected Case.'))
  await userEvent.click(screen.getByRole('button', { name: 'Confirm allocation' }))
  await screen.findByRole('button', { name: 'Recover original operation' })
  const operationId = vi.mocked(api.confirm).mock.calls[0][0].operation_id
  view.rerender(<LiveReconciliation caseId={2} revision={1} />)
  await screen.findByLabelText('Allocation amount 1 (AUD)')
  expect(await allocationToolDisabled('Save draft')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Recover original operation' }))
  await waitFor(() => expect(api.operation).toHaveBeenCalledWith(operationId))
  expect(api.confirm).toHaveBeenCalledTimes(1)
})

test('one Case can choose among the server-advertised payment sources', async () => {
  const first = services(), second = services()
  vi.mocked(second.workspace).mockResolvedValue({ ...sampleWorkspace(), payment_id: 'second-payment', source_label: 'Second actual payment' })
  const secondRoutes = { ...advertised, workspace: '/api/second/workspace' }
  vi.mocked(createWorkflowServices).mockImplementation(routes => routes.workspace === secondRoutes.workspace ? second : first)
  vi.mocked(getReconciliation).mockResolvedValue({ case_id: 1, snapshot: null, detail_comparison: sampleDetails(), workflow_options: [{ payment_id: 'synthetic-source-42', label: 'First source', workflow: advertised }, { payment_id: 'second-payment', label: 'Second source', workflow: secondRoutes }], investigation: { version: 0, entries: [] }, permissions: { can_record_investigation: false } })
  render(<LiveReconciliation caseId={1} revision={1} />)
  // Neither source names this Case, so nothing is chosen and no workspace loads.
  await screen.findByRole('heading', { name: 'No payment is linked to this Case yet' })
  expect(first.workspace).not.toHaveBeenCalled()
  expect(screen.queryByText('Synthetic Above EA payment')).toBeNull()
  await userEvent.click(screen.getByText('Find another payment'))
  await userEvent.click(screen.getByRole('radio', { name: /Second source/ }))
  await screen.findByText('Second actual payment')
  expect(second.workspace).toHaveBeenCalled()
  expect(first.workspace).not.toHaveBeenCalled()
})

test('a uniquely matched payment opens with its evidence; a SOW-only match must be chosen', async () => {
  const first = services(), second = services()
  vi.mocked(second.workspace).mockResolvedValue({ ...sampleWorkspace(), payment_id: 'second-payment', source_label: 'Second actual payment' })
  const secondRoutes = { ...advertised, workspace: '/api/second/workspace' }
  vi.mocked(createWorkflowServices).mockImplementation(routes => routes.workspace === secondRoutes.workspace ? second : first)
  const matched = { payment_id: 'second-payment', label: 'Payroll Feb · row 2', workflow: secondRoutes, source_name: 'Payroll Feb', row: 'row 2', relation: 'identifier' as const, reliable: true, reasons: ['Payment ID AEA-1'], issues: [], amount: { amount: '390.00', currency: 'AUD' }, amount_basis: 'above_ea_supplement', payment_date: '2026-02-28', allocated: { amount: '0.00', currency: 'AUD' }, available: { amount: '390.00', currency: 'AUD' }, usable: true }
  const sowOnly = { payment_id: 'synthetic-source-42', label: 'Newest import', workflow: advertised, relation: 'reference' as const, reliable: false, reasons: ['SOW SOW-1'], issues: ['Payment ID is not stated by the payment (Case: AEA-1)'] }
  vi.mocked(getReconciliation).mockResolvedValue({ case_id: 1, snapshot: null, detail_comparison: sampleDetails(), workflow_options: [sowOnly, matched], investigation: { version: 0, entries: [] }, permissions: { can_record_investigation: false } })
  const view = render(<LiveReconciliation caseId={1} revision={1} />)
  const card = await screen.findByRole('region', { name: 'Related payment' })
  expect(card.textContent).toContain('Payment ID AEA-1 matches')
  expect(card.textContent).toContain('$390.00')
  await screen.findByText('Second actual payment')
  expect(first.workspace).not.toHaveBeenCalled()
  // Choosing another payment shows both related options; none is preselected.
  await userEvent.click(screen.getByRole('button', { name: 'Choose another payment' }))
  const radios = screen.getAllByRole('radio')
  expect(radios.every(radio => !(radio as HTMLInputElement).checked)).toBe(true)
  expect(screen.getByText('Only the SOW reference matches · 1 check needed')).toBeTruthy()
  view.unmount()
})

test('refreshing completion eligibility discards old evidence and requires a new visible selection', async () => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 7, record_paid: { allowed: true, explanation: 'Allowed', evidence: [{ id: 'old-payment', label: 'Old payment' }] }, complete: { allowed: false, explanation: 'Blocked', evidence: [] } })
  api.recordPaid = vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Paid' }))
  const view = render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={7} scope="actor:team:case:1" />)
  await userEvent.click(await screen.findByLabelText('Old payment'))
  await userEvent.click(screen.getByRole('button', { name: 'Add Completion note' }))
  expect(screen.getByRole('dialog', { name: 'Completion note' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Completion evidence / reason'), { target: { value: 'Reviewed final evidence' } })
  const refreshed = { ...api, lifecycle: vi.fn().mockResolvedValue({ case_id: 1, case_version: 8, record_paid: { allowed: true, explanation: 'Allowed', evidence: [{ id: 'new-payment', label: 'New payment' }] }, complete: { allowed: false, explanation: 'Blocked', evidence: [] } }) }
  view.rerender(<EvidencedCompletionPanel services={refreshed} caseId={1} caseVersion={8} scope="actor:team:case:1" />)
  await screen.findByLabelText('New payment')
  await userEvent.click(screen.getByRole('button', { name: 'Edit Completion note' }))
  expect(screen.getByRole('dialog', { name: 'Completion note' })).toBeTruthy()
  expect((screen.getByLabelText('Completion evidence / reason') as HTMLTextAreaElement).value).toBe('Reviewed final evidence')
  await userEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect((screen.getByLabelText('New payment') as HTMLInputElement).checked).toBe(false)
  const submit = screen.getByRole('button', { name: 'Record payment' })
  expect(submit.matches(':disabled')).toBe(true)
  await userEvent.click(submit)
  expect(api.recordPaid).not.toHaveBeenCalled()
  await userEvent.click(screen.getByLabelText('New payment'))
  await userEvent.click(submit)
  expect(api.recordPaid).toHaveBeenCalledWith(expect.objectContaining({ expected_version: 8, evidence_ids: ['new-payment'] }))
})

test('reopening uses the distinct lifecycle action and requires a reason', async () => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 9, record_paid: { allowed: false, explanation: 'Already paid', evidence: [] }, complete: { allowed: false, explanation: 'Already reconciled', evidence: [] }, reopen: { allowed: true, explanation: 'Withdraw the old conclusion', evidence: [], can_invalidate_payment: true } })
  api.reopen = vi.fn().mockImplementation(async input => ({ id: input.operation_id, state: 'succeeded', message: 'Reopened' }))
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={9} scope="actor:team:case:1" />)
  const reopen = await screen.findByRole('button', { name: 'Reopen reconciliation with a reason' })
  expect(reopen.matches(':disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('Reason for reopening', { selector: 'textarea' }), { target: { value: 'Payment evidence was corrected' } })
  await userEvent.click(screen.getByLabelText('The evidence no longer establishes final payment; return to Payroll Processing.'))
  await userEvent.click(reopen)
  expect(api.reopen).toHaveBeenCalledWith(expect.objectContaining({ expected_version: 9, reason: 'Payment evidence was corrected', payment_invalidated: true }))
})

test.each([
  { allowed: false, hasEndpoint: true },
  { allowed: true, hasEndpoint: false },
])('reopening needs current eligibility and an available command (%j)', async ({ allowed, hasEndpoint }) => {
  const api = services()
  api.lifecycle = vi.fn().mockResolvedValue({ case_id: 1, case_version: 9, record_paid: { allowed: false, explanation: 'Current payment eligibility', evidence: [] }, complete: { allowed: false, explanation: 'Not yet complete', evidence: [] }, reopen: { allowed, explanation: 'Retain payment history', evidence: [] } })
  if (hasEndpoint) api.reopen = vi.fn()
  render(<EvidencedCompletionPanel services={api} caseId={1} caseVersion={9} scope="actor:team:case:1" />)
  await screen.findByText('Current payment eligibility')
  expect(screen.queryByLabelText('Reason for reopening', { selector: 'textarea' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Reopen reconciliation with a reason' })).toBeNull()
})
