// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { PaymentPreview, PaymentRow } from '../api/paymentIntake.ts'
import type { Identity } from '../api/auth.ts'

const mocks = vi.hoisted(() => ({ me: vi.fn(), login: vi.fn(), logout: vi.fn(), get: vi.fn() }))
vi.mock('../api/auth.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../api/auth.ts')>(), fetchIdentity: mocks.me, login: mocks.login, logout: mocks.logout,
}))
vi.mock('../api/paymentIntake.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../api/paymentIntake.ts')>(), getPaymentPreview: mocks.get,
}))
import { ApiError } from '../api/http.ts'
import { AuthProvider, useAuth } from '../auth/AuthContext.tsx'
import PaymentEvidencePage from './PaymentEvidencePage.tsx'

const person = (id: string, team: string): Identity => ({ user: { id, username: id, display_name: id, active: true }, operations_team_id: team, capabilities: ['operations'] })
const A = person('user-a', 'team-1')
const B = person('user-b', 'team-1')
const row = (id: string, extra: Partial<PaymentRow> = {}): PaymentRow => ({
  row_id: id, row_number: 1, location: `Row ${id}`, status: 'new', selectable: true, selected_by_default: true, requires_decision: false,
  original: {}, values: { amount: '100.00' }, normalizations: [], errors: {}, issues: [], provenance: {}, external_row_id: null, reliable_identity: true,
  match_payment_id: null, similar_payment_ids: [], similar_row_numbers: [], case_matches: [], decision: null, actual_payment_id: null, ...extra,
})
const dup = row('dup', { status: 'possible_duplicate', requires_decision: true, selected_by_default: false, similar_row_numbers: [1] })
const preview = (): PaymentPreview => ({
  id: 'batch-1', status: 'previewed', file_name: 'ledger.csv', file_format: 'csv', source_name: 'Ledger', source_context: 'October', source_kind: 'supplied', amount_basis: 'unknown',
  currency: null, period_start: null, period_end: null, cutoff_at: null, coverage_status: 'unknown', source_sha256: 'x', email_message_id: null, review_note: null,
  row_count: 2, counts: {}, rows: [row('new'), dup], created_at: '2026-10-30T00:00:00Z', expires_at: '2026-10-31T00:00:00Z', confirmed_at: null, import_id: null,
})

function Harness() {
  const auth = useAuth()
  return <>
    <button onClick={() => void auth.signOut()}>Sign out</button>
    <button onClick={() => auth.sessionEnded()}>Session ends</button>
    <button onClick={() => void auth.signIn('a', 'x')}>Sign in as A</button>
    <button onClick={() => void auth.signIn('b', 'x')}>Sign in as B</button>
    <button onClick={() => void auth.refreshAccess()}>Check access</button>
    {auth.status === 'authenticated' && <PaymentEvidencePage key={auth.identity?.user.id} />}
  </>
}
const mount = () => render(<AuthProvider><Harness /></AuthProvider>)
const keepSeparate = () => screen.queryByRole('checkbox', { name: /Keep separate/ }) as HTMLInputElement | null
async function decideAsCurrentUser() {
  fireEvent.click(await screen.findByRole('checkbox', { name: /Row dup/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Keep separate/ }))
  expect(keepSeparate()?.checked).toBe(true)
}
async function signInAs(name: 'A' | 'B') {
  // Sign-out and account changes reset the address, so the user opens the same preview link again.
  window.history.replaceState(null, '', '/?view=imports&source=payments&payment_batch=batch-1')
  fireEvent.click(screen.getByRole('button', { name: `Sign in as ${name}` }))
  await screen.findByRole('button', { name: 'Record selected evidence' })
}
/** Another person opens the same preview link in this tab: a fresh page load with their own session. */
async function openLinkAs(identity: Identity) {
  cleanup()
  window.history.replaceState(null, '', '/?view=imports&source=payments&payment_batch=batch-1')
  mocks.me.mockResolvedValue(identity)
  mount()
  await screen.findByRole('button', { name: 'Record selected evidence' })
}
async function expectNoInheritedDecision() {
  await screen.findByRole('checkbox', { name: /Row dup/ })
  expect((screen.getByRole('checkbox', { name: /Row dup/ }) as HTMLInputElement).checked).toBe(false)
  expect(keepSeparate()?.checked ?? false).toBe(false)
}

beforeEach(() => {
  window.history.replaceState(null, '', '/?view=imports&source=payments&payment_batch=batch-1')
  mocks.me.mockRejectedValue(new ApiError(401, 'UNAUTHENTICATED', 'Sign in', {}, undefined, {}))
  mocks.login.mockImplementation(async (username: string) => username === 'b' ? B : A)
  mocks.logout.mockResolvedValue(undefined)
  mocks.get.mockImplementation(async () => preview())
})
afterEach(() => { cleanup(); sessionStorage.clear(); vi.clearAllMocks() })

test('user B does not inherit user A\'s unconfirmed keep-separate decision on the same preview', async () => {
  mount()
  await signInAs('A')
  await decideAsCurrentUser()
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Record selected evidence' })).toBeNull())
  await openLinkAs(B)
  await expectNoInheritedDecision()
})

test('the same user keeps the decision across a page refresh', async () => {
  const first = mount()
  await signInAs('A')
  await decideAsCurrentUser()
  first.unmount()
  mount()
  await signInAs('A')
  await waitFor(() => expect(keepSeparate()?.checked).toBe(true))
})

test('the same user who signs out on purpose starts clean, but keeps the decision when only the session expired', async () => {
  mount()
  await signInAs('A')
  await decideAsCurrentUser()
  fireEvent.click(screen.getByRole('button', { name: 'Session ends' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Record selected evidence' })).toBeNull())
  await signInAs('A')
  await waitFor(() => expect(keepSeparate()?.checked).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Record selected evidence' })).toBeNull())
  await signInAs('A')
  await expectNoInheritedDecision()
})

test('moving to another operations team does not carry the decision across', async () => {
  mount()
  await signInAs('A')
  await decideAsCurrentUser()
  mocks.me.mockResolvedValue({ ...A, operations_team_id: 'team-2' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check access' })) })
  await expectNoInheritedDecision()
  // Nothing was written back under the new team from the old state.
  expect(Object.keys(sessionStorage).filter(name => name.includes('team-1'))).toEqual([])
})
