import { expect, test, vi } from 'vitest'
import { getReconciliation, recordInvestigation } from './reconciliation.ts'
import { reconciliation } from '../test/fixtures.ts'

test('read rejects a response belonging to a different Case', async () => {
  vi.stubGlobal('fetch', async () => Response.json(reconciliation(13)))
  await expect(getReconciliation(12)).rejects.toThrow('did not belong to this Case')
})

test('the read adapter performs GET only and investigation sends run, version and submission identity', async () => {
  const fetch = vi.fn(async () => Response.json(reconciliation()))
  vi.stubGlobal('fetch', fetch)
  const signal = new AbortController().signal
  await getReconciliation(12, signal)
  expect(fetch).toHaveBeenLastCalledWith('/api/cases/12/reconciliation', expect.objectContaining({ method: 'GET', signal }))
  const input = { submission_id: 'submission', expected_version: 0, run_id: 'run', run_version: 2, status: 'investigating' as const, note: 'Checking evidence', finance_contact: '', evidence_reference: 'Row 1' }
  await recordInvestigation(12, input)
  expect(fetch).toHaveBeenLastCalledWith('/api/cases/12/reconciliation/investigations', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ...input, finance_contact: null }) }))
})
