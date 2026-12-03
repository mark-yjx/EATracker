import { afterEach, expect, test, vi } from 'vitest'
import { createPhase2Services } from './services.ts'
import { caseRecord } from '../test/fixtures.ts'
import type { Identity } from '../api/auth.ts'

const identity = (capabilities: string[]): Identity => ({ user: { id: 'supervisor', username: 'synthetic', display_name: 'Supervisor', active: true }, operations_team_id: 'team', capabilities })
afterEach(() => vi.unstubAllGlobals())

test('live deprecation sends the confirmed contract and accepts a receipt without a privileged follow-up read', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 12, deprecated: true }))
  vi.stubGlobal('fetch', fetch)
  const services = createPhase2Services(identity(['operations', 'case_supervisor']))
  expect(services.availabilityFromRecord!(caseRecord()).permissions.canDeprecate).toBe(true)
  expect(createPhase2Services(identity(['operations'])).availabilityFromRecord!({ ...caseRecord(), archived: false }).permissions.canDeprecate).toBe(true)
  expect(createPhase2Services(identity(['account_admin'])).availabilityFromRecord!(caseRecord()).permissions.canDeprecate).toBe(false)
  const saved = await services.deprecate(12, { expectedVersion: 4, submissionId: 'ui-only', reason: 'Duplicate' })
  expect(saved).toEqual({ id: 12, deprecated: true })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe('/api/cases/12/deprecate')
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ expected_version: 4, reason: 'Duplicate' })
})

test('legacy Case responses do not advertise unsupported Operations Archive or Restore', () => {
  const operations = createPhase2Services(identity(['operations']))
  const supervisor = createPhase2Services(identity(['operations', 'case_supervisor']))
  expect(operations.availabilityFromRecord!(caseRecord()).permissions.canDeprecate).toBe(false)
  expect(supervisor.availabilityFromRecord!(caseRecord()).permissions.canDeprecate).toBe(true)
  expect(supervisor.availabilityFromRecord!({ ...caseRecord(), deprecated: true }).permissions.canRestore).toBe(false)
})

test('live policy adapter preserves decimal strings, versions and server permissions', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ version: 3, confirmed: true, amount_basis: 'actual_payment_amount', currency: 'AUD', threshold: '999999999999.99', boundary: 'greater_than_or_equal', permissions: { can_edit: false }, updated_at: null, updated_by: 'Administrator', audit_reference: 'audit-3' })))
  const value = await createPhase2Services(identity(['operations'])).getReviewConfiguration(new AbortController().signal)
  expect(value).toMatchObject({ version: 3, threshold: '999999999999.99', amountBasis: 'actual_payment_amount', auditReference: 'audit-3', permissions: { canEdit: false, canConfirm: false } })
})
