// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getReconciliation, recordInvestigation } from '../api/reconciliation.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import { reconciliation } from '../test/fixtures.ts'
import LiveReconciliation from './LiveReconciliation.tsx'
vi.mock('../api/reconciliation.ts', () => ({ getReconciliation: vi.fn(), recordInvestigation: vi.fn() }))
afterEach(cleanup)
beforeEach(() => { vi.mocked(getReconciliation).mockResolvedValue(reconciliation()) })

test('missing PS code exposes a contextual edit action without a financial write', async () => {
  const data = reconciliation()
  data.assessment = { state: 'needs_action', reasons: [{ code: 'PS_CODE_NOT_RECORDED', message: 'PS code not recorded', kind: 'action' }], freshness: 'current', case_version: 1, comparison_version: 2, expected: null, actual: null, variance: null, amount_basis: null, policy_version: 1, evaluated_at: '2026-11-09T00:00:00Z', next_action: null }
  vi.mocked(getReconciliation).mockResolvedValue(data)
  const edit = vi.fn()
  render(<LiveReconciliation caseId={12} revision={1} onEditPSCode={edit} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add PS code' }))
  expect(edit).toHaveBeenCalledTimes(1)
  expect(recordInvestigation).not.toHaveBeenCalled()
})
async function fillInvestigation() {
  const user = userEvent.setup()
  await screen.findByRole('form', { name: 'Record investigation' })
  await user.selectOptions(screen.getByLabelText('Follow-up status'), 'awaiting_finance')
  await user.click(screen.getByRole('button', { name: 'Add Investigation note' }))
  await user.type(screen.getByRole('textbox', { name: 'Investigation note' }), 'Asked payroll to check the short payment')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await user.type(screen.getByLabelText('Finance contact or team'), 'Payroll')
  await user.type(screen.getByLabelText('Evidence reference'), 'Synthetic email 123')
  return user
}

test('records via the real adapter boundary while retaining the amount difference', async () => {
  vi.mocked(recordInvestigation).mockImplementation(async (_id, entry) => ({ version: 1, entries: [{ ...entry, id: 'entry', actor_name: 'Ops', recorded_at: '2026-10-21T00:00:00Z' }] }))
  render(<LiveReconciliation caseId={12} revision={1} />)
  const user = await fillInvestigation()
  await user.click(screen.getByRole('button', { name: 'Record investigation' }))
  await screen.findByText('Investigation recorded. The payment difference and case stage are unchanged.')
  expect(recordInvestigation).toHaveBeenCalledWith(12, expect.objectContaining({ status: 'awaiting_finance', expected_version: 0, run_version: 2, note: 'Asked payroll to check the short payment' }))
  expect(screen.getByText('−$10.00')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /reconciled|approve|pay now/i })).toBeNull()
})

test.each(['stale', 'unavailable'] as const)('%s comparison cannot accept an investigation', async scenario => {
  vi.mocked(getReconciliation).mockResolvedValue(reconciliation(12, scenario))
  render(<LiveReconciliation caseId={12} revision={1} />)
  await waitFor(() => expect(screen.queryByText('Loading payment comparison…')).toBeNull())
  const button = screen.queryByRole('button', { name: 'Record investigation' }) as HTMLButtonElement | null
  expect(button === null || button.disabled).toBe(true)
  expect(recordInvestigation).not.toHaveBeenCalled()
})

test('permission denial preserves the note and stops further writes', async () => {
  vi.mocked(recordInvestigation).mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'Access changed', {}, undefined, {}))
  render(<LiveReconciliation caseId={12} revision={1} />)
  const user = await fillInvestigation()
  await user.click(screen.getByRole('button', { name: 'Record investigation' }))
  await screen.findByText(/Your access changed. This investigation was not recorded/)
  expect(screen.getByLabelText('Investigation note', { selector: 'textarea' }).textContent).toBe('Asked payroll to check the short payment')
  expect((screen.getByRole('button', { name: 'Record investigation' }) as HTMLButtonElement).disabled).toBe(true)
})

test('lost save response reloads history and confirms the original submission without resending', async () => {
  const data = reconciliation()
  vi.mocked(recordInvestigation).mockImplementation(async (_id, entry) => {
    data.investigation = { version: 1, entries: [{ ...entry, id: 'saved-entry', actor_name: 'Ops', recorded_at: '2026-10-21T00:00:00Z' }] }
    vi.mocked(getReconciliation).mockResolvedValue(data)
    throw new NetworkError()
  })
  render(<LiveReconciliation caseId={12} revision={1} />)
  const user = await fillInvestigation()
  await user.click(screen.getByRole('button', { name: 'Record investigation' }))
  await user.click(await screen.findByRole('button', { name: 'Check latest investigation' }))
  await screen.findByText('Investigation recorded. The payment difference and case stage are unchanged.')
  expect(recordInvestigation).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Investigation note', { selector: 'textarea' }).textContent).toBe('')
})

