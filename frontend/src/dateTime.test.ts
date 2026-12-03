import assert from 'node:assert/strict'
import { afterEach, describe, it, vi } from 'vitest'
import { formatDate, formatTime, formatTimeSeconds, formatDateTime, formatDay, deadlineInput, deadlineInstant, timeZoneLabel, formatDateTimeSeconds, formatDeadline, offsetDeadline, actionDeadlineState, businessTodayLabel, deadlineCalendarDay } from './dateTime.ts'

const SYD = 'Australia/Sydney'
const LA = 'America/Los_Angeles'
afterEach(() => vi.restoreAllMocks())

describe('compact timestamps in the viewer timezone', () => {
  it('converts using the date-specific standard or daylight-saving offset', () => {
    assert.equal(formatDateTime('2026-07-01T00:00:00Z', SYD), '1 July 2026, 10:00')
    assert.equal(formatDateTime('2026-01-01T00:00:00Z', SYD), '1 Jan 2026, 11:00')
  })
  it('follows the computer timezone instead of Sydney', () => {
    assert.equal(formatDateTime('2026-01-01T00:00:00Z', 'Australia/Perth'), '1 Jan 2026, 08:00')
    assert.equal(formatTime('2026-01-01T00:00:00Z', 'UTC'), '00:00')
  })
  it('converts across the date and year boundary', () => {
    assert.equal(formatDateTime('2026-12-31T13:30:00Z', SYD), '1 Jan 2027, 00:30')
    assert.equal(formatDate('2026-07-01T16:00:00Z', SYD), '2 July 2026')
    assert.equal(formatDateTime('2026-12-31T05:30:00-08:00', SYD), formatDateTime('2026-12-31T13:30:00Z', SYD))
  })
  it('handles both daylight-saving transitions', () => {
    assert.equal(formatTime('2026-10-03T15:59:00Z', SYD), '01:59')
    assert.equal(formatTime('2026-10-03T16:00:00Z', SYD), '03:00')
    assert.equal(formatTime('2026-04-04T15:59:00Z', SYD), '02:59')
    assert.equal(formatTime('2026-04-04T16:00:00Z', SYD), '02:00')
    assert.equal(formatTimeSeconds('2026-03-08T09:59:59Z', LA), '01:59:59')
    assert.equal(formatTimeSeconds('2026-03-08T10:00:00Z', LA), '03:00:00')
    assert.equal(formatTimeSeconds('2026-11-01T08:59:59Z', LA), '01:59:59')
    assert.equal(formatTimeSeconds('2026-11-01T09:00:00Z', LA), '01:00:00')
  })
  it('keeps every instant formatter in 24-hour time and audit events precise to seconds', () => {
    const value = '2026-10-23T12:04:09Z'
    assert.equal(formatTime(value, SYD), '23:04')
    assert.equal(formatTimeSeconds(value, SYD), '23:04:09')
    assert.equal(formatDateTime(value, SYD), '23 Oct 2026, 23:04')
    assert.equal(formatDeadline(value, SYD), formatDateTime(value, SYD))
    assert.equal(formatDateTimeSeconds(value, SYD), '23 Oct 2026, 23:04:09')
    assert.equal(formatTimeSeconds('2026-10-23T13:00:00Z', SYD), '00:00:00')
  })
  it('shows calendar dates without any timezone', () => {
    for (const [value, expected] of [['2026-01-01', '1 Jan 2026'], ['2026-04-05', '5 Apr 2026'], ['2026-10-04', '4 Oct 2026']]) {
      assert.equal(formatDate(value, 'America/New_York'), expected)
      assert.equal(formatDateTime(value), expected)
      assert.equal(formatTime(value), '')
      assert.equal(formatDateTimeSeconds(value, LA), expected)
      assert.equal(formatTimeSeconds(value, LA), '')
    }
  })
  it('groups events by the viewer calendar day around midnight and DST', () => {
    const now = new Date('2026-10-04T13:30:00Z') // 5 Oct, 00:30 in Sydney
    assert.equal(formatDay('2026-10-04T13:00:00Z', now, SYD), 'Today')
    assert.equal(formatDay('2026-10-03T14:30:00Z', now, SYD), 'Yesterday')
    assert.equal(formatDay('2026-10-02T14:30:00Z', now, SYD), '3 Oct 2026')
    assert.equal(formatDay('2026-10-04', now, SYD), 'Yesterday')
    assert.equal(formatDay('2026-04-04T13:30:00Z', new Date('2026-04-05T14:30:00Z'), SYD), 'Yesterday')
  })
  it('does not invent a timezone for invalid or offset-free timestamps', () => {
    for (const value of ['', 'invalid', '2026-02-30', '2026-10-04T12:00:00']) {
      assert.equal(formatDate(value), value)
      assert.equal(formatDateTime(value), value)
      assert.equal(formatTime(value), '')
      assert.equal(formatTimeSeconds(value), '')
      assert.equal(formatDateTimeSeconds(value), value)
    }
  })
})

