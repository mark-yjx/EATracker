// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import EvidencePicker from './EvidencePicker.tsx'
import { evidencePreview, listEvidence, uploadEvidence, type EvidenceFile } from '../api/evidence.ts'
import { NetworkError } from '../api/http.ts'
vi.mock('../api/evidence.ts', () => ({ listEvidence: vi.fn(), uploadEvidence: vi.fn(), evidencePreview: vi.fn() }))
const file: EvidenceFile = { id: 'immutable-file', version: 1, filename: 'confirmation.png', media_type: 'image/png', size_bytes: 100, sha256: 'sha', uploaded_by_user_id: 'ops', uploaded_at: '2026-10-22T00:00:00Z' }
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
beforeEach(() => { vi.clearAllMocks(); vi.mocked(listEvidence).mockResolvedValue([]); vi.mocked(uploadEvidence).mockResolvedValue(file) })
function Picker({ initial = [], disabled = false }: { initial?: string[]; disabled?: boolean }) { const [ids, setIds] = useState<string[]>(initial); return <><EvidencePicker caseId={12} value={ids} onChange={setIds} disabled={disabled} /><output aria-label="Selected IDs">{ids.join(',')}</output></> }

test('upload selects the immutable file identity and reuses existing evidence', async () => {
  render(<Picker />)
  await waitFor(() => expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false))
  expect(listEvidence).toHaveBeenCalledWith(12, expect.any(AbortSignal))
  await userEvent.upload(screen.getByLabelText('Upload evidence files'), new File(['synthetic image'], 'confirmation.png', { type: 'image/png' }))
  await screen.findByText('1 file uploaded and selected.')
  expect(uploadEvidence).toHaveBeenCalledWith(12, expect.any(File), expect.any(AbortSignal))
  expect(screen.getByLabelText('Selected IDs').textContent).toBe('immutable-file')
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true)
  expect(screen.getAllByText('confirmation.png')).toHaveLength(1)
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
})

test('an uncertain upload requires refreshed evidence before a retry', async () => {
  vi.mocked(uploadEvidence).mockRejectedValue(new NetworkError())
  render(<Picker />)
  await waitFor(() => expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false))
  await userEvent.upload(screen.getByLabelText('Upload evidence files'), new File(['synthetic image'], 'confirmation.png', { type: 'image/png' }))
  await screen.findByText(/The upload outcome is uncertain/)
  expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(true)
  vi.mocked(listEvidence).mockResolvedValue([file])
  await userEvent.click(screen.getByRole('button', { name: 'Refresh evidence' }))
  await userEvent.click(await screen.findByRole('checkbox'))
  expect(screen.getByLabelText('Selected IDs').textContent).toBe('immutable-file')
  expect(uploadEvidence).toHaveBeenCalledTimes(1)
})

test('upload waits for the initial evidence list, preventing a late list from losing the selection', async () => {
  let complete!: (files: EvidenceFile[]) => void
  vi.mocked(listEvidence).mockReturnValue(new Promise(resolve => { complete = resolve }))
  render(<Picker />)
  expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(true)
  expect(uploadEvidence).not.toHaveBeenCalled()
  complete([file])
  await waitFor(() => expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false))
  await userEvent.click(screen.getByRole('checkbox'))
  expect(screen.getByLabelText('Selected IDs').textContent).toBe('immutable-file')
})

test('one selected PDF opens a page preview and can be removed without original download', async () => {
  const pdf = { ...file, filename: 'confirmation.pdf', media_type: 'application/pdf' }
  vi.mocked(listEvidence).mockResolvedValue([pdf])
  vi.mocked(evidencePreview).mockResolvedValue({ blob: new Blob(['page'], { type: 'image/png' }), pages: 2 })
  vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => 'blob:preview'); static revokeObjectURL = vi.fn() })
  render(<Picker initial={[file.id]} />)
  const user = userEvent.setup()
  const checkbox = await screen.findByRole('checkbox', { name: pdf.filename })
  await user.click(screen.getByRole('button', { name: 'Preview: confirmation.pdf' }))
  expect((await screen.findByRole('img')).getAttribute('src')).toBe('blob:preview')
  expect(screen.queryByRole('button', { name: /download/i })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Remove confirmation.pdf from resolution' }))
  expect((checkbox as HTMLInputElement).checked).toBe(false)
})

