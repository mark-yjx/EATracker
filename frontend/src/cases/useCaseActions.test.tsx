// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { calculateCase, listCalculations, listRules, type Calculation } from '../api/calculations.ts'
import { getCase, getCaseHistory, patchCase, updateBlocker, reviewBlocker } from '../api/caseDetails.ts'
import { NetworkError, ApiError } from '../api/http.ts'
import { caseRecord } from '../test/fixtures.ts'
import { useCalculations, useWorkflow } from './useCaseActions.ts'
import { blankWorkflow, loadWorkflowDraft, saveWorkflowDraft } from './workflowDrafts.ts'
vi.mock('../api/calculations.ts', () => ({ calculateCase: vi.fn(), listCalculations: vi.fn(), listRules: vi.fn() }))
vi.mock('../api/caseDetails.ts', () => ({ getCase: vi.fn(), getCaseHistory: vi.fn(), patchCase: vi.fn(), addBlocker: vi.fn(), updateBlocker: vi.fn(), reviewBlocker: vi.fn() }))
afterEach(cleanup)
beforeEach(() => {
  sessionStorage.clear()
  vi.mocked(listCalculations).mockResolvedValue([])
  vi.mocked(listRules).mockResolvedValue([])
  vi.mocked(getCase).mockResolvedValue(caseRecord())
  vi.mocked(getCaseHistory).mockResolvedValue([])
})
const options = () => ({ locked: false, onRecord: vi.fn(), notify: vi.fn() })

test.each(['Paid', 'Reconciled'])('ordinary workflow cannot bypass evidence to set %s', async stage => {
  const hook = renderHook(() => useWorkflow({ ...caseRecord(), allowed_next_stages: [stage] }, { ...options(), userId: 'owner' }))
  await act(() => hook.result.current.perform({ ...blankWorkflow(1), action: 'stage', stage, source: 'An ordinary note' }))
  expect(patchCase).not.toHaveBeenCalled()
  expect(hook.result.current.errors.stage).toContain('evidenced')
})

test('resolution drafts recover attached evidence and reviewer decisions after reload', () => {
  const draft = { ...blankWorkflow(3), action: 'review-blocker' as const, blockerId: '2',
    note: 'Check the source date', evidence: 'Email 42', evidenceIds: ['document-1'],
    decision: 'request_changes' as const, submissionId: 'original-submission' }
  saveWorkflowDraft('reviewer', 12, draft)
  expect(loadWorkflowDraft('reviewer', 12)).toEqual(draft)
  expect(loadWorkflowDraft('other-user', 12)).toBeNull()
})

test('a calculation uses the latest saved version and remains paused after an uncertain reply', async () => {
  const opts = options()
  vi.mocked(calculateCase).mockRejectedValue(new NetworkError())
  const hook = renderHook(({ record }) => useCalculations(record, opts), { initialProps: { record: caseRecord() } })
  await waitFor(() => expect(hook.result.current.results).toEqual([]))
  hook.rerender({ record: { ...caseRecord(), version: 2 } })
  await act(() => hook.result.current.calculate())
  expect(calculateCase).toHaveBeenCalledWith(12, 2)
  expect(hook.result.current.uncertain).toBe(true)
  await act(() => hook.result.current.calculate())
  expect(calculateCase).toHaveBeenCalledTimes(1)
  await act(() => hook.result.current.readLatest())
  expect(opts.onRecord).toHaveBeenCalledWith(caseRecord())
  expect(hook.result.current.review).toBe(true)
  expect(hook.result.current.blocked).toBe(true)
})

test('editing locks formal calculation and a successful save retains its result', async () => {
  const opts = options()
  const calculated = { id: 8, inputs: caseRecord() } as unknown as Calculation
  vi.mocked(calculateCase).mockResolvedValue(calculated)
  const hook = renderHook(({ locked }) => useCalculations(caseRecord(), { ...opts, locked }), { initialProps: { locked: true } })
  await waitFor(() => expect(hook.result.current.results).toEqual([]))
  await act(() => hook.result.current.calculate())
  expect(calculateCase).not.toHaveBeenCalled()
  hook.rerender({ locked: false })
  await act(() => hook.result.current.calculate())
  expect(hook.result.current.current).toEqual(calculated)
  expect(opts.notify).toHaveBeenCalledWith({ message: 'Calculation saved.' })
})

