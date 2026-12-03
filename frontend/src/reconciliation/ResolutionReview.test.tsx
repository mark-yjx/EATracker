// @vitest-environment jsdom
import '../test/richTextEnvironment.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import InvestigationPanel from './InvestigationPanel.tsx'
import type { InvestigationRecord } from './investigation.ts'
afterEach(cleanup)
const pending: InvestigationRecord = { version: 1, entries: [{ id: 'entry', submission_id: 'submission', run_id: 'run', run_version: 1, status: 'pending_review', note: '**Source checked**', note_format: 'markdown', finance_contact: '', evidence_reference: 'Synthetic correspondence 4', actor_name: 'Requester', actor_user_id: 'requester', recorded_at: '2026-10-22T00:00:00Z', review_of_id: null }] }
const base = { initial: pending, run: { id: 'run', version: 1 }, canRecord: true, canAcceptDifference: true, onSave: vi.fn(), onReload: vi.fn(), onReview: vi.fn() }

test('a reviewer can act only on someone else’s pending submission with server permission', () => {
  const view = render(<InvestigationPanel {...base} currentUserId="requester" canReviewDifference />)
  expect(screen.queryByRole('button', { name: 'Approve difference' })).toBeNull()
  expect(screen.getByText('You submitted this request. Another Supervisor must review it.')).toBeTruthy()
  view.rerender(<InvestigationPanel {...base} currentUserId="supervisor" canReviewDifference />)
  expect(screen.getByRole('form', { name: 'Supervisor difference review' })).toBeTruthy()
  view.rerender(<InvestigationPanel {...base} currentUserId="supervisor" canReviewDifference={false} />)
  expect(screen.queryByRole('form', { name: 'Supervisor difference review' })).toBeNull()
})

test('legacy Operations acceptance is not labelled as Supervisor approval', () => {
  const record = { version: 1, entries: [{ ...pending.entries[0], status: 'accepted_difference' as const, review_of_id: null }] }
  render(<InvestigationPanel {...base} initial={record} currentUserId="supervisor" canReviewDifference />)
  expect(screen.getAllByText(/Earlier Operations acceptance · Supervisor approval required/).length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: 'Approve difference' })).toBeNull()
})

test('an ordinary later note does not demote a current independent acceptance to historical', () => {
  const record: InvestigationRecord = { version: 3, entries: [
    { ...pending.entries[0], id: 'approved', status: 'accepted_difference', review_of_id: 'original-request', actor_user_id: 'reviewer' },
    { ...pending.entries[0], id: 'note', status: 'awaiting_finance', review_of_id: null, note: 'Ordinary follow-up note' },
  ] }
  render(<InvestigationPanel {...base} caseId={12} initial={record} acceptanceCurrent currentUserId="reviewer" canReviewDifference />)
  expect(screen.queryByText('Historical')).toBeNull()
  expect(screen.getByText('Ordinary follow-up note')).toBeTruthy()
})
