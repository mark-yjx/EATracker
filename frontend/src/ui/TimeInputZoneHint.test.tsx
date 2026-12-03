// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import TimeInputZoneHint from './TimeInputZoneHint.tsx'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

test('describes an edit in the captured timezone and the selected date DST offset', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-23T03:00:00Z')) // Today's footer is AEDT.
  const { rerender } = render(<TimeInputZoneHint id="deadline-zone" value="2027-06-01T14:00" zone="Australia/Sydney" />)
  expect(screen.getByText('Enter time in Sydney · AEST (UTC+10:00)').id).toBe('deadline-zone')
  rerender(<TimeInputZoneHint id="deadline-zone" value="2027-01-01T14:00" zone="Australia/Sydney" />)
  expect(screen.getByText('Enter time in Sydney · AEDT (UTC+11:00)')).toBeTruthy()
})

test('does not reinterpret a draft when the browser moves to another timezone', () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: 'America/Los_Angeles' })
  const { container } = render(<form><input aria-label="Deadline" type="datetime-local" aria-describedby="deadline-zone" /><TimeInputZoneHint id="deadline-zone" value="2026-10-23T14:00" zone="Australia/Sydney" /></form>)
  expect(screen.getByText('Enter time in Sydney · AEDT (UTC+11:00)')).toBeTruthy()
  expect(screen.getByLabelText('Deadline').getAttribute('aria-describedby')).toBe('deadline-zone')
  expect(container.querySelectorAll('.time-input-zone-hint')).toHaveLength(1)
})

test('uses North American daylight and standard abbreviations without guessing a DST gap or fold', () => {
  const { rerender } = render(<TimeInputZoneHint id="deadline-zone" value="2026-10-23T14:00" zone="America/Los_Angeles" />)
  expect(screen.getByText('Enter time in Los Angeles · PDT (UTC-07:00)')).toBeTruthy()
  rerender(<TimeInputZoneHint id="deadline-zone" value="2026-11-23T14:00" zone="America/Los_Angeles" />)
  expect(screen.getByText('Enter time in Los Angeles · PST (UTC-08:00)')).toBeTruthy()
  for (const value of ['2026-03-08T02:30', '2026-11-01T01:30']) {
    rerender(<TimeInputZoneHint id="deadline-zone" value={value} zone="America/Los_Angeles" />)
    expect(screen.getByText('Enter time in America/Los_Angeles · check the selected local time')).toBeTruthy()
    expect(screen.queryByText(/UTC-/)).toBeNull()
  }
})
