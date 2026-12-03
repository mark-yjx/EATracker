// Display and edit instants in the viewer's timezone. The shell names that zone
// once; individual values stay compact. Business calendar dates remain dates.
// Sydney remains the explicit zone for business calendar arithmetic and risk.
export const DUE_TIME_ZONE = 'Australia/Sydney'

/** Controlled Australian calendar entry. API/storage remain ISO and never shift zones. */
export function australianDateInput(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : value
}
export function parseAustralianDate(value: string): string {
  if (value === '') return ''
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(value)) throw new Error('Enter a date as DD/MM/YYYY.')
  const iso = `${value.slice(6)}-${value.slice(3, 5)}-${value.slice(0, 2)}`
  const date = new Date(`${iso}T00:00:00Z`)
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw new Error('Enter a real calendar date as DD/MM/YYYY.')
  return iso
}
/** Explicit viewer zone and offset at the instant, including daylight-saving changes. */
export function formatTimestamp(value: string, zone = viewerTimeZone()): string {
  return instant(value) ? `${formatDateTimeSeconds(value, zone)} · ${timeZoneLabel(value, zone)}` : formatDate(value, zone)
}

/** The computer's timezone, read each time so a laptop that changes zone updates. */
export function viewerTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || DUE_TIME_ZONE } catch { return DUE_TIME_ZONE }
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const dateOptions = { day: 'numeric', month: 'short', year: 'numeric' } as const
const timeOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const

// API timestamps carry an offset. Never interpret an ambiguous timestamp in the
// browser's timezone; leave it visible unchanged instead of inventing an instant.
function instant(value: string) {
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function calendarDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date
}

export function formatDate(value: string, zone = viewerTimeZone()) {
  const calendar = dateOnly.test(value)
  const date = calendar ? calendarDate(value) : instant(value)
  return date ? date.toLocaleDateString('en-AU', { ...dateOptions, timeZone: calendar ? 'UTC' : zone }) : value
}

/** Local 24-hour time; the application footer identifies the viewer's timezone. */
export function formatTime(value: string, zone = viewerTimeZone()) {
  const date = instant(value)
  return date ? new Intl.DateTimeFormat('en-GB', { ...timeOptions, timeZone: zone }).format(date) : ''
}

export function formatTimeSeconds(value: string, zone = viewerTimeZone()) {
  const date = instant(value)
  return date ? new Intl.DateTimeFormat('en-GB', { ...timeOptions, second: '2-digit', timeZone: zone }).format(date) : ''
}

export function formatDateTime(value: string, zone = viewerTimeZone()) {
  return instant(value) ? `${formatDate(value, zone)}, ${formatTime(value, zone)}` : formatDate(value)
}

/** Audit and freshness timestamps keep seconds, without repeating the zone. */
export function formatDateTimeSeconds(value: string, zone = viewerTimeZone()) {
  return instant(value) ? `${formatDate(value, zone)}, ${formatTimeSeconds(value, zone)}` : formatDate(value, zone)
}

// Compare calendar days, not elapsed 24-hour intervals: DST days can have 23 or 25
// hours. UTC is used only to number the extracted calendar dates.
function dayNumber(date: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-AU', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(date)
  const number = (type: string) => Number(parts.find(part => part.type === type)?.value)
  return Date.UTC(number('year'), number('month') - 1, number('day'))
}

/** "Today", "Yesterday" or a date, using the viewer's calendar day. */
export function formatDay(value: string, now = new Date(), zone = viewerTimeZone()) {
  const date = dateOnly.test(value) ? calendarDate(value) : instant(value)
  if (!date || Number.isNaN(now.getTime())) return value
  const day = dateOnly.test(value) ? date.getTime() : dayNumber(date, zone)
  const diff = (dayNumber(now, zone) - day) / 86_400_000
  return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : formatDate(value, zone)
}

const zoneName = (zone: string, now: Date) => {
  const shortName = (locale: string) => new Intl.DateTimeFormat(locale, { timeZone: zone, timeZoneName: 'short' }).formatToParts(now).find(part => part.type === 'timeZoneName')?.value
  const name = shortName('en-AU')
  // Australian English knows AEDT/AEST; US English supplies PDT/PST instead of
  // repeating GMT-7/GMT-8 next to the explicit UTC offset. Other zones retain
  // Intl's own short name rather than an invented abbreviation.
  return name && !/^(?:GMT|UTC)[+-]/.test(name) ? name : shortName('en-US') ?? name ?? zone
}

