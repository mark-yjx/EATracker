// @vitest-environment jsdom
import { fillNote } from '../test/noteField.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { getPayrollCycles, getPayrollSettings, getPayrollHistory, savePayrollSettings, savePayrollCycle, getCasePayroll, selectPayrollCycle, type Cycle, type CasePayroll } from '../api/payroll.ts'
import { getCase, getCaseActions, getCaseHistory, getTransferRecipients, recordCaseAction, editCaseAction, transferCase, type CaseAction, type CaseRecord } from '../api/caseDetails.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import * as dateTime from '../dateTime.ts'
import { caseRecord } from '../test/fixtures.ts'
import PayrollCalendar from './PayrollCalendar.tsx'
import CasePayrollPanel from './CasePayrollPanel.tsx'
import CaseCoordination from './CaseCoordination.tsx'

vi.mock('../api/payroll.ts', () => ({ getPayrollCycles: vi.fn(), getPayrollSettings: vi.fn(), getPayrollHistory: vi.fn(), savePayrollSettings: vi.fn(), savePayrollCycle: vi.fn(), getCasePayroll: vi.fn(), selectPayrollCycle: vi.fn() }))
vi.mock('../api/caseDetails.ts', () => ({ getCase: vi.fn(), getCaseActions: vi.fn(), getCaseHistory: vi.fn(), getTransferRecipients: vi.fn(), recordCaseAction: vi.fn(), editCaseAction: vi.fn(), completeCaseAction: vi.fn(), transferCase: vi.fn() }))
vi.mock('../auth/AuthContext.tsx', () => ({ useOptionalAuth: vi.fn() }))
const settings = { version: 0, warning_days: null, special_deadline: null, special_label: null, special_source: null, timezone: 'Australia/Sydney', day_basis: 'calendar_days' }
const cycle: Cycle = { id: 'cycle-1', version: 1, label: 'Synthetic fortnight', period_start: '2026-10-01', period_end: '2026-10-14', cutoff: '2026-10-10', pay_date: '2026-10-15', source: 'Synthetic calendar', active: true }
const risk: CasePayroll = { case_id: 12, case_version: 1, cycle: null, settings, state: 'not_configured', explanation: 'Select a sourced cycle.', evaluated_on: '2026-10-07', reasons: [] }
const identity = { user: { id: 'ops', username: 'ops', display_name: 'Ops', active: true }, operations_team_id: 'team', capabilities: ['operations', 'case_supervisor'] }
afterEach(cleanup)
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(useOptionalAuth).mockReturnValue({ identity } as ReturnType<typeof useOptionalAuth>)
  vi.mocked(getPayrollSettings).mockResolvedValue(settings)
  vi.mocked(getPayrollCycles).mockResolvedValue([cycle])
  vi.mocked(getPayrollHistory).mockResolvedValue([])
  vi.mocked(getCasePayroll).mockResolvedValue(risk)
  vi.mocked(getCase).mockResolvedValue({ ...caseRecord(), version: 2 })
  vi.mocked(getCaseActions).mockResolvedValue([])
  vi.mocked(getCaseHistory).mockResolvedValue([])
  vi.mocked(savePayrollSettings).mockResolvedValue({ ...settings, version: 1 })
  vi.mocked(savePayrollCycle).mockResolvedValue({ ...cycle, version: 2 })
  vi.mocked(getTransferRecipients).mockResolvedValue([{ user_id: 'other', display_name: 'Colleague', active: true }])
})

test('unconfigured reminders stay blank; zero calendar days is an explicit configuration', async () => {
  const user = userEvent.setup(), changed = vi.fn()
  vi.mocked(savePayrollSettings).mockResolvedValue({ ...settings, warning_days: 0, version: 1 })
  render(<PayrollCalendar onChange={changed} />)
  await user.click(await screen.findByRole('tab', { name: 'Reminder rules' }))
  await user.click(await screen.findByRole('button', { name: 'Edit reminder settings' }))
  const input = screen.getByLabelText('Calendar days before cutoff') as HTMLInputElement
  expect(input.value).toBe('')
  await user.type(input, '0')
  await fillNote('Configuration change reason', 'Team confirmed cutoff-day reminders')
  await user.click(screen.getByRole('button', { name: 'Save reminders' }))
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(savePayrollSettings).toHaveBeenCalledWith(expect.objectContaining({ expected_version: 0, warning_days: 0, special_deadline: null, reason: 'Team confirmed cutoff-day reminders' }))
})

