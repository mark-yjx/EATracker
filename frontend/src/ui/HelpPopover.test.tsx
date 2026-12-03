// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'
import HelpPopover from './HelpPopover.tsx'

afterEach(cleanup)

test('help opens by keyboard, names its dialog, and Escape restores trigger focus', async () => {
  render(<HelpPopover title="About duration"><p>Includes waiting time.</p></HelpPopover>)
  const trigger = screen.getByRole('button', { name: 'About duration' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Includes waiting time.')).toBeNull()
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  const panel = screen.getByRole('dialog', { name: 'About duration' })
  expect(document.activeElement).toBe(panel)
  expect(trigger.getAttribute('aria-controls')).toBe(panel.id)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('outside pointer or keyboard navigation closes help without stealing focus', async () => {
  render(<><HelpPopover title="About duration"><p>Includes waiting time.</p></HelpPopover><button>Period filter</button></>)
  const trigger = screen.getByRole('button', { name: 'About duration' })
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Period filter' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Period filter' }))
  await userEvent.click(trigger)
  await userEvent.tab({ shift: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Period filter' }))
  await userEvent.click(trigger)
  await userEvent.click(screen.getByRole('button', { name: 'Close help' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('Escape closes field help without reaching its parent dialog', async () => {
  const parentKeyDown = vi.fn()
  render(<div role="dialog" aria-label="Edit record" onKeyDown={parentKeyDown}><HelpPopover title="Record reference"><p>Use the original record.</p></HelpPopover></div>)
  await userEvent.click(screen.getByRole('button', { name: 'Record reference' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog', { name: 'Record reference' })).toBeNull()
  expect(screen.getByRole('dialog', { name: 'Edit record' })).toBeTruthy()
  expect(parentKeyDown).not.toHaveBeenCalled()
})

test('field help stays inside an open native dialog so it is not made inert', async () => {
  render(<dialog open aria-label="Edit record"><HelpPopover title="Record reference"><p>Use the original record.</p></HelpPopover></dialog>)
  await userEvent.click(screen.getByRole('button', { name: 'Record reference' }))
  expect(screen.getByRole('dialog', { name: 'Record reference' }).closest('dialog')).toBe(screen.getByRole('dialog', { name: 'Edit record' }))
})
