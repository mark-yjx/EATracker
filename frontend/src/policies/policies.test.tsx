// @vitest-environment jsdom
import { fillNote } from '../test/noteField.ts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError, NetworkError } from '../api/http.ts'
import { useLayoutEffect } from 'react'
import PolicyDashboard from './PolicyDashboard.tsx'
import PolicyEditor from './PolicyEditor.tsx'
import type { Catalog, PolicyServices, Preview, Revision } from './api.ts'
import ReviewSettingsPanel from '../phase2/ReviewSettingsPanel.tsx'
import LatePaymentSettings from '../phase2/LatePaymentSettings.tsx'
import type { Phase2Services } from '../phase2/contracts.ts'
import { deferred } from '../test/fixtures.ts'

const current = (): Revision => ({ kind: 'review', version: 3, values: { kind: 'review', amount_basis: 'absolute_variance', currency: 'AUD', threshold: '123.45', boundary: 'greater_than', confirmation_reference: 'Synthetic authorised decision' }, reason: 'Original decision', created_at: '2026-11-01T00:00:00Z', effective_at: '2026-11-01T00:00:00Z', changed_by_user_id: 'admin', status: 'effective' })
const preview = (): Preview => ({ id: 'preview', draft_id: 'draft', draft_version: 1, policy_kind: 'review', expected_version: 3, before_values: current().values, proposed_values: { ...current().values, threshold: '125.01' }, impact: { affected_count: 2, affected_open_cases: [{ case_id: 4, case_version: 3, stage: 'Approved' }], basis: 'potential_reassessment', evaluated_at: '2026-11-09T00:00:00Z', completed_cases_changed: false }, preview_sha256: 'a'.repeat(64), reason: 'Synthetic new decision', created_at: '2026-11-09T00:00:00Z', expires_at: '2099-11-09T00:00:00Z', effective_at: null })
const catalog = (): Catalog => ({ policies: [current(), { ...current(), kind: 'late_payment', values: { kind: 'late_payment', follow_up_after_days: 0 } }, { ...current(), kind: 'ps_code', values: { kind: 'ps_code', required_from_stage: null, decision_reference: null }, version: 0, status: 'unconfigured' }], latest_versions: { review: 3, late_payment: 3, ps_code: 0 }, effective_versions: { review: 3, late_payment: 3, ps_code: 0 }, scheduled: [], permissions: { can_edit: true } })
const services = (): PolicyServices => ({ catalog: vi.fn().mockResolvedValue(catalog()), history: vi.fn().mockResolvedValue([current()]), preview: vi.fn().mockImplementation(async (id, input) => ({ ...preview(), draft_id: id, draft_version: input.expected_draft_version + 1, proposed_values: input.values, reason: input.reason })), readPreview: vi.fn().mockResolvedValue(preview()), publish: vi.fn().mockImplementation(async (id, input) => ({ submission_id: input.submission_id, preview_id: id, policy_kind: 'review', version: 4, effective_at: '2026-11-09T00:00:00Z', created_at: '2026-11-09T00:00:00Z' })) })
beforeEach(() => localStorage.clear())
afterEach(() => { cleanup(); vi.restoreAllMocks() })
async function inspect(api: PolicyServices) {
  const user = userEvent.setup()
  render(<PolicyEditor current={current()} latestVersion={3} services={api} scope="admin" onPublished={() => {}} onReload={async () => {}} />)
  await user.clear(screen.getByLabelText('Threshold amount'))
  await user.type(screen.getByLabelText('Threshold amount'), '125.01')
  await fillNote('Reason for change', 'Synthetic new decision')
  await user.click(screen.getByRole('button', { name: 'Check change' }))
  await screen.findByRole('region', { name: 'Exact policy change' })
  return user
}

test.each([false, true])('Operations remains read-only even if catalog edit permission is %s', async permission => {
  const api = services(); vi.mocked(api.catalog).mockResolvedValue({ ...catalog(), permissions: { can_edit: permission } })
  render(<PolicyDashboard services={api} admin={false} scope="ops" />)
  await screen.findByText('AUD 123.45')
  expect(screen.queryByRole('button', { name: /^Change (Difference|Delayed|PS)/ })).toBeNull()
  await userEvent.click(screen.getByRole('tab', { name: 'Change history' }))
  await userEvent.click(await screen.findByRole('button', { name: 'View policy version 3' }))
  expect(await screen.findByText(/Original decision/)).toBeTruthy()
  expect(api.publish).not.toHaveBeenCalled()
})

