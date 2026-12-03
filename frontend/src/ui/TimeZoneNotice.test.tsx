// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import TimeZoneNotice from './TimeZoneNotice.tsx'
import { viewerTimeZone } from '../dateTime.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

test('shows one current timezone reference and refreshes after a daylight-saving change', () => {
  // Leave Intl native: fake-timers replaces its formatter constructor, which
  // prevents the resolvedOptions spy from representing a browser zone change.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2026-10-03T15:59:30Z'))
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: 'Australia/Sydney' })
  const { container, unmount } = render(<TimeZoneNotice />)
  expect(screen.getByText('Times in Sydney · AEST (UTC+10:00)')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(60_000) })
  expect(screen.getByText('Times in Sydney · AEDT (UTC+11:00)')).toBeTruthy()
  expect(container.querySelectorAll('.time-zone-notice')).toHaveLength(1)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

test('a travelling viewer sees the new local zone when returning to the app', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date('2026-10-23T03:00:00Z'))
  const options = new Intl.DateTimeFormat().resolvedOptions()
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone: 'Australia/Sydney' })
  render(<TimeZoneNotice />)
  expect(screen.getByText('Times in Sydney · AEDT (UTC+11:00)')).toBeTruthy()
  zone.mockReturnValue({ ...options, timeZone: 'America/Los_Angeles' })
  expect(viewerTimeZone()).toBe('America/Los_Angeles')
  act(() => window.dispatchEvent(new Event('focus')))
  expect(screen.getByText(/^Times in Los Angeles · .*\(UTC-07:00\)$/)).toBeTruthy()
})