test('Operations can read settings and select a cycle but cannot edit team policy', async () => {
  vi.mocked(useOptionalAuth).mockReturnValue({ identity: { ...identity, capabilities: ['operations'] } } as ReturnType<typeof useOptionalAuth>)
  const user = userEvent.setup(), updated = vi.fn()
  vi.mocked(selectPayrollCycle).mockResolvedValue({ ...risk, cycle, case_version: 2 })
  render(<><PayrollCalendar onChange={vi.fn()} /><CasePayrollPanel record={caseRecord()} locked={false} onRecord={updated} /></>)
  await user.click(await screen.findByRole('tab', { name: 'Reminder rules' }))
  await screen.findByText('Team reminders')
  expect(screen.queryByRole('button', { name: 'Edit reminder settings' })).toBeNull()
  await user.click(await screen.findByRole('button', { name: 'Select applicable payroll cycle' }))
  await user.selectOptions(screen.getByLabelText('Payroll cycle'), 'cycle-1')
  await fillNote('Cycle selection reason', 'Confirmed with payroll')
  await user.click(screen.getByRole('button', { name: 'Save cycle selection' }))
  await waitFor(() => expect(updated).toHaveBeenCalled())
  expect(selectPayrollCycle).toHaveBeenCalledWith(12, { expected_case_version: 1, cycle_id: 'cycle-1', reason: 'Confirmed with payroll' })
})

test('an uncertain configuration save requires reviewing persisted state before another write', async () => {
  vi.mocked(savePayrollSettings).mockRejectedValue(new NetworkError())
  const user = userEvent.setup()
  render(<PayrollCalendar onChange={vi.fn()} />)
  await user.click(await screen.findByRole('tab', { name: 'Reminder rules' }))
  await user.click(await screen.findByRole('button', { name: 'Edit reminder settings' }))
  await user.type(screen.getByLabelText('Calendar days before cutoff'), '3')
  await fillNote('Configuration change reason', 'Agreed reminder')
  await user.click(screen.getByRole('button', { name: 'Save reminders' }))
  await screen.findByRole('button', { name: 'Reload configuration for review' })
  expect((screen.getByRole('group', { name: 'Reminder settings' }) as HTMLFieldSetElement).disabled).toBe(true)
  expect(savePayrollSettings).toHaveBeenCalledOnce()
  expect((screen.getByLabelText('Configuration change reason', { selector: 'textarea' }) as HTMLTextAreaElement).value).toBe('Agreed reminder')
})

test('handover requires a recipient and reason and uses the loaded Case version', async () => {
  vi.mocked(transferCase).mockResolvedValue({ ...caseRecord(), version: 2, owner_user_id: 'other' })
  const user = userEvent.setup(), updated = vi.fn()
  render(<CaseCoordination record={caseRecord()} locked={false} onRecord={updated} />)
  await user.click(screen.getByRole('button', { name: 'Transfer case' }))
  await user.selectOptions(screen.getByLabelText('New owner'), 'other')
  await fillNote('Handover reason', 'Covering leave')
  await user.click(screen.getByRole('button', { name: 'Confirm handover' }))
  await waitFor(() => expect(updated).toHaveBeenCalled())
  expect(transferCase).toHaveBeenCalledWith(12, { expected_version: 1, new_owner_user_id: 'other', reason: 'Covering leave' })
})