test('current rule semantics include strict currency/basis, zero days and optional PS code without invented defaults', async () => {
  render(<PolicyDashboard services={services()} admin={false} />)
  await screen.findByText('AUD 123.45')
  for (const [name, value] of [['Difference review', 'Strictly above threshold (>)'], ['Delayed-payment follow-up', '0 Sydney calendar days'], ['PS code', 'Optional — no mandatory stage']]) {
    await userEvent.click(screen.getByRole('button', { name: `View ${name}` }))
    expect(within(screen.getByRole('dialog', { name })).getByText(value)).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
  }
  await userEvent.click(screen.getByRole('tab', { name: 'Verification' }))
  expect(screen.getByText('No verified retention source is available.')).toBeTruthy()
  expect(screen.getByText('No verified bulletin publication source is available.')).toBeTruthy()
})

test('preview shows exact old/new amounts and editing cancels confirmation without publishing', async () => {
  const api = services(); const user = await inspect(api)
  const region = screen.getByRole('region', { name: 'Exact policy change' })
  expect(within(region).getByText('AUD 123.45')).toBeTruthy()
  expect(within(region).getByText('AUD 125.01')).toBeTruthy()
  await user.click(within(region).getByRole('button', { name: 'About this impact' }))
  expect(screen.getByRole('dialog', { name: 'About this impact' }).textContent).toContain('Potential reassessment')
  await user.keyboard('{Escape}')
  await user.click(screen.getByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  await user.click(screen.getByRole('button', { name: 'Back to draft' }))
  fireEvent.change(screen.getByLabelText('Threshold amount'), { target: { value: '125.02' } })
  expect(screen.queryByRole('button', { name: 'Confirm change' })).toBeNull()
  expect(api.publish).not.toHaveBeenCalled()
})

test('confirm sends only the frozen hash and explicit confirmation, not editable policy values', async () => {
  const api = services(); const user = await inspect(api)
  expect(screen.getByRole('button', { name: 'Confirm change' }).matches(':disabled')).toBe(true)
  await user.click(screen.getByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  await user.click(screen.getByRole('button', { name: 'Confirm change' }))
  await screen.findByRole('heading', { name: 'Policy change recorded' })
  expect(screen.getByRole('status').textContent).toContain('Version 4')
  expect(api.publish).toHaveBeenCalledWith('preview', { submission_id: expect.any(String), preview_sha256: 'a'.repeat(64), confirmed: true })
})

test('a stale publication preserves input and requires reload and new preview', async () => {
  const api = services(); vi.mocked(api.publish).mockRejectedValue(new ApiError(409, 'POLICY_PREVIEW_STALE', 'Evidence changed', {}, undefined, {}))
  const user = await inspect(api)
  await user.click(screen.getByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  await user.click(screen.getByRole('button', { name: 'Confirm change' }))
  await screen.findByText(/Evidence changed/)
  expect((screen.getByLabelText('Threshold amount') as HTMLInputElement).value).toBe('125.01')
  expect(screen.getByRole('button', { name: 'Check change' }).matches(':disabled')).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Reload current rules' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check change' }).matches(':disabled')).toBe(false))
  expect(api.publish).toHaveBeenCalledTimes(1)
})

