// @vitest-environment jsdom
import { useState } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import RichNote, { NoteContent, safeNoteLink } from './RichNote.tsx'
afterEach(cleanup)

test('stored rich notes render formatting but never executable HTML or unsafe links', () => {
  const { container } = render(<NoteContent format="markdown" value={'**Checked**\n\n- Source row 4\n\n<script>alert(1)</script>\n\n[Unsafe](javascript:alert(1))\n\n[Evidence](https://example.com/evidence)'} />)
  expect(container.querySelector('strong')?.textContent).toBe('Checked')
  expect(container.querySelector('li')?.textContent).toBe('Source row 4')
  expect(container.querySelector('script')).toBeNull()
  expect(screen.getByRole('link', { name: /^Evidence/ }).getAttribute('rel')).toContain('noopener')
  expect(container.querySelector('a[href^="javascript"]')).toBeNull()
  expect(safeNoteLink('data:text/html,unsafe')).toBe('')
  expect(safeNoteLink('//untrusted.example')).toBe('')
})

test('legacy plain notes are shown literally rather than reinterpreted as markup', () => {
  const { container } = render(<NoteContent value={'**not a rich note** <img src=x onerror=alert(1)>'} />)
  expect(container.textContent).toContain('**not a rich note**')
  expect(container.querySelector('strong, img')).toBeNull()
})

test('formatting, preview and closing retain the exact draft until the owning action saves', async () => {
  const saved = vi.fn()
  function Editor() { const [value, setValue] = useState(''); return <form onSubmit={event => { event.preventDefault(); saved(value) }}><RichNote label="Resolution note" value={value} onChange={setValue} /><button>Save resolution</button></form> }
  render(<Editor />)
  const user = userEvent.setup()
  expect(screen.queryByRole('textbox', { name: 'Resolution note' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Add Resolution note' }))
  const textbox = screen.getByRole('textbox', { name: 'Resolution note' }) as HTMLTextAreaElement
  await user.type(textbox, 'Evidence checked')
  textbox.setSelectionRange(0, textbox.value.length)
  await user.click(screen.getByRole('button', { name: 'Bold' }))
  expect(textbox.value).toBe('**Evidence checked**')
  await user.click(screen.getByRole('tab', { name: 'Preview' }))
  expect(screen.getByRole('tabpanel').querySelector('strong')?.textContent).toBe('Evidence checked')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  expect(saved).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Resolution note' }))
  await user.click(screen.getByRole('button', { name: 'Edit Resolution note' }))
  await user.click(screen.getByRole('tab', { name: 'Write' }))
  expect((screen.getByRole('textbox', { name: 'Resolution note' }) as HTMLTextAreaElement).value).toBe('**Evidence checked**')
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
  await user.click(screen.getByRole('button', { name: 'Save resolution' }))
  expect(saved).toHaveBeenCalledExactlyOnceWith('**Evidence checked**')
})

test('a missing required note opens its editor and blocks the owning submit', async () => {
  const saved = vi.fn()
  render(<form onSubmit={event => { event.preventDefault(); saved() }}><RichNote label="Resolution note" value="" onChange={() => {}} /><button>Save</button></form>)
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saved).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog', { name: 'Resolution note' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'Resolution note' }).getAttribute('aria-required')).toBe('true')
})

test('formatting cannot exceed the API limit or truncate the entered note', async () => {
  const onChange = vi.fn()
  render(<RichNote label="Resolution note" value="abcde" maxLength={5} onChange={onChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit Resolution note' }))
  const textbox = screen.getByRole('textbox', { name: 'Resolution note' }) as HTMLTextAreaElement
  textbox.setSelectionRange(0, 5)
  await userEvent.click(screen.getByRole('button', { name: 'Bold' }))
  expect(onChange).not.toHaveBeenCalled()
  expect(textbox.value).toBe('abcde')
  expect(screen.getByRole('dialog').textContent).toContain('within 5 characters')
})

test('permission changes lock an open editor without emitting edits and preserve its value', async () => {
  const onChange = vi.fn()
  const view = render(<RichNote label="Resolution note" value="Evidence checked" onChange={onChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit Resolution note' }))
  view.rerender(<RichNote label="Resolution note" value="Evidence checked" onChange={onChange} disabled error="Your access changed" />)
  const textbox = screen.getByRole('textbox', { name: 'Resolution note' }) as HTMLTextAreaElement
  expect(textbox.disabled).toBe(true)
  expect(textbox.value).toBe('Evidence checked')
  expect(textbox.getAttribute('aria-invalid')).toBe('true')
  expect((screen.getByRole('button', { name: 'Bold' }) as HTMLButtonElement).disabled).toBe(true)
  expect(onChange).not.toHaveBeenCalled()
})

test('external reset clears the editor without inserting its placeholder into the draft', async () => {
  const onChange = vi.fn()
  const view = render(<RichNote label="Resolution note" value="Some context" onChange={onChange} />)
  await userEvent.click(screen.getByRole('button', { name: 'Edit Resolution note' }))
  view.rerender(<RichNote label="Resolution note" value="" onChange={onChange} />)
  const textbox = screen.getByRole('textbox', { name: 'Resolution note' }) as HTMLTextAreaElement
  expect(textbox.value).toBe('')
  expect(textbox.placeholder).toBe('Add the details a colleague needs.')
  expect(onChange).not.toHaveBeenCalled()
})
