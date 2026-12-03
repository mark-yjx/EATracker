// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ list: vi.fn(), config: vi.fn(), send: vi.fn() }))
vi.mock('../api/emailIntake.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../api/emailIntake.ts')>(),
  listEmails: api.list, intakeConfiguration: api.config, sendSmtpSample: api.send,
}))
import EmailIntakePage from './EmailIntakePage.tsx'

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/?view=imports&source=email')
  api.list.mockResolvedValue([])
  api.config.mockResolvedValue({ mock_enabled: true, receiver_configured: true, recipient: 'payments@donut.test', smtp_mailbox_enabled: true })
})
afterEach(cleanup)

test('SMTP acceptance does not claim a Case or DONUT receipt, and pending clicks send only once', async () => {
  let resolve!: (value: { sent: number }) => void
  api.send.mockReturnValue(new Promise(value => { resolve = value }))
  render(<EmailIntakePage />)
  const send = await screen.findByRole('button', { name: 'Send via SMTP' })
  fireEvent.change(screen.getByLabelText('Test email'), { target: { value: 'duplicate' } })
  fireEvent.click(send)
  fireEvent.click(send)
  expect(api.send).toHaveBeenCalledTimes(1)
  expect(api.send).toHaveBeenCalledWith('duplicate')
  resolve({ sent: 2 })
  expect(await screen.findByRole('status')).toHaveProperty('textContent', expect.stringContaining('2 test emails accepted by SMTP'))
  expect(screen.getByText(/Cases are created only after import confirmation/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open SMTP mailbox' }).getAttribute('href')).toBe('/test-mailbox/')
  expect(screen.queryByRole('button', { name: 'Send sample email' })).toBeNull()
})

test('an uncertain SMTP response asks the user to check the retained mailbox without automatic resend', async () => {
  api.send.mockRejectedValue(new Error('Delivery could not be confirmed.'))
  render(<EmailIntakePage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Send via SMTP' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('Check the SMTP mailbox before sending again.'))
  await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
  expect(screen.queryByText(/accepted by SMTP/)).toBeNull()
})

test('a team without the SMTP mailbox retains only its configured mock workflow', async () => {
  api.config.mockResolvedValue({ mock_enabled: true, receiver_configured: false, recipient: null, smtp_mailbox_enabled: false })
  render(<EmailIntakePage />)
  expect(await screen.findByRole('button', { name: 'Send sample email' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Open SMTP mailbox' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Send via SMTP' })).toBeNull()
})
