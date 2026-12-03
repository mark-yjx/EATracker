import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

export async function allocationTool(name: string) {
  const preview = screen.queryByRole('button', { name: 'Close Check allocation' })
  if (preview) await userEvent.click(preview)
  if (!screen.queryByRole('dialog', { name: 'Allocation options' })) await userEvent.click(await screen.findByRole('button', { name: 'Allocation options' }))
  if (name === 'Run check') await userEvent.click(screen.getByRole('button', { name: 'Recheck evidence' }))
  return within(screen.getByRole('dialog', { name: name === 'Run check' ? 'Recheck evidence' : 'Allocation options' })).findByRole('button', { name })
}
export async function allocationToolDisabled(name: string) {
  const button = await allocationTool(name)
  const disabled = button.matches(':disabled')
  await userEvent.click(screen.getByRole('button', { name: 'Close Allocation options' }))
  return disabled
}