test('new Case version freezes an open next-action draft until explicit refresh', async () => {
  const user = userEvent.setup()
  const view = render(<CaseCoordination record={caseRecord()} locked={false} onRecord={vi.fn()} />)
  await user.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Contact payroll')
  view.rerender(<CaseCoordination record={{ ...caseRecord(), version: 2 }} locked={false} onRecord={vi.fn()} />)
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(true)
  expect(recordCaseAction).not.toHaveBeenCalled()
  expect((screen.getByLabelText('Action description', { selector: 'textarea' }) as HTMLTextAreaElement).value).toBe('Contact payroll')
  expect(screen.getByRole('button', { name: 'Review latest Case' })).toBeTruthy()
})


test('task deadline advances from server time even if the laptop clock is wrong', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2099-01-01T00:00:00Z'))
  let elapsed = 0
  const monotonic = vi.spyOn(performance, 'now').mockImplementation(() => elapsed)
  try {
    const record = caseRecord()
    record.current_action = { id: 1, case_id: 12, description: 'Confirm evidence', deadline: '2026-10-23T03:01:00Z', deadline_source: 'Synthetic plan', status: 'active', due_state: 'due_today', due_evaluation: { evaluated_on: '2026-10-23', evaluated_at: '2026-10-23T03:00:00Z', timezone: 'Australia/Sydney', rule_version: 'due-v2-minute' }, responsible_user_id: 'owner', responsible_display_name: 'Case owner', responsible_active: true, case_version: 1 }
    await act(async () => { render(<CaseCoordination record={record} locked={false} onRecord={vi.fn()} />) })
    expect(screen.getByText(/^Due today ·/)).toBeTruthy()
    elapsed = 60_000
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(screen.getByText(/^Overdue ·/)).toBeTruthy()
  } finally {
    monotonic.mockRestore()
    vi.useRealTimers()
  }
})

const rejected = (fields: Record<string, string> = {}) => new ApiError(422, 'VALIDATION_ERROR', 'Check the request fields.', fields, undefined, {})
function action(overrides: Partial<CaseAction> = {}): CaseAction {
  return { id: 10, case_id: 12, description: 'Contact payroll', deadline: null, deadline_source: null, status: 'active', due_state: 'no_deadline', due_evaluation: null, responsible_user_id: 'owner', responsible_display_name: 'Owner', responsible_active: true, case_version: 2, ...overrides }
}
function CoordinationHarness({ initial = caseRecord() }: { initial?: CaseRecord }) {
  const [record, setRecord] = useState(initial)
  return <CaseCoordination record={record} locked={false} onRecord={setRecord} />
}
function SelectionHarness() {
  const [record, setRecord] = useState(caseRecord())
  return <CasePayrollPanel record={record} locked={false} onRecord={setRecord} />
}
async function openReminders() {
  await userEvent.click(await screen.findByRole('tab', { name: 'Reminder rules' }))
  await userEvent.click(screen.getByRole('button', { name: 'Edit reminder settings' }))
  await userEvent.type(screen.getByLabelText('Calendar days before cutoff'), '3')
  await fillNote('Configuration change reason', 'Agreed reminder')
}

test('a definite payroll field rejection keeps the draft editable and maps server field feedback', async () => {
  vi.mocked(savePayrollSettings).mockRejectedValueOnce(rejected({ 'body.reason': 'Use an approved source reference.' }))
  render(<PayrollCalendar onChange={vi.fn()} />)
  await openReminders()
  await userEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
  const reason = screen.getByLabelText('Configuration change reason', { selector: 'textarea' })
  await screen.findByText('Use an approved source reference.')
  expect(reason.getAttribute('aria-invalid')).toBe('true')
  expect(document.getElementById(reason.getAttribute('aria-describedby')!)?.textContent).toBe('Use an approved source reference.')
  expect(reason).toHaveProperty('value', 'Agreed reminder')
  expect((screen.getByRole('group', { name: 'Reminder settings' }) as HTMLFieldSetElement).disabled).toBe(false)
  expect(screen.queryByRole('button', { name: 'Reload configuration for review' })).toBeNull()
  await fillNote('Configuration change reason', 'Approved source A')
  await userEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
  await waitFor(() => expect(savePayrollSettings).toHaveBeenCalledTimes(2))
  expect(savePayrollSettings).toHaveBeenLastCalledWith(expect.objectContaining({ expected_version: 0, reason: 'Approved source A', warning_days: 3 }))
})