describe('one global timezone label', () => {
  it('names the current local zone with its date-specific abbreviation and offset', () => {
    assert.equal(timeZoneLabel('2026-10-23T03:00:00Z', SYD), 'Sydney · AEDT (UTC+11:00)')
    assert.equal(timeZoneLabel('2026-07-01T00:00:00Z', SYD), 'Sydney · AEST (UTC+10:00)')
    assert.equal(timeZoneLabel('2026-10-23T03:00:00Z', LA), 'Los Angeles · PDT (UTC-07:00)')
    assert.equal(timeZoneLabel('2026-11-23T03:00:00Z', LA), 'Los Angeles · PST (UTC-08:00)')
    assert.equal(timeZoneLabel('2026-10-23T03:00:00Z', 'UTC'), 'UTC · UTC (UTC+00:00)')
    assert.equal(timeZoneLabel(new Date('invalid'), SYD), SYD)
  })
})

describe('minute deadlines use the viewer timezone; business reminders use Sydney', () => {
  it('round-trips the client demo across UTC date and day boundaries', () => {
    assert.equal(deadlineInstant('2026-10-23T14:00', SYD), '2026-10-23T03:00:00.000Z')
    assert.equal(deadlineInput('2026-10-22T13:05:00Z', SYD), '2026-10-23T00:05')
    assert.equal(deadlineInstant('2026-10-23T00:05', SYD), '2026-10-22T13:05:00.000Z')
    assert.equal(formatDeadline('2026-10-23T03:00:00Z', SYD), '23 Oct 2026, 14:00')
    assert.equal(formatDateTimeSeconds('2026-10-23T03:00:13Z', SYD), '23 Oct 2026, 14:00:13')
  })
  it('uses the browser zone by default for both display and edits, persisting the same instant', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: LA })
    assert.equal(deadlineInput('2026-10-23T03:00:00Z'), '2026-10-22T20:00')
    assert.equal(deadlineInstant('2026-10-22T20:00'), '2026-10-23T03:00:00.000Z')
    assert.equal(formatDeadline('2026-10-23T03:00:00Z'), '22 Oct 2026, 20:00')
    assert.equal(formatDateTime('2026-10-23T03:00:00Z'), '22 Oct 2026, 20:00')
    assert.equal(formatDateTimeSeconds('2026-10-23T03:00:13Z'), '22 Oct 2026, 20:00:13')
    assert.equal(formatDate('2026-10-23'), '23 Oct 2026')
    // Calendar subtraction must not drift when the viewer is outside Sydney.
    assert.equal(offsetDeadline('2026-10-05T03:30:00Z', -2), '2026-10-03T04:30:00.000Z')
  })
  it('rejects gaps and repeated hours in the selected zone, never shifting an edit silently', () => {
    assert.throws(() => deadlineInstant('2026-10-04T02:30', SYD), /does not exist/)
    assert.throws(() => deadlineInstant('2026-04-05T02:30', SYD), /occurs twice/)
    assert.throws(() => deadlineInstant('2026-03-08T02:30', LA), /does not exist/)
    assert.throws(() => deadlineInstant('2026-11-01T01:30', LA), /occurs twice/)
    assert.throws(() => deadlineInstant('2026-02-30T14:00', SYD), /valid/)
    assert.equal(deadlineInstant('2026-04-05T03:00', SYD), '2026-04-04T17:00:00.000Z')
    assert.equal(deadlineInstant('2026-10-04T03:00', SYD), '2026-10-03T16:00:00.000Z')
    assert.equal(deadlineInstant('2026-03-08T03:00', LA), '2026-03-08T10:00:00.000Z')
    assert.equal(deadlineInstant('2026-11-01T02:00', LA), '2026-11-01T10:00:00.000Z')
  })
  it('retains legacy deadline instants and business calendar-day reminder arithmetic', () => {
    assert.equal(offsetDeadline('2026-10-05T03:30:00Z', -2), '2026-10-03T04:30:00.000Z')
    assert.equal(deadlineInput('2026-10-23', SYD), '2026-10-23T23:59')
    assert.equal(deadlineInput('2026-10-23', LA), '2026-10-23T05:59')
    assert.equal(offsetDeadline('2026-10-23', -2), '2026-10-21')
    assert.equal(offsetDeadline('2026-10-04T15:30:00Z', -1), '2026-10-03T16:30:00.000Z')
    assert.equal(offsetDeadline('2026-04-05T16:30:00Z', -1), '2026-04-04T15:30:00.000Z')
  })
})

