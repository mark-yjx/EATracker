// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CaseAvailabilityPanel from './CaseAvailabilityPanel.tsx'
import DelayDetailsPanel from './DelayDetailsPanel.tsx'
import LatePaymentSettings from './LatePaymentSettings.tsx'
import ReviewSettingsPanel from './ReviewSettingsPanel.tsx'
import { createPhase2Services } from './services.ts'
import type { CaseAvailability, Phase2Services, ReviewConfiguration } from './contracts.ts'
import { caseRecord } from '../test/fixtures.ts'
import type { Identity } from '../api/auth.ts'
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const identity = (capabilities: string[]): Identity => ({ user: { id: 'operator', username: 'synthetic', display_name: 'Synthetic', active: true }, operations_team_id: 'team', capabilities })

test('all Operations can archive while Restore stays a scoped Supervisor capability', () => {
  const archived = { ...caseRecord(), archived: true, archive_reason: 'Duplicate' }
  expect(createPhase2Services(identity(['operations'])).availabilityFromRecord!({ ...caseRecord(), archived: false }).permissions.canDeprecate).toBe(true)
  expect(createPhase2Services(identity(['operations'])).availabilityFromRecord!(archived).permissions.canRestore).toBe(false)
  expect(createPhase2Services(identity(['operations', 'case_supervisor'])).availabilityFromRecord!(archived).permissions.canRestore).toBe(true)
  expect(createPhase2Services(identity(['account_admin'])).availabilityFromRecord!(caseRecord()).permissions.canDeprecate).toBe(false)
})

test('Restore uses the current version and explicit reason without rewriting stage or owner', async () => {
  const response = { ...caseRecord(), version: 5, archived: false, deprecated: false }
  const fetch = vi.fn().mockResolvedValue(Response.json(response)); vi.stubGlobal('fetch', fetch)
  const api = createPhase2Services(identity(['operations', 'case_supervisor']))
  const value: CaseAvailability = { caseId: 12, version: 4, state: 'deprecated', originalStage: 'Paid', deprecatedAt: '2026-10-30T00:00:00Z', deprecatedBy: 'Operator', reason: 'Retained', permissions: { canDeprecate: false, canRestore: true } }
  const changed = vi.fn(); render(<CaseAvailabilityPanel value={value} services={api} onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'Restore Case' }))
  fireEvent.change(screen.getByLabelText('Reason for Restore', { selector: 'textarea' }), { target: { value: 'Resume retained work' } })
  await userEvent.click(screen.getByRole('button', { name: 'Confirm Restore' }))
  await waitFor(() => expect(changed).toHaveBeenCalled())
  expect(fetch.mock.calls[0][0]).toBe('/api/cases/12/restore')
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ expected_version: 4, reason: 'Resume retained work' })
})

test('delayed payment remains separate from payroll cutoff risk and keeps paid-late history', () => {
  render(<DelayDetailsPanel record={{ ...caseRecord(), late_payment: { state: 'paid_late', expected_payment_date: '2026-10-30', expected_payment_date_source: 'HR confirmation', elapsed_days: 4, follow_up_after_days: 3, day_basis: 'sydney_calendar_days', policy_version: 1 } }} locked onRecord={vi.fn()} />)
  expect(screen.getByText('Paid late — historical lateness retained')).toBeTruthy()
  expect(screen.getByText('30 Oct 2026')).toBeTruthy()
  expect(screen.getByText('HR confirmation')).toBeTruthy()
  expect(screen.getByText('4 Sydney calendar days')).toBeTruthy()
})

test('late policy rejects out-of-range days before a write and accepts zero only as an explicit decision', async () => {
  const policy = { version: 0, configured: false, follow_up_after_days: null, day_basis: 'sydney_calendar_days', decision_reference: null, reason: null, updated_at: null, updated_by: null }
  const api = { canEdit: true, read: vi.fn().mockResolvedValue(policy), save: vi.fn().mockResolvedValue({ ...policy, version: 1, configured: true, follow_up_after_days: 0 }) }
  render(<LatePaymentSettings services={api} />)
  const days = await screen.findByLabelText('Follow-up after days')
  expect((days as HTMLInputElement).value).toBe('')
  fireEvent.change(days, { target: { value: '366' } })
  fireEvent.change(screen.getByLabelText('Delay policy reason', { selector: 'textarea' }), { target: { value: 'Approved rule' } })
  fireEvent.change(screen.getByLabelText('Delay policy decision reference'), { target: { value: 'Authorised decision 42' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save delayed-payment policy' }))
  expect(api.save).not.toHaveBeenCalled()
  fireEvent.change(days, { target: { value: '0' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save delayed-payment policy' }))
  expect(api.save).toHaveBeenCalledWith({ expected_version: 0, follow_up_after_days: 0, reason: 'Approved rule', decision_reference: 'Authorised decision 42' })
})

test('pending review-policy setup has no invented amount, currency or comparator default', async () => {
  const policy: ReviewConfiguration = { version: 0, confirmed: false, amountBasis: null, currency: null, threshold: null, boundary: null, permissions: { canEdit: true, canConfirm: true }, updatedAt: null, updatedBy: null, auditReference: null }
  const api = { getReviewConfiguration: vi.fn().mockResolvedValue(policy), confirmReviewConfiguration: vi.fn() } as unknown as Phase2Services
  render(<ReviewSettingsPanel services={api} />)
  await screen.findByRole('form', { name: 'Confirm review policy' })
  expect((screen.getByLabelText('Currency') as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('Amount basis') as HTMLSelectElement).value).toBe('')
  expect((screen.getByLabelText('Threshold boundary') as HTMLSelectElement).value).toBe('')
  expect(screen.queryByText(/Suggested trial value/)).toBeNull()
})