test('payroll lost acknowledgement reads persisted state, retains the draft and does not repeat a matching save', async () => {
  vi.mocked(savePayrollSettings).mockRejectedValue(new NetworkError())
  render(<PayrollCalendar onChange={vi.fn()} />)
  await openReminders()
  await userEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
  await screen.findByRole('button', { name: 'Reload configuration for review' })
  vi.mocked(getPayrollSettings).mockResolvedValue({ ...settings, version: 1, warning_days: 3 })
  await userEvent.click(screen.getByRole('button', { name: 'Reload configuration for review' }))
  await screen.findByRole('region', { name: 'Review saved state and draft' })
  expect(screen.getByLabelText('Configuration change reason', { selector: 'textarea' })).toHaveProperty('value', 'Agreed reminder')
  expect(screen.queryByRole('button', { name: 'Keep draft and continue editing' })).toBeNull()
  expect(savePayrollSettings).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Close reviewed change' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(savePayrollSettings).toHaveBeenCalledOnce()
})

test('a changed payroll configuration needs explicit reconciliation and then saves against the reviewed version', async () => {
  vi.mocked(savePayrollSettings).mockRejectedValueOnce(new ApiError(409, 'PAYROLL_VERSION_CONFLICT', 'Settings changed.', {}, undefined, {}))
  render(<PayrollCalendar onChange={vi.fn()} />)
  await openReminders()
  await userEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
  vi.mocked(getPayrollSettings).mockResolvedValue({ ...settings, version: 2, warning_days: 5 })
  await userEvent.click(await screen.findByRole('button', { name: 'Reload configuration for review' }))
  const review = await screen.findByRole('region', { name: 'Review saved state and draft' })
  expect(review.textContent).toContain('5')
  expect(screen.getByLabelText('Calendar days before cutoff')).toHaveProperty('value', '3')
  expect((screen.getByRole('group', { name: 'Reminder settings' }) as HTMLFieldSetElement).disabled).toBe(true)
  expect(savePayrollSettings).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Keep draft and continue editing' }))
  expect(savePayrollSettings).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Save reminders' }))
  await waitFor(() => expect(savePayrollSettings).toHaveBeenCalledTimes(2))
  expect(savePayrollSettings).toHaveBeenLastCalledWith(expect.objectContaining({ expected_version: 2, warning_days: 3 }))
})

test('cycle pay-date validation uses the Sydney cutoff date while the editor keeps its opening timezone', async () => {
  const zone = vi.spyOn(dateTime, 'viewerTimeZone').mockReturnValue('America/Los_Angeles')
  render(<PayrollCalendar onChange={vi.fn()} />)
  await userEvent.click(await screen.findByRole('button', { name: 'Add payroll cycle' }))
  zone.mockReturnValue('Australia/Sydney')
  fireEvent.change(screen.getByLabelText('Cycle label'), { target: { value: 'Local cutoff' } })
  for (const [label, value] of [['Period start', '2026-10-01'], ['Period end', '2026-10-14'], ['Payroll cutoff', '2026-10-22T18:00'], ['Pay date', '2026-10-22'], ['Calendar source', 'Approved calendar'], ['Configuration change reason', 'Confirmed date']]) fireEvent.change(screen.getByLabelText(label, { selector: 'input,textarea' }), { target: { value } })
  await userEvent.click(screen.getByRole('button', { name: 'Save cycle' }))
  expect(savePayrollCycle).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Pay date').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('Pay date must be on or after the cutoff’s Sydney calendar date.')).toBeTruthy()
  expect(screen.getByLabelText('Payroll cutoff').getAttribute('aria-describedby')).toContain('payroll-input-zone')
  expect(document.getElementById('payroll-input-zone')?.textContent).toContain('Los Angeles')
  fireEvent.change(screen.getByLabelText('Pay date'), { target: { value: '2026-10-23' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save cycle' }))
  await waitFor(() => expect(savePayrollCycle).toHaveBeenCalledOnce())
  expect(savePayrollCycle).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ cutoff: '2026-10-23T01:00:00.000Z', pay_date: '2026-10-23' }))
})

