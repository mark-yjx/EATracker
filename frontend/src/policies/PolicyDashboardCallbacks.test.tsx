// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { ComponentProps } from 'react'
import PolicyDashboard from './PolicyDashboard.tsx'
import type PolicyEditor from './PolicyEditor.tsx'
import type { Catalog, PolicyServices, Revision } from './api.ts'
vi.mock('./PolicyEditor.tsx', () => ({ default: ({ open, current, onDraftState, onClose, onPublished }: ComponentProps<typeof PolicyEditor>) => <div data-testid="editor" hidden={!open}>
  <button onClick={() => onDraftState?.(current.kind, true)}>Dirty</button>
  <button onClick={() => onDraftState?.(current.kind, false)}>Clean</button>
  <button onClick={() => onClose?.(true)}>Keep</button>
  <button onClick={() => onClose?.(false)}>Discard</button>
  <button onClick={onPublished}>Published</button>
</div> }))
afterEach(() => { cleanup(); localStorage.clear() })
const revision: Revision = { kind: 'review', version: 1, values: { kind: 'review', threshold: '20.00', currency: 'AUD' }, status: 'effective', reason: null, effective_at: null, created_at: null, changed_by_user_id: null }
const catalog: Catalog = { policies: [revision], scheduled: [], latest_versions: { review: 1, late_payment: 0, ps_code: 0 }, effective_versions: { review: 1, late_payment: 0, ps_code: 0 }, permissions: { can_edit: true } }
test('dashboard preserves a dirty editor, clears its draft indicator, and reloads published policy', async () => {
  const services: PolicyServices = { catalog: vi.fn().mockResolvedValue(catalog), history: vi.fn(), preview: vi.fn(), readPreview: vi.fn(), publish: vi.fn() }
  render(<PolicyDashboard admin scope="callbacks" services={services} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Change Difference review' }))
  for (const label of ['Clean', 'Dirty', 'Dirty']) fireEvent.click(screen.getByRole('button', { name: label }))
  expect(screen.getByRole('button', { name: 'Change Difference review' }).textContent).toContain('Resume draft')
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
  expect(screen.getByTestId('editor').hidden).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Change Difference review' }))
  fireEvent.click(screen.getByRole('button', { name: 'Clean' }))
  expect(screen.getByRole('button', { name: 'Change Difference review' }).textContent).not.toContain('Resume draft')
  fireEvent.click(screen.getByRole('button', { name: 'Published' }))
  await waitFor(() => expect(services.catalog).toHaveBeenCalledTimes(2))
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(screen.queryByTestId('editor')).toBeNull()
})
