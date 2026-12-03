// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import ReviewTimeline, { reviewTimestamp } from './ReviewTimeline.tsx'
afterEach(() => { cleanup(); vi.restoreAllMocks() })
beforeEach(() => { vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: 'Australia/Sydney' }) })
test('approval names the reviewer and shows local seconds with explicit timezone context', () => {
  render(<ReviewTimeline caseId={12} entries={[{ id: 'review', state: 'approved', actor: 'Morgan Reviewer', at: '2026-10-22T00:01:02Z', title: 'Approved by', note: 'Evidence checked.' }]} />)
  expect(screen.getByText(/Approved by/).textContent).toBe('Approved by Morgan Reviewer')
  expect(screen.getByText(/22 Oct 2026, 11:01:02.*Sydney.*UTC\+11:00/)).toBeTruthy()
  expect(reviewTimestamp('2026-06-22T00:01:02Z')).toContain('10:01:02')
})