test('next-action validation rejection preserves editable text and field association', async () => {
  vi.mocked(recordCaseAction).mockRejectedValueOnce(rejected({ 'body.description': 'Describe an actionable task.' }))
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Draft')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await screen.findByText('Describe an actionable task.')
  expect(screen.getByLabelText('Action description', { selector: 'textarea' })).toHaveProperty('value', 'Draft')
  expect(screen.getByLabelText('Action description', { selector: 'textarea' }).getAttribute('aria-invalid')).toBe('true')
  expect(document.getElementById(screen.getByLabelText('Action description', { selector: 'textarea' }).getAttribute('aria-describedby')!)?.textContent).toBe('Describe an actionable task.')
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(false)
  expect(screen.queryByRole('button', { name: 'Review latest Case' })).toBeNull()
})

test('invalid local deadline is a field error and never reaches the action API', async () => {
  vi.spyOn(dateTime, 'viewerTimeZone').mockReturnValue('Australia/Sydney')
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Contact payroll')
  fireEvent.change(screen.getByLabelText('Action deadline'), { target: { value: '2026-10-04T02:30' } })
  await userEvent.type(screen.getByLabelText('Deadline source'), 'Agreed call')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  expect(recordCaseAction).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Action deadline').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByText('That local time does not exist because daylight saving starts. Choose another time.')).toBeTruthy()
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(false)
})

test('a lost next-action reply keeps the pending gate through cancel and closes only after matching saved history is read', async () => {
  vi.mocked(recordCaseAction).mockRejectedValueOnce(new NetworkError())
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Contact payroll')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await screen.findByRole('button', { name: 'Review latest Case' })
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  expect(screen.getByLabelText('Action description', { selector: 'textarea' })).toHaveProperty('value', 'Contact payroll')
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(true)
  vi.mocked(getCase).mockResolvedValue({ ...caseRecord(), version: 2, current_action: action() })
  vi.mocked(getCaseActions).mockResolvedValue([action()])
  await userEvent.click(screen.getByRole('button', { name: 'Review latest Case' }))
  await screen.findByRole('button', { name: 'Close reviewed change' })
  expect(screen.queryByRole('button', { name: 'Keep draft and continue editing' })).toBeNull()
  expect(recordCaseAction).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Close reviewed change' }))
  expect(screen.queryByRole('form', { name: 'Next action' })).toBeNull()
  expect(recordCaseAction).toHaveBeenCalledOnce()
})

test('a replacement current action is compared explicitly before the old draft can target it', async () => {
  const first = action({ id: 10, description: 'First action', case_version: 1 })
  const replacement = action({ id: 20, description: 'Replacement action' })
  vi.mocked(editCaseAction).mockRejectedValueOnce(new ApiError(409, 'CASE_VERSION_CONFLICT', 'Case changed.', {}, undefined, {}))
  render(<CoordinationHarness initial={{ ...caseRecord(), current_action: first }} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit next action' }))
  await fillNote('Action description', 'Retained draft')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  vi.mocked(getCase).mockResolvedValue({ ...caseRecord(), version: 2, current_action: replacement })
  vi.mocked(getCaseActions).mockResolvedValue([replacement])
  await userEvent.click(await screen.findByRole('button', { name: 'Review latest Case' }))
  const review = await screen.findByRole('region', { name: 'Review saved state and draft' })
  expect(review.textContent).toContain('Replacement action')
  expect(review.textContent).toContain('Retained draft')
  expect(editCaseAction).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Keep draft and continue editing' }))
  expect(editCaseAction).toHaveBeenCalledOnce()
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await waitFor(() => expect(editCaseAction).toHaveBeenCalledTimes(2))
  expect(editCaseAction).toHaveBeenLastCalledWith(12, 20, expect.objectContaining({ expected_version: 2, description: 'Retained draft' }))
})

test('an older identical completed action is not mistaken for the newly submitted action', async () => {
  vi.mocked(recordCaseAction).mockRejectedValueOnce(new NetworkError())
  vi.mocked(getCase).mockResolvedValue(caseRecord())
  vi.mocked(getCaseActions).mockResolvedValue([action({ id: 4, status: 'completed', case_version: 1 })])
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Contact payroll')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Review latest Case' }))
  await screen.findByRole('button', { name: 'Keep draft and continue editing' })
  expect(screen.queryByRole('button', { name: 'Close reviewed change' })).toBeNull()
  expect(recordCaseAction).toHaveBeenCalledOnce()
})

