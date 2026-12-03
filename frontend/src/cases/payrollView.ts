import { formatDeadline, offsetDeadline } from '../dateTime.ts'
import type { Cycle, PayrollHistory } from '../api/payroll.ts'
export const sydneyToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
export const calendarOffset = offsetDeadline
export function currentCycle(cycles: Cycle[], today: string): Cycle | undefined {
  return cycles.filter(cycle => cycle.active && cycle.pay_date >= today).sort((a, b) => a.cutoff.localeCompare(b.cutoff) || a.id.localeCompare(b.id))[0]
}
export function cycleState(cycle: Cycle, today: string, current?: string) {
  return !cycle.active ? 'Inactive' : cycle.id === current ? 'Current cycle' : cycle.pay_date < today ? 'Completed dates' : 'Upcoming'
}
const labels: Record<string, string> = { warning_days: 'Advance reminder', escalation_contact: 'Escalation contact', special_deadline: 'Special deadline', special_label: 'Deadline label', special_source: 'Deadline source', label: 'Cycle name', period_start: 'Period start', period_end: 'Period end', cutoff: 'Payroll cutoff', pay_date: 'Pay date', source: 'Calendar source', active: 'Active cycle' }
export function configurationChanges(entry: Pick<PayrollHistory, 'before_values' | 'after_values'>) {
  return Object.entries(entry.after_values).filter(([key, value]) => labels[key] && JSON.stringify(value ?? null) !== JSON.stringify(entry.before_values[key] ?? null))
    .map(([key, value]) => ({ key, label: labels[key], before: configurationValue(key, entry.before_values[key]), after: configurationValue(key, value) }))
}
function configurationValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not configured'
  if (key === 'warning_days') return `${value} calendar ${value === 1 ? 'day' : 'days'}`
  if (typeof value === 'string' && ['cutoff', 'special_deadline'].includes(key)) return formatDeadline(value)
  if (typeof value === 'boolean') return value ? 'Active' : 'Inactive'
  return String(value)
}