const minuteParts = (date: Date, zone: string) => {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
  const part = (type: string) => parts.find(p => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`
}

/** Wall-clock form value in the named zone, never in the machine's implicit zone. */
export function deadlineInput(value: string, zone = viewerTimeZone()): string {
  if (!value) return ''
  // Legacy date-only deadlines meant the end of a Sydney business day.
  if (dateOnly.test(value)) return deadlineInput(deadlineInstant(`${value}T23:59`, DUE_TIME_ZONE), zone)
  const date = instant(value)
  return date ? minuteParts(date, zone) : value
}

/** Resolve a wall-clock minute with IANA rules; never silently shift a DST gap/fold. */
export function deadlineInstant(value: string, zone = viewerTimeZone()): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Enter a date and time to the minute.')
  const nominal = Date.parse(`${value}:00Z`)
  if (!Number.isFinite(nominal) || new Date(nominal).toISOString().slice(0, 16) !== value) throw new Error('Enter a valid date and time.')
  const offsets = new Set([-36, 0, 36].map(hours => {
    const at = nominal + hours * 3_600_000
    return Date.parse(`${minuteParts(new Date(at), zone)}:00Z`) - at
  }))
  const candidates = [...offsets].map(offset => new Date(nominal - offset)).filter(date => minuteParts(date, zone) === value)
  if (!candidates.length) throw new Error('That local time does not exist because daylight saving starts. Choose another time.')
  if (candidates.length > 1) throw new Error('That local time occurs twice when daylight saving ends. Choose a time outside the repeated hour.')
  return candidates[0].toISOString()
}

export function timeZoneLabel(value: string | Date = new Date(), zone = viewerTimeZone()): string {
  const date = typeof value === 'string' ? instant(value) : value
  if (!date || Number.isNaN(date.getTime())) return zone
  const offset = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(date).find(p => p.type === 'timeZoneName')!.value.replace('GMT', 'UTC')
  const city = zone.split('/').pop()!.replace(/_/g, ' ')
  return `${city} · ${zoneName(zone, date)} (${offset === 'UTC' ? 'UTC+00:00' : offset})`
}

export function formatDeadline(value: string, zone = viewerTimeZone()): string {
  return formatDateTime(value, zone)
}

/** A server "today" risk bucket always means the Sydney business calendar. */
export function businessTodayLabel(label = 'Due today', zone = viewerTimeZone()): string {
  return zone === DUE_TIME_ZONE ? label : `${label} (Sydney)`
}

/**
 * Advance an active action from a known evaluation instant. This mirrors the
 * server's due-v2-minute rule; it never changes the deadline or saved Case.
 * Viewers may see another local date, but the business-day bucket stays Sydney.
 */
export function actionDeadlineState(value: string | null | undefined, now = new Date()): 'no_deadline' | 'due' | 'due_today' | 'overdue' | null {
  if (!value) return 'no_deadline'
  if (Number.isNaN(now.getTime())) return null
  let date: Date | null
  try { date = dateOnly.test(value) ? instant(deadlineInstant(`${value}T23:59`, DUE_TIME_ZONE)) : instant(value) } catch { return null }
  if (!date) return null
  if (now.getTime() >= date.getTime()) return 'overdue'
  return dayNumber(date, DUE_TIME_ZONE) === dayNumber(now, DUE_TIME_ZONE) ? 'due_today' : 'due'
}

export function deadlineCalendarDay(value: string, zone = DUE_TIME_ZONE): string {
  if (dateOnly.test(value)) return value
  return deadlineInput(value, zone).slice(0, 10)
}

export function offsetDeadline(value: string, days: number): string {
  if (!value.includes('T')) {
    const date = calendarDate(value)
    if (!date) return value
    date.setUTCDate(date.getUTCDate() + days)
    return date.toISOString().slice(0, 10)
  }
  const local = deadlineInput(value, DUE_TIME_ZONE)
  const date = new Date(`${local}:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  const target = date.toISOString().slice(0, 16)
  try { return deadlineInstant(target, DUE_TIME_ZONE) } catch {
    // Calendar subtraction can land in a DST gap or repeated hour. Match the
    // backend's zoneinfo fold=0: use the offset immediately before transition.
    const before = new Date(date.getTime() - 36 * 3_600_000)
    const offset = Date.parse(`${minuteParts(before, DUE_TIME_ZONE)}:00Z`) - before.getTime()
    return new Date(date.getTime() - offset).toISOString()
  }
}
