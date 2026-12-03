import type { TeamInsights } from '../api/insights.ts'

export type ActivityMetric = 'created' | 'completed' | 'transferred'
export type ActivityDay = TeamInsights['activity']['daily'][number]
export type CalendarDay = { date: string; day: ActivityDay | undefined }
const DAY = 86_400_000

// These are business calendar dates, not instants in the viewer's timezone.
export function calendarInstant(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}
export function calendarLabel(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-AU', { ...options, timeZone: 'UTC' }).format(calendarInstant(date))
}
export function calendarDays(data: TeamInsights['activity']): CalendarDay[] {
  const start = calendarInstant(data.start).getTime(), end = calendarInstant(data.end).getTime()
  const byDate = new Map(data.daily.map(day => [day.date, day]))
  const result: CalendarDay[] = []
  for (let value = start; value <= end && result.length < 366; value += DAY) {
    const date = new Date(value).toISOString().slice(0, 10)
    result.push({ date, day: byDate.get(date) })
  }
  return result
}
export function calendarWeeks(days: CalendarDay[]): (CalendarDay | null)[][] {
  if (!days.length) return []
  const offset = (calendarInstant(days[0].date).getUTCDay() + 6) % 7
  const cells: (CalendarDay | null)[] = [...Array<null>(offset).fill(null), ...days]
  while (cells.length % 7) cells.push(null)
  return Array.from({ length: cells.length / 7 }, (_, index) => cells.slice(index * 7, index * 7 + 7))
}
export function calendarMonthLabels(weeks: (CalendarDay | null)[][]): { label: string; index: number }[] {
  const labels: { label: string; index: number }[] = []
  weeks.forEach((week, index) => {
    const first = week.find(day => day !== null)
    const monthStart = week.find(day => day?.date.endsWith('-01'))
    if (!first || index !== 0 && !monthStart) return
    const month = calendarLabel((monthStart ?? first).date, { month: 'short' })
    const initial = calendarLabel(first.date, { month: 'short' })
    const label = index === 0 && month !== initial ? `${initial} / ${month}` : month
    const previous = labels[labels.length - 1]
    if (previous && index - previous.index <= 1) previous.label += ` / ${label}`
    else labels.push({ label, index })
  })
  return labels
}
export function countScale(peak: number): { ceiling: number; ticks: number[] } {
  if (peak <= 4) {
    const ceiling = Math.max(1, peak)
    return { ceiling, ticks: Array.from({ length: ceiling + 1 }, (_, index) => index) }
  }
  const rough = peak / 4, power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map(value => value * power).find(value => value >= rough) ?? power * 10
  const ceiling = Math.ceil(peak / step) * step
  return { ceiling, ticks: Array.from({ length: ceiling / step + 1 }, (_, index) => index * step) }
}
export function dateTickIndices(length: number): number[] {
  if (length <= 7) return Array.from({ length }, (_, index) => index)
  const step = length > 45 ? 14 : 7
  const ticks = Array.from({ length: Math.floor((length - 1) / step) + 1 }, (_, index) => index * step)
  if (length - 1 - ticks[ticks.length - 1] < step / 2) ticks.pop()
  return [...ticks, length - 1]
}
export function intensityLegend(peak: number): { level: number; min: number; max: number; label: string }[] {
  const bins = [{ level: 0, min: 0, max: 0, label: '0' }]
  const step = Math.max(1, Math.ceil(peak / 4))
  for (let min = 1, level = 1; min <= peak; min += step, level++) {
    const max = Math.min(peak, min + step - 1)
    bins.push({ level, min, max, label: min === max ? String(min) : `${min}–${max}` })
  }
  return bins
}
export function intensityLevel(count: number, peak: number): number {
  return count === 0 ? 0 : Math.min(4, Math.ceil(count / Math.max(1, Math.ceil(peak / 4))))
}
