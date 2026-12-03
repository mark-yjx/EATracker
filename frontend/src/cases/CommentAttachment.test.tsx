// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import CommentAttachment from './CommentAttachment.tsx'
import { evidencePreview } from '../api/evidence.ts'
import { deferred } from '../test/fixtures.ts'
vi.mock('../api/evidence.ts', () => ({ evidencePreview: vi.fn() }))
const result = { blob: new Blob(['page'], { type: 'image/png' }), pages: 2 }
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(evidencePreview).mockResolvedValue(result)
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

test('a Case PDF opens only preview pages and releases page URLs on navigation and closure', async () => {
  render(<CommentAttachment caseId={12} evidenceId="receipt" name="proof.pdf" />)
  fireEvent.click(screen.getByRole('button', { name: 'Preview: proof.pdf' }))
  await screen.findByRole('img', { name: 'proof.pdf, page 1 of 2' })
  expect(evidencePreview).toHaveBeenLastCalledWith(12, 'receipt', 1, expect.any(AbortSignal))
  expect((screen.getByText('Previous page') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('Next page'))
  await screen.findByRole('img', { name: 'proof.pdf, page 2 of 2' })
  expect((screen.getByText('Next page') as HTMLButtonElement).disabled).toBe(true)
  expect(evidencePreview).toHaveBeenLastCalledWith(12, 'receipt', 2, expect.any(AbortSignal))
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview')
  fireEvent.click(screen.getByText('Previous page'))
  await screen.findByRole('img', { name: 'proof.pdf, page 1 of 2' })
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge proof.pdf' }))
  fireEvent.click(screen.getByRole('button', { name: 'Shrink proof.pdf' }))
  fireEvent.click(screen.getByText('Hide preview'))
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByRole('button', { name: /download/i })).toBeNull()
})

test.each([new Error('Not available'), 'failed'])('comment image preview can recover after an authorised read fails', async cause => {
  vi.mocked(evidencePreview).mockRejectedValueOnce(cause).mockResolvedValueOnce({ ...result, pages: 1 })
  render(<CommentAttachment caseId={12} evidenceId="held" name="proof.png" image />)
  const alert = await screen.findByRole('alert'); expect(alert.textContent).toMatch(/Not available|could not be loaded/)
  fireEvent.click(screen.getByText('Retry preview'))
  await screen.findByRole('img'); expect(screen.queryByText('Next page')).toBeNull()
})

test.each(['resolve', 'reject'])('ignores a late %s after changing Case', async outcome => {
  const pending = deferred<typeof result>()
  vi.mocked(evidencePreview).mockReturnValueOnce(pending.promise)
  const view=render(<CommentAttachment caseId={12} evidenceId="old" name="first.png" image />)
  const signal = vi.mocked(evidencePreview).mock.calls[0][3]!
  view.rerender(<CommentAttachment caseId={13} evidenceId="new" name="second.png" />)
  expect(signal.aborted).toBe(true)
  await act(async () => { if (outcome === 'resolve') pending.resolve(result); else pending.reject(new Error('late')); await pending.promise.catch(() => {}) })
  expect(URL.createObjectURL).not.toHaveBeenCalled(); expect(screen.queryByRole('alert')).toBeNull()
})