test('workflow rejects unsupported stage changes and preserves a draft on conflict', async () => {
  const opts = options()
  const hook = renderHook(() => useWorkflow(caseRecord(), { ...opts, userId: 'owner' }))
  await act(() => hook.result.current.moveTo('Reconciled'))
  expect(patchCase).not.toHaveBeenCalled()
  expect(hook.result.current.error).toContain('not available')
  vi.mocked(patchCase).mockRejectedValue(new ApiError(409, 'CASE_VERSION_CONFLICT', 'Changed', {}, undefined, { current: { ...caseRecord(), version: 2 } }))
  await act(() => hook.result.current.perform({ ...blankWorkflow(1), action: 'outcome', source: 'HR email', note: 'Submitted' }))
  expect(hook.result.current.draft.source).toBe('HR email')
  expect(hook.result.current.review).toBe(true)
  expect(opts.onRecord).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }))
})

test('uncertain workflow writes require both current Case and history before retry', async () => {
  vi.mocked(patchCase).mockRejectedValue(new NetworkError())
  const hook = renderHook(() => useWorkflow(caseRecord(), { ...options(), userId: 'owner' }))
  await act(() => hook.result.current.perform({ ...blankWorkflow(1), action: 'outcome', source: 'HR email' }))
  expect(hook.result.current.uncertain).toBe(true)
  await act(() => hook.result.current.readLatest())
  expect(getCaseHistory).toHaveBeenCalledWith(12)
  expect(hook.result.current.uncertain).toBe(false)
  expect(hook.result.current.review).toBe(true)
})

const blockedCase = () => ({ ...caseRecord(), is_blocked: true, open_blockers: [{ id: 2, case_id: 12, description: 'Missing source', created_by_user_id: 'owner', created_at: '2026-10-22T00:00:00Z', updated_at: '2026-10-22T00:00:00Z', resolved_at: null, resolved_by_user_id: null, resolution_note: null, is_resolved: false, case_version: 1, kind: 'ordinary' as const }] })

test('resolving a blocker requires explanation and evidence before any write', async () => {
  const hook = renderHook(() => useWorkflow(blockedCase(), { ...options(), userId: 'owner' }))
  const draft = { ...blankWorkflow(1), action: 'resolve-blocker' as const, blockerId: '2' }
  await act(() => hook.result.current.perform(draft))
  expect(updateBlocker).not.toHaveBeenCalled()
  expect(hook.result.current.errors).toMatchObject({ note: expect.any(String), evidence: expect.any(String) })
  await act(() => hook.result.current.perform({ ...draft, note: '**Source checked**', evidence: 'Synthetic correspondence 42' }))
  expect(updateBlocker).toHaveBeenCalledWith(12, 2, expect.objectContaining({ resolved: true, resolution_note: '**Source checked**', note_format: 'markdown', evidence_reference: 'Synthetic correspondence 42', submission_id: expect.any(String) }))
})

test('review conflict keeps the reviewer note and original version until latest history is checked', async () => {
  vi.mocked(reviewBlocker).mockRejectedValue(new ApiError(409, 'CASE_VERSION_CONFLICT', 'Changed', {}, undefined, { current: { ...blockedCase(), version: 2 } }))
  const hook = renderHook(() => useWorkflow(blockedCase(), { ...options(), userId: 'reviewer' }))
  await act(() => hook.result.current.perform({ ...blankWorkflow(1), action: 'review-blocker', blockerId: '2', decision: 'request_changes', note: 'Please clarify the source date.' }))
  expect(hook.result.current.review).toBe(true)
  expect(hook.result.current.draft.note).toBe('Please clarify the source date.')
  expect(hook.result.current.draft.version).toBe(1)
})
