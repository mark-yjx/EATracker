import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

export async function fillNote(label: string, value: string) {
  const field = [...document.querySelectorAll<HTMLElement>('[data-note-label]')].find(node => node.dataset.noteLabel === label)
  if (!field) throw new Error(`Note field not found: ${label}`)
  await userEvent.click(within(field).getByRole('button'))
  const editor = screen.getByRole('textbox', { name: label })
  await userEvent.clear(editor)
  if (value) await userEvent.type(editor, value)
  await userEvent.click(screen.getByRole('button', { name: 'Done' }))
}