describe('business deadline classification is Sydney-based in every viewer timezone', () => {
  it('changes the business today bucket at Sydney midnight even while LA remains on the same day', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: LA })
    const deadline = '2026-10-22T13:10:00Z' // 23 Oct 00:10 Sydney; 22 Oct 06:10 LA
    const beforeMidnight = new Date('2026-10-22T12:59:59Z')
    const afterMidnight = new Date('2026-10-22T13:00:00Z')
    assert.equal(formatDeadline(deadline), '22 Oct 2026, 06:10')
    assert.equal(deadlineCalendarDay(deadline), '2026-10-23')
    assert.equal(actionDeadlineState(deadline, beforeMidnight), 'due')
    assert.equal(actionDeadlineState(deadline, afterMidnight), 'due_today')
    assert.equal(formatDay(deadline, beforeMidnight, LA), 'Today')
    assert.equal(formatDay(deadline, afterMidnight, LA), 'Today')
    assert.equal(businessTodayLabel(), 'Due today (Sydney)')
    assert.equal(businessTodayLabel('Cutoff today'), 'Cutoff today (Sydney)')
    assert.equal(businessTodayLabel('Due today', SYD), 'Due today')
  })
  it('uses exact instants for overdue, including the cutoff minute and later seconds', () => {
    for (const zone of [SYD, LA]) {
      vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: zone })
      const deadline = '2026-10-23T03:00:00Z'
      assert.equal(actionDeadlineState(deadline, new Date('2026-10-23T02:59:59.999Z')), 'due_today')
      assert.equal(actionDeadlineState(deadline, new Date(deadline)), 'overdue')
      assert.equal(actionDeadlineState(deadline, new Date('2026-10-23T03:00:01Z')), 'overdue')
    }
  })
  it('counts Sydney calendar days across both DST boundaries, not 24-hour intervals', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: LA })
    // A future deadline may be tomorrow in LA but still today in Sydney.
    const springNow = new Date('2026-10-03T14:30:00Z') // Sydney 4 Oct 00:30
    const springDeadline = '2026-10-04T12:30:00Z' // Sydney 4 Oct 23:30, only 22 hours later
    assert.equal(actionDeadlineState(springDeadline, springNow), 'due_today')
    assert.equal(formatDay(springDeadline, springNow, LA), '4 Oct 2026')
    const autumnNow = new Date('2026-04-04T13:30:00Z') // Sydney 5 Apr 00:30
    const autumnDeadline = '2026-04-05T13:30:00Z' // Sydney 5 Apr 23:30, 24 hours later
    assert.equal(actionDeadlineState(autumnDeadline, autumnNow), 'due_today')
    assert.equal(actionDeadlineState('2026-04-05T14:00:00Z', autumnNow), 'due')
  })
  it('preserves Sydney business dates while LA enters and exits daylight saving', () => {
    for (const [now, deadline] of [
      ['2026-03-08T09:59:59Z', '2026-03-08T10:30:00Z'],
      ['2026-11-01T08:59:59Z', '2026-11-01T10:30:00Z'],
    ]) {
      assert.equal(actionDeadlineState(deadline, new Date(now)), 'due_today')
      assert.equal(actionDeadlineState(deadline, new Date(Date.parse(now) + 1_000)), 'due_today')
    }
  })
  it('retains the old end-of-Sydney-day meaning without classifying invalid input', () => {
    assert.equal(actionDeadlineState('2026-10-23', new Date('2026-10-23T12:58:59Z')), 'due_today')
    assert.equal(actionDeadlineState('2026-10-23', new Date('2026-10-23T12:59:00Z')), 'overdue')
    assert.equal(actionDeadlineState(null), 'no_deadline')
    assert.equal(actionDeadlineState('invalid'), null)
    assert.equal(actionDeadlineState('2026-02-30'), null)
    assert.equal(actionDeadlineState('2026-10-23T14:00'), null)
    assert.equal(actionDeadlineState('2026-10-23T03:00:00Z', new Date('invalid')), null)
  })
})

it('preserves malformed legacy timestamps and dates instead of inventing an instant', async () => {
  const { formatTimestamp, viewerTimeZone } = await import('./dateTime.ts')
  assert.equal(formatTimestamp('2026-11-14'), '14 Nov 2026')
  assert.equal(formatTimestamp('invalidT00:00Z'), 'invalidT00:00Z')
  assert.equal(deadlineInput('unparseable'), 'unparseable')
  assert.equal(formatDay('2026-11-14', new Date('invalid')), '2026-11-14')
  assert.equal(formatDay('invalid'), 'invalid')
  assert.equal(offsetDeadline('not a date', 2), 'not a date')
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...new Intl.DateTimeFormat().resolvedOptions(), timeZone: '' })
  assert.equal(viewerTimeZone(), SYD)
})
