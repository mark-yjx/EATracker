// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CaseAvailability, Phase2Services, ReviewConfiguration } from './contracts.ts'
import CaseAvailabilityPanel from './CaseAvailabilityPanel.tsx'
import ReviewSettingsPanel from './ReviewSettingsPanel.tsx'
import ReviewDecisionPanel from './ReviewDecisionPanel.tsx'
import CasePhase2Boundary from './CasePhase2Boundary.tsx'
import { Phase2Provider } from './Phase2Provider.tsx'
import { caseRecord, deferred } from '../test/fixtures.ts'
import { mockNativeDialog } from '../test/dialogEnvironment.ts'

vi.mock('../reconciliation/LiveReconciliation.tsx', () => ({ default: ({ locked }: { locked: boolean }) => <p>{locked ? 'Read-only payment and evidence' : 'Editable payment'}</p> }))
vi.mock('../cases/CaseHistory.tsx', () => ({ default: () => <h2>Update history</h2> }))
afterEach(cleanup)
beforeEach(mockNativeDialog)
const availability = (overrides: Partial<CaseAvailability> = {}): CaseAvailability => ({ caseId: 12, version: 1, state: 'active', originalStage: 'Approved', deprecatedAt: null, deprecatedBy: null, reason: null, permissions: { canDeprecate: true }, ...overrides })
const config = (overrides: Partial<ReviewConfiguration> = {}): ReviewConfiguration => ({ version: 1, confirmed: true, amountBasis: 'Confirmed basis from backend', currency: 'AUD', threshold: '123.45', boundary: 'greater_than_or_equal', permissions: { canEdit: true }, updatedAt: null, updatedBy: null, auditReference: 'audit-1', ...overrides })
const services = (): Phase2Services => ({
  getAvailability: vi.fn().mockResolvedValue(availability()),
  deprecate: vi.fn().mockResolvedValue(availability({ state: 'deprecated', version: 2 })),
  getReviewConfiguration: vi.fn().mockResolvedValue(config()),
  saveReviewConfiguration: vi.fn().mockResolvedValue(config({ version: 2, threshold: '234.56', auditReference: 'audit-2' })),
  getReviewEvaluation: vi.fn().mockResolvedValue({ caseId: 12, caseVersion: 1, configurationVersion: 1, decision: 'required', explanation: 'Server requires independent review.', evaluatedAmount: '999999.99', currency: 'AUD', independentReviewer: true }),
})

test('archiving needs explicit permission and cannot be inferred from a role', () => {
  const api = services()
  render(<CaseAvailabilityPanel value={availability({ permissions: { canDeprecate: false } })} services={api} onChange={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'Mark as archived' })).toBeNull()
  expect(api.deprecate).not.toHaveBeenCalled()
})

test('archiving confirms the reason and sends version and idempotency token exactly once', async () => {
  const api = services(); const changed = vi.fn(); const reply = deferred<CaseAvailability>()
  vi.mocked(api.deprecate).mockReturnValue(reply.promise)
  render(<CaseAvailabilityPanel value={availability()} services={api} onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'Mark as archived' }))
  fireEvent.change(screen.getByLabelText('Reason for archiving', { selector: 'textarea' }), { target: { value: 'Duplicate source' } })
  fireEvent.submit(screen.getByRole('form', { name: 'Confirm Case archiving' }))
  fireEvent.submit(screen.getByRole('form', { name: 'Confirm Case archiving' }))
  expect(api.deprecate).toHaveBeenCalledTimes(1)
  expect(api.deprecate).toHaveBeenCalledWith(12, { expectedVersion: 1, submissionId: expect.any(String), reason: 'Duplicate source' })
  reply.resolve(availability({ state: 'deprecated', version: 2 }))
  await waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ state: 'deprecated', originalStage: 'Approved' })))
})

