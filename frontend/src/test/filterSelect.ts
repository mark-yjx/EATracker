import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function filterButton(label: string) {
  return screen.getByRole('button', { name: new RegExp(`^${escape(label)}: `) })
}

/** Use the same trigger and option interactions as a user of the shared filter. */
export async function selectFilter(label: string, option: string) {
  await userEvent.click(filterButton(label))
  const list = screen.getByRole('listbox', { name: label })
  await userEvent.click(within(list).getByRole('option', { name: new RegExp(`^${escape(option)}(?:\\s|$)`) }))
}