test('lost publication response survives remount and replays the same operation despite a scheduled-rule lock', async () => {
  const api = services(); vi.mocked(api.publish).mockRejectedValueOnce(new NetworkError())
  const user = await inspect(api)
  await user.click(screen.getByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  await user.click(screen.getByRole('button', { name: 'Confirm change' }))
  await screen.findByText(/publication outcome is unknown/)
  const original = vi.mocked(api.publish).mock.calls[0]
  cleanup()
  render(<PolicyEditor current={current()} latestVersion={4} locked services={api} scope="admin" onPublished={() => {}} onReload={async () => {}} />)
  vi.mocked(api.readPreview).mockRejectedValueOnce(new ApiError(403, 'FORBIDDEN', 'Access temporarily changed', {}, undefined, {}))
  await user.click(screen.getByRole('button', { name: 'Recover original confirmation' }))
  await screen.findByText(/publication outcome is unknown/)
  expect(api.publish).toHaveBeenCalledTimes(1)
  expect(localStorage.getItem('donut.policy-publication.v1:admin:review')).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Recover original confirmation' }))
  await screen.findByRole('heading', { name: 'Policy change recorded' })
  expect(screen.getByRole('status').textContent).toContain('Version 4')
  expect(api.readPreview).toHaveBeenCalledWith('preview')
  expect(vi.mocked(api.publish).mock.calls[1]).toEqual(original)
})

test('expired preview cannot be confirmed and scheduling requires a future date in the displayed timezone', async () => {
  const api = services(); vi.mocked(api.preview).mockImplementation(async id => ({ ...preview(), draft_id: id, expires_at: '2000-01-01T00:00:00Z' }))
  const user = await inspect(api)
  expect(screen.getByRole('button', { name: 'Confirm change' }).matches(':disabled')).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Back to draft' }))
  await user.click(screen.getByRole('button', { name: /Schedule for later/ }))
  fireEvent.change(screen.getByLabelText('Effective date and time'), { target: { value: '2000-01-01T09:00' } })
  await user.click(screen.getByRole('button', { name: 'Check change' }))
  await screen.findByText('Choose a future effective date and time.')
  expect(api.preview).toHaveBeenCalledTimes(1)
})

test('an Admin cannot edit when the current catalog denies editing', async () => {
  const api = services(); vi.mocked(api.catalog).mockResolvedValue({ ...catalog(), permissions: { can_edit: false } })
  render(<PolicyDashboard services={api} admin scope="admin" />)
  await screen.findByText('AUD 123.45')
  expect(screen.queryByRole('button', { name: 'Change Difference review' })).toBeNull()
  expect(api.preview).not.toHaveBeenCalled()
})

test('unavailable recovery storage prevents the publication from being sent', async () => {
  const api = services(); const user = await inspect(api)
  await user.click(screen.getByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Blocked') })
  await user.click(screen.getByRole('button', { name: 'Confirm change' }))
  await screen.findByText('Recovery storage is unavailable. No publication was sent.')
  expect(api.publish).not.toHaveBeenCalled()
})

test('server scheduled versions are distinct from current rules and do not enable another draft', async () => {
  const api = services(); vi.mocked(api.catalog).mockResolvedValue({ ...catalog(), latest_versions: { ...catalog().latest_versions, review: 4 }, scheduled: [{ ...current(), version: 4, status: 'scheduled', values: { ...current().values, threshold: '150.00' }, effective_at: '2099-01-01T00:00:00Z' }] })
  render(<PolicyDashboard services={api} admin scope="admin" />)
  await screen.findByText('AUD 123.45')
  expect(screen.getByRole('button', { name: 'Change Difference review' }).matches(':disabled')).toBe(true)
  await userEvent.click(screen.getByRole('button', { name: /Scheduled · v4/ }))
  const scheduled = screen.getByRole('dialog', { name: 'Difference review' })
  expect(within(scheduled).getByText('AUD 150.00')).toBeTruthy()
  expect(within(scheduled).getByText('Version 4')).toBeTruthy()
})

test('old live settings components delegate to the shared policy catalog instead of immediate writes', async () => {
  const api = services()
  const legacy: Phase2Services = { policySettings: api, getAvailability: vi.fn(), deprecate: vi.fn(), getReviewConfiguration: vi.fn(), saveReviewConfiguration: vi.fn(), getReviewEvaluation: vi.fn() }
  render(<ReviewSettingsPanel services={legacy} />)
  await screen.findByText('AUD 123.45')
  expect(legacy.getReviewConfiguration).not.toHaveBeenCalled()
  expect(legacy.saveReviewConfiguration).not.toHaveBeenCalled()
  cleanup()
  const oldDelay = { policySettings: api, canEdit: true, read: vi.fn(), save: vi.fn() }
  render(<LatePaymentSettings services={oldDelay} />)
  await screen.findByText('AUD 123.45')
  expect(oldDelay.read).not.toHaveBeenCalled()
  expect(oldDelay.save).not.toHaveBeenCalled()
})

test.each(['policy version', 'catalog read'])('a changed %s locks the previous confirmation in the first committed frame', async change => {
  const api = services(); const locks: boolean[] = []
  function Probe({ version, readRevision }: { version: number; readRevision: number }) {
    useLayoutEffect(() => { const button = screen.queryByRole('button', { name: 'Confirm change' }); if (button) locks.push(button.matches(':disabled')) }, [version, readRevision])
    return <PolicyEditor current={current()} latestVersion={version} catalogRevision={readRevision} services={api} scope="admin" onPublished={() => {}} onReload={async () => {}} />
  }
  const view = render(<Probe version={3} readRevision={1} />)
  fireEvent.change(screen.getByLabelText('Threshold amount'), { target: { value: '125.01' } })
  fireEvent.change(screen.getByLabelText('Reason for change', { selector: 'textarea' }), { target: { value: 'Synthetic new decision' } })
  await userEvent.click(screen.getByRole('button', { name: 'Check change' }))
  await userEvent.click(await screen.findByLabelText('I reviewed these exact values, effective time and affected open Cases.'))
  expect(screen.getByRole('button', { name: 'Confirm change' }).matches(':disabled')).toBe(false)
  view.rerender(<Probe version={change === 'policy version' ? 4 : 3} readRevision={2} />)
  expect(locks.at(-1)).toBe(true)
  expect(api.publish).not.toHaveBeenCalled()
})

test('returning to a paginated history replaces its page instead of duplicating revisions', async () => {
  const api = services()
  vi.mocked(api.history).mockImplementation(async (_kind, offset) => offset === 0 ? Array.from({ length: 100 }, (_, index) => ({ ...current(), version: index + 1 })) : [{ ...current(), version: 101 }])
  render(<PolicyDashboard services={api} admin={false} scope="ops" />)
  await screen.findByText('AUD 123.45')
  await userEvent.click(screen.getByRole('tab', { name: 'Change history' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Load older history' }))
  const history = screen.getByRole('tabpanel', { name: 'Change history' })
  await within(history).findByRole('rowheader', { name: /Version 101/ })
  expect(within(history).getAllByRole('rowheader')).toHaveLength(101)
  await userEvent.click(screen.getByRole('tab', { name: 'Current rules' }))
  await userEvent.click(screen.getByRole('tab', { name: 'Change history' }))
  await waitFor(() => expect(api.history).toHaveBeenCalledTimes(3))
  await waitFor(() => expect(screen.queryByText('Loading history…')).toBeNull())
  expect(within(history).getAllByRole('rowheader')).toHaveLength(101)
}, 15_000)

test('failed catalog refresh preserves the entered draft but locks writes until a successful read', async () => {
  const api = services()
  vi.mocked(api.catalog).mockResolvedValueOnce(catalog()).mockRejectedValueOnce(new NetworkError('Synthetic catalog outage')).mockResolvedValue(catalog())
  render(<PolicyDashboard services={api} admin scope="admin" />)
  await userEvent.click(await screen.findByRole('button', { name: 'Change Difference review' }))
  fireEvent.change(screen.getByLabelText('Threshold amount'), { target: { value: '125.01' } })
  fireEvent.change(screen.getByLabelText('Reason for change', { selector: 'textarea' }), { target: { value: 'Retain this unsaved decision' } })
  await userEvent.click(screen.getByRole('button', { name: 'Refresh policies' }))
  await screen.findByText(/Synthetic catalog outage/)
  expect((screen.getByLabelText('Threshold amount') as HTMLInputElement).value).toBe('125.01')
  expect((screen.getByLabelText('Reason for change', { selector: 'textarea' }) as HTMLTextAreaElement).value).toBe('Retain this unsaved decision')
  expect(screen.getByRole('button', { name: 'Check change' }).matches(':disabled')).toBe(true)
  expect(api.preview).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Refresh policies' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check change' }).matches(':disabled')).toBe(false))
  expect((screen.getByLabelText('Threshold amount') as HTMLInputElement).value).toBe('125.01')
})

test('a late catalog response cannot replace a newer service read', async () => {
  const oldApi = services(), newApi = services(), oldRead = deferred<Catalog>()
  vi.mocked(oldApi.catalog).mockReturnValue(oldRead.promise)
  vi.mocked(newApi.catalog).mockResolvedValue({ ...catalog(), policies: [{ ...current(), version: 4, values: { ...current().values, threshold: '125.01' } }], latest_versions: { ...catalog().latest_versions, review: 4 }, effective_versions: { ...catalog().effective_versions, review: 4 } })
  const view = render(<PolicyDashboard services={oldApi} admin={false} scope="ops" />)
  view.rerender(<PolicyDashboard services={newApi} admin={false} scope="ops" />)
  await screen.findByText('AUD 125.01')
  await act(async () => oldRead.resolve(catalog()))
  expect(screen.getByText('AUD 125.01')).toBeTruthy()
  expect(screen.queryByText('AUD 123.45')).toBeNull()
})
