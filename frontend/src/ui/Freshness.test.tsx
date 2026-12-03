// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Freshness, { elapsedLabel } from './Freshness.tsx'
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })
beforeEach(() => { vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: 'Australia/Sydney' }) })
test('data age retains seconds and elapsed hours, including clock skew', () => {
  const value = '2026-10-23T03:00:00Z', base = Date.parse(value)
  expect(elapsedLabel(value, base + 128000)).toBe('2m 08s ago')
  expect(elapsedLabel(value, base + 3661000)).toBe('1h 01m 01s ago')
  expect(elapsedLabel(value, base - 60000)).toBe('Clock differs')
  expect(elapsedLabel('bad', base)).toBe('Time unavailable')
})
test('ticks each second and resets only when the server timestamp changes', () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-23T03:00:12Z'))
  const { rerender } = render(<Freshness value="2026-10-23T03:00:00Z" />)
  expect(screen.getByText('12s ago')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText('13s ago')).toBeTruthy()
  rerender(<Freshness value="2026-10-23T03:00:00Z" />)
  expect(screen.getByText('13s ago')).toBeTruthy()
  rerender(<Freshness value="2026-10-23T03:00:13Z" />)
  expect(screen.getByText('0s ago')).toBeTruthy()
  expect(screen.getByText('23 Oct 2026, 14:00:13')).toBeTruthy()
})