test('the ten-file limit keeps selected rows removable and releases capacity immediately', async () => {
  const files = Array.from({ length: 11 }, (_, index) => ({ ...file, id: `file-${index}`, filename: `confirmation-${index}.pdf`, media_type: 'application/pdf' }))
  vi.mocked(listEvidence).mockResolvedValue(files)
  render(<Picker initial={files.slice(0, 10).map(item => item.id)} />)
  const user = userEvent.setup()
  const extra = await screen.findByRole('checkbox', { name: 'confirmation-10.pdf' })
  expect((extra as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(true)
  expect((screen.getByRole('checkbox', { name: 'confirmation-0.pdf' }) as HTMLInputElement).disabled).toBe(false)
  await user.click(screen.getByRole('button', { name: 'Remove confirmation-0.pdf from resolution' }))
  expect((extra as HTMLInputElement).disabled).toBe(false)
  expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false)
  await user.click(extra)
  expect(screen.getByLabelText('Selected IDs').textContent?.split(',')).toEqual(files.slice(1).map(item => item.id))
  expect(screen.getAllByRole('checkbox').filter(input => (input as HTMLInputElement).checked)).toHaveLength(10)
  expect(screen.getAllByRole('listitem')).toHaveLength(11)
})

test('file drag feedback remains active across nested elements and resets on leave or drop', async () => {
  render(<Picker />)
  await waitFor(() => expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false))
  const drop = screen.getByRole('group', { name: 'Evidence upload drop zone' })
  const child = screen.getByText('Upload files')
  const dataTransfer = { types: ['Files'], files: [new File(['synthetic image'], 'confirmation.png', { type: 'image/png' })] }
  fireEvent.dragEnter(drop, { dataTransfer })
  fireEvent.dragEnter(child, { dataTransfer })
  fireEvent.dragLeave(child, { dataTransfer })
  expect(drop.classList.contains('is-dragging')).toBe(true)
  fireEvent.dragLeave(drop, { dataTransfer })
  expect(drop.classList.contains('is-dragging')).toBe(false)
  fireEvent.dragEnter(drop, { dataTransfer })
  fireEvent.drop(drop, { dataTransfer })
  expect(drop.classList.contains('is-dragging')).toBe(false)
  await screen.findByText('1 file uploaded and selected.')
  expect(uploadEvidence).toHaveBeenCalledTimes(1)
  expect(screen.getAllByText(file.filename)).toHaveLength(1)
})

test('non-file drags and disabled drops never highlight or upload, including a permission change during drag', async () => {
  const view = render(<Picker />)
  await waitFor(() => expect((screen.getByLabelText('Upload evidence files') as HTMLInputElement).disabled).toBe(false))
  const drop = screen.getByRole('group', { name: 'Evidence upload drop zone' })
  fireEvent.dragEnter(drop, { dataTransfer: { types: ['text/plain'], files: [] } })
  expect(drop.classList.contains('is-dragging')).toBe(false)
  const dataTransfer = { types: ['Files'], files: [new File(['synthetic image'], 'confirmation.png', { type: 'image/png' })], dropEffect: 'copy' }
  fireEvent.dragEnter(drop, { dataTransfer })
  expect(drop.classList.contains('is-dragging')).toBe(true)
  view.rerender(<Picker disabled />)
  expect(drop.classList.contains('is-dragging')).toBe(false)
  fireEvent.dragEnter(drop, { dataTransfer })
  fireEvent.dragOver(drop, { dataTransfer })
  fireEvent.drop(drop, { dataTransfer })
  expect(drop.classList.contains('is-dragging')).toBe(false)
  expect(dataTransfer.dropEffect).toBe('none')
  expect(uploadEvidence).not.toHaveBeenCalled()
})
