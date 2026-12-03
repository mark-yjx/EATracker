// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import NoteField from './NoteField.tsx'
afterEach(cleanup)
test('the native validity proxy never changes the controlled note', () => {
  const changed = vi.fn()
  const { container } = render(<NoteField label="Reason" value="Saved note" onChange={changed} />)
  fireEvent.change(container.querySelector('.note-field-validity')!, { target: { value: 'Browser event' } })
  expect(changed).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Edit Reason' })).toBeTruthy()
})
