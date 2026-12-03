// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import InvestigationPanel from './InvestigationPanel.tsx'

afterEach(cleanup)
const props = () => ({ initial: { version: 0, entries: [] }, run: { id: 'old', version: 1 }, canRecord: true, onSave: vi.fn(), onReload: vi.fn() })

test('automatic assessment refresh updates an untouched investigation form', async () => {
  const input = props()
  const view = render(<InvestigationPanel {...input} />)
  view.rerender(<InvestigationPanel {...input} run={{ id: 'current', version: 2 }} />)
  await waitFor(() => expect(screen.getByLabelText('Follow-up status').matches(':disabled')).toBe(false))
  expect(screen.queryByRole('button', { name: 'Check latest investigation' })).toBeNull()
  expect(input.onSave).not.toHaveBeenCalled()
})

test('automatic assessment refresh keeps an entered decision locked until explicit review', async () => {
  const input = props()
  input.onReload.mockResolvedValue(input.initial)
  const view = render(<InvestigationPanel {...input} />)
  fireEvent.change(screen.getByLabelText('Follow-up status'), { target: { value: 'awaiting_finance' } })
  view.rerender(<InvestigationPanel {...input} run={{ id: 'current', version: 2 }} />)
  await screen.findByRole('button', { name: 'Check latest investigation' })
  expect(screen.getByLabelText('Follow-up status').matches(':disabled')).toBe(true)
  expect((screen.getByLabelText('Follow-up status') as HTMLSelectElement).value).toBe('awaiting_finance')
  expect(input.onSave).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Check latest investigation' }))
  const acknowledge = await screen.findByRole('button', { name: 'I have reviewed the latest history' })
  expect(screen.getByRole('button', { name: 'Record investigation' }).matches(':disabled')).toBe(true)
  fireEvent.click(acknowledge)
  await waitFor(() => expect(screen.getByLabelText('Follow-up status').matches(':disabled')).toBe(false))
  expect(input.onSave).not.toHaveBeenCalled()
  view.rerender(<InvestigationPanel {...input} run={{ id: 'newer', version: 3 }} />)
  await screen.findByRole('button', { name: 'Check latest investigation' })
  expect(screen.getByLabelText('Follow-up status').matches(':disabled')).toBe(true)
})