test('an acknowledged write followed by a rejected read remains uncertain rather than reopening the draft', async () => {
  vi.mocked(recordCaseAction).mockResolvedValue(action())
  vi.mocked(getCase).mockRejectedValueOnce(rejected())
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Contact payroll')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await screen.findByRole('button', { name: 'Review latest Case' })
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(true)
  expect(recordCaseAction).toHaveBeenCalledOnce()
})

test('authorization rejection remains locked after read-only recovery', async () => {
  vi.mocked(recordCaseAction).mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'Access changed.', {}, undefined, {}))
  render(<CoordinationHarness />)
  await userEvent.click(screen.getByRole('button', { name: 'Record next action' }))
  await fillNote('Action description', 'Keep this draft')
  await userEvent.click(screen.getByRole('button', { name: 'Save next action' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Review latest Case' }))
  await screen.findByRole('region', { name: 'Review saved state and draft' })
  expect(screen.queryByRole('button', { name: 'Keep draft and continue editing' })).toBeNull()
  expect(screen.getByLabelText('Action description', { selector: 'textarea' })).toHaveProperty('value', 'Keep this draft')
  expect((within(screen.getByRole('form', { name: 'Next action' })).getByRole('group') as HTMLFieldSetElement).disabled).toBe(true)
})

test('cycle assignment field rejection remains editable and a lost acknowledgement is read before any repeat', async () => {
  vi.mocked(selectPayrollCycle).mockRejectedValueOnce(rejected({ 'body.cycle_id': 'Choose a current active cycle.' })).mockRejectedValueOnce(new NetworkError())
  render(<SelectionHarness />)
  await userEvent.click(await screen.findByRole('button', { name: 'Select applicable payroll cycle' }))
  await userEvent.selectOptions(screen.getByLabelText('Payroll cycle'), 'cycle-1')
  await fillNote('Cycle selection reason', 'Confirmed synthetic period')
  await userEvent.click(screen.getByRole('button', { name: 'Save cycle selection' }))
  await screen.findByText('Choose a current active cycle.')
  expect(screen.getByLabelText('Payroll cycle').getAttribute('aria-invalid')).toBe('true')
  expect((screen.getByRole('group', { name: 'Applicable payroll cycle' }) as HTMLFieldSetElement).disabled).toBe(false)
  await userEvent.click(screen.getByRole('button', { name: 'Save cycle selection' }))
  await screen.findByRole('button', { name: 'Review latest payroll selection' })
  vi.mocked(getCasePayroll).mockResolvedValue({ ...risk, cycle, case_version: 2 })
  await userEvent.click(screen.getByRole('button', { name: 'Review latest payroll selection' }))
  await screen.findByRole('button', { name: 'Close reviewed change' })
  expect(screen.getByLabelText('Cycle selection reason', { selector: 'textarea' })).toHaveProperty('value', 'Confirmed synthetic period')
  expect(screen.queryByRole('button', { name: 'Keep draft and continue editing' })).toBeNull()
  expect(selectPayrollCycle).toHaveBeenCalledTimes(2)
})