test('a lost response keeps the reason and requires an authoritative read before another write', async () => {
  const api = services(); const changed = vi.fn()
  vi.mocked(api.deprecate).mockRejectedValue(new Error('Response lost'))
  vi.mocked(api.getAvailability).mockResolvedValue(availability({ state: 'deprecated', version: 2 }))
  render(<CaseAvailabilityPanel value={availability()} services={api} onChange={changed} />)
  await userEvent.click(screen.getByRole('button', { name: 'Mark as archived' }))
  fireEvent.change(screen.getByLabelText('Reason for archiving', { selector: 'textarea' }), { target: { value: 'Duplicate' } })
  await userEvent.click(screen.getByRole('button', { name: 'Confirm Archived' }))
  expect((screen.getByLabelText('Reason for archiving', { selector: 'textarea' }) as HTMLTextAreaElement).value).toBe('Duplicate')
  expect((screen.getByRole('button', { name: 'Confirm Archived' }) as HTMLButtonElement).disabled).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: 'Check latest status' }))
  await waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({ state: 'deprecated' })))
  expect(api.deprecate).toHaveBeenCalledTimes(1)
})

test('Archived details retain the original stage and hide all editing actions', async () => {
  const api = services()
  vi.mocked(api.getAvailability).mockResolvedValue(availability({ state: 'deprecated', permissions: { canDeprecate: false } }))
  render(<Phase2Provider value={api}><CasePhase2Boundary record={caseRecord()}><button>Edit details</button></CasePhase2Boundary></Phase2Provider>)
  await screen.findByLabelText('Archived Case details')
  expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull()
  expect(screen.queryByRole('button', { name: /restore|delete/i })).toBeNull()
  expect(screen.getByText('Read-only payment and evidence')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Update history' })).toBeTruthy()
  expect(screen.getAllByText('Approved')).toHaveLength(2)
})

test('mismatched lifecycle version does not expose an editable Case', async () => {
  const api = services()
  vi.mocked(api.getAvailability).mockResolvedValue(availability({ version: 8 }))
  render(<Phase2Provider value={api}><CasePhase2Boundary record={caseRecord()}><button>Edit details</button></CasePhase2Boundary></Phase2Provider>)
  await screen.findByRole('heading', { name: 'Case status unavailable' })
  expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull()
})

test('without an adapter the existing Case flow remains available', () => {
  render(<CasePhase2Boundary record={caseRecord()}><button>Edit details</button></CasePhase2Boundary>)
  expect(screen.getByRole('button', { name: 'Edit details' })).toBeTruthy()
})

test('a refreshed live Case version preserves the operator evidence draft', async () => {
  const api = services()
  api.availabilityFromRecord = record => availability({ caseId: record.id, version: record.version, originalStage: record.stage })
  const child = <input aria-label="Unsaved evidence" defaultValue="" />
  const view = render(<Phase2Provider value={api}><CasePhase2Boundary record={caseRecord()}>{child}</CasePhase2Boundary></Phase2Provider>)
  await userEvent.type(screen.getByLabelText('Unsaved evidence'), 'Approval source kept after conflict')
  view.rerender(<Phase2Provider value={api}><CasePhase2Boundary record={{ ...caseRecord(), version: 2 }}>{child}</CasePhase2Boundary></Phase2Provider>)
  await waitFor(() => expect((screen.getByLabelText('Unsaved evidence') as HTMLInputElement).value).toBe('Approval source kept after conflict'))
})

test('opening review reads current payment and policy even when Case version is unchanged', async () => {
  const api = services()
  api.availabilityFromRecord = record => availability({ caseId: record.id, version: record.version, originalStage: record.stage })
  render(<Phase2Provider value={api}><CasePhase2Boundary record={caseRecord()}><p>Case work</p></CasePhase2Boundary></Phase2Provider>)
  await waitFor(() => expect(api.getReviewEvaluation).toHaveBeenCalledTimes(1))
  vi.mocked(api.getReviewEvaluation).mockResolvedValue({ caseId: 12, caseVersion: 1, configurationVersion: 2, decision: 'not_required', explanation: 'Current revised payment', evaluatedAmount: '900.00', currency: 'AUD', independentReviewer: false })
  await userEvent.click(screen.getByRole('button', { name: 'Review and retention' }))
  await screen.findByText('Current revised payment')
  expect(api.getReviewEvaluation).toHaveBeenCalledTimes(2)
})

test.each([config({ confirmed: false }), config({ permissions: { canEdit: false } }), config({ boundary: null }), config({ amountBasis: null })])('unconfirmed rules and denied permission never expose configuration writes', async value => {
  const api = services(); vi.mocked(api.getReviewConfiguration).mockResolvedValue(value)
  render(<ReviewSettingsPanel services={api} />)
  await screen.findByText(value.amountBasis ?? 'Not confirmed')
  expect(screen.queryByRole('form', { name: 'Edit review threshold' })).toBeNull()
  expect(api.saveReviewConfiguration).not.toHaveBeenCalled()
})

test.each(['-1', '1e3', '1,000', '0', '1.234', ' 12.34', '1000000000000'])('rejects unsupported threshold text %s without a request', async amount => {
  const api = services(); render(<ReviewSettingsPanel services={api} />)
  fireEvent.change(await screen.findByLabelText('Threshold amount (AUD)'), { target: { value: amount } })
  fireEvent.change(screen.getByLabelText('Reason for threshold change', { selector: 'textarea' }), { target: { value: 'Approved change' } })
  fireEvent.submit(screen.getByRole('form', { name: 'Edit review threshold' }))
  await screen.findByRole('alert')
  expect(api.saveReviewConfiguration).not.toHaveBeenCalled()
})

test('settings display persisted audited values, not optimistic draft values', async () => {
  const api = services(); render(<ReviewSettingsPanel services={api} />)
  fireEvent.change(await screen.findByLabelText('Threshold amount (AUD)'), { target: { value: '234.56' } })
  fireEvent.change(screen.getByLabelText('Reason for threshold change', { selector: 'textarea' }), { target: { value: 'Approved change' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save review settings' }))
  await screen.findByText('audit-2')
  expect(api.saveReviewConfiguration).toHaveBeenCalledWith({ expectedVersion: 1, submissionId: expect.any(String), threshold: '234.56', reason: 'Approved change' })
  expect(screen.getByText('AUD 234.56')).toBeTruthy()
})

test('configuration conflicts keep the reason and block resubmission until reload', async () => {
  const api = services(); vi.mocked(api.saveReviewConfiguration).mockRejectedValue(new Error('Version conflict'))
  render(<ReviewSettingsPanel services={api} />)
  fireEvent.change(await screen.findByLabelText('Threshold amount (AUD)'), { target: { value: '234.56' } })
  fireEvent.change(screen.getByLabelText('Reason for threshold change', { selector: 'textarea' }), { target: { value: 'Approved change' } })
  await userEvent.click(screen.getByRole('button', { name: 'Save review settings' }))
  await screen.findByText('Version conflict')
  expect((screen.getByLabelText('Reason for threshold change', { selector: 'textarea' }) as HTMLTextAreaElement).value).toBe('Approved change')
  expect(screen.getByRole('button', { name: 'Save review settings' }).matches(':disabled')).toBe(true)
})

test('late settings responses cannot replace a newer service scope', async () => {
  const old = services(); const latest = services(); const delayed = deferred<ReviewConfiguration>()
  vi.mocked(old.getReviewConfiguration).mockReturnValue(delayed.promise)
  vi.mocked(latest.getReviewConfiguration).mockResolvedValue(config({ threshold: '999.99' }))
  const view = render(<ReviewSettingsPanel services={old} />)
  view.rerender(<ReviewSettingsPanel services={latest} />)
  await screen.findByText('AUD 999.99')
  delayed.resolve(config({ threshold: '1.00' }))
  await waitFor(() => expect(screen.queryByText('AUD 1.00')).toBeNull())
})

test('review prompt follows the server decision and rejects stale Case versions', () => {
  const value = { caseId: 12, caseVersion: 1, configurationVersion: 3, decision: 'not_required' as const, explanation: 'Server decision', evaluatedAmount: '999999.99', currency: 'AUD', independentReviewer: false }
  const view = render(<ReviewDecisionPanel value={value} caseId={12} caseVersion={1} />)
  expect(screen.getByText('Below the review threshold — payment differences still need Supervisor review')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  view.rerender(<ReviewDecisionPanel value={value} caseId={12} caseVersion={2} />)
  expect(screen.getByRole('alert').textContent).toContain('out of date')
  expect(screen.queryByText('Below the review threshold — payment differences still need Supervisor review')).toBeNull()
})