test('Operations submits a difference for independent Supervisor review without accepting it', async () => {
  const data = reconciliation()
  data.permissions.can_accept_difference = true
  vi.mocked(getReconciliation).mockResolvedValue(data)
  vi.mocked(recordInvestigation).mockImplementation(async (_id, entry) => {
    data.investigation = { version: 1, entries: [{ ...entry, id: 'accepted', actor_name: 'Ops', recorded_at: '2026-10-21T00:00:00Z' }] }
    data.snapshot = { ...data.snapshot!, difference_reviewed: false }
    return data.investigation
  })
  const user = userEvent.setup()
  render(<LiveReconciliation caseId={12} revision={1} />)
  await screen.findByRole('form', { name: 'Record investigation' })
  await user.selectOptions(screen.getByLabelText('Follow-up status'), 'pending_review')
  await user.click(screen.getByRole('button', { name: 'Submit for supervisor review' }))
  expect(recordInvestigation).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Add Investigation note' }))
  await user.type(screen.getByRole('textbox', { name: 'Investigation note' }), 'Documented adjustment understood and accepted')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await user.type(screen.getByLabelText('Evidence reference'), 'Synthetic payroll reply 42')
  await user.click(screen.getByRole('button', { name: 'Submit for supervisor review' }))
  expect(await screen.findAllByText(/Awaiting supervisor review/)).not.toHaveLength(0)
  expect(screen.getByText('−$10.00')).toBeTruthy()
  expect(recordInvestigation).toHaveBeenCalledWith(12, expect.objectContaining({ status: 'pending_review', finance_contact: '' }))
  expect(getReconciliation).toHaveBeenCalledTimes(2)
})

test('acceptance is unavailable when server has unresolved evidence issues', async () => {
  render(<LiveReconciliation caseId={12} revision={1} />)
  await screen.findByRole('form', { name: 'Record investigation' })
  expect(screen.queryByRole('option', { name: 'Submit difference for supervisor review' })).toBeNull()
})

test('payment tasks expose one operation at a time while preserving an entered follow-up', async () => {
  const data = reconciliation()
  data.assessment = { state: 'needs_action', reasons: [{ code: 'AMOUNT_DIFFERENCE', message: 'Payment is below expected.', kind: 'action' }], freshness: 'current', case_version: 1, comparison_version: 2, expected: { amount: '100.00', currency: 'AUD' }, actual: { amount: '90.00', currency: 'AUD' }, variance: { amount: '-10.00', currency: 'AUD' }, amount_basis: 'above_ea', policy_version: 1, evaluated_at: '2026-11-07T00:00:00Z', next_action: { code: 'review_payment', label: 'Review payment exception', href: '/cases/12#case-payment-review' } }
  vi.mocked(getReconciliation).mockResolvedValue(data)
  const taskView = render(<LiveReconciliation caseId={12} revision={1} />)
  await screen.findByRole('heading', { name: 'Payment needs action' })
  expect(screen.queryByRole('form', { name: 'Record investigation' })).toBeNull()
  const historyDisclosure = screen.getByText('Amounts, source evidence and history').closest('details')!
  await userEvent.click(screen.getByText('Amounts, source evidence and history'))
  expect(historyDisclosure.open).toBe(true)
  // Automatic comparisons may change before the operator first opens follow-up.
  const refreshed = { ...data, snapshot: { ...data.snapshot!, run_id: 'new-current-run', run_version: 3 } }
  vi.mocked(getReconciliation).mockResolvedValue(refreshed)
  taskView.rerender(<LiveReconciliation caseId={12} revision={2} />)
  await waitFor(() => expect(getReconciliation).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.queryByText('Loading payment comparison…')).toBeNull())
  expect(historyDisclosure.open).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Follow up or review' }))
  const user = await fillInvestigation()
  await user.click(screen.getByRole('button', { name: 'Review evidence' }))
  expect(screen.queryByRole('form', { name: 'Record investigation' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Follow up or review' }))
  expect(screen.getByLabelText('Investigation note', { selector: 'textarea' }).textContent).toContain('Asked payroll')
  expect(recordInvestigation).not.toHaveBeenCalled()
})
