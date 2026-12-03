import { request } from './http.ts'
import type { ReasonCode } from './workspaceList.ts'

export type TeamInsights = {
  scope: 'me' | 'team'; scope_user_id: string | null
  evaluated_on: string; evaluated_at?: string; timezone: string; cycle_id: string | null
  total: number; needs_attention: number; overdue: number; due_today: number
  average_open_age_seconds: number | null; open_age_sample_count: number; open_age_excluded_count: number
  risks: Record<ReasonCode, number>; ages: Record<string, number>; stages: Record<string, number>
  unknown_payroll: number; unknown_payment: number
  completion: {
    average_seconds: number | null; median_seconds: number | null; p90_seconds: number | null
    sample_count: number; excluded_count: number; missing_history_count: number
    start: string; end: string; attribution: 'team' | 'completed_by_you'; definition: string
    exclusions: { reopened: number; invalid_timestamps: number }
  }
  activity: {
    start: string; end: string; days: number
    totals: { created: number; completed: number; transferred: number }
    daily: { date: string; created: number; completed: number; transferred: number }[]
    contributors: { user_id: string; display_name: string; created: number; completed: number; transferred: number }[]
  }
  owners: {
    user_id: string; display_name: string; active: boolean; total: number
    needs_attention: number; overdue: number; due_today: number
    risks: Record<ReasonCode, number>; stages: Record<string, number>; ages: Record<string, number>
  }[]
}
export type ReportDateRange = { start: string; end: string }
export const getTeamInsights = (cycle: string, days: number, signal: AbortSignal, scope: 'me' | 'team' = 'team', range?: ReportDateRange) => {
  const query = new URLSearchParams({ scope })
  if (range) { query.set('start_date', range.start); query.set('end_date', range.end) }
  else query.set('days', String(days))
  if (cycle) query.set('cycle_id', cycle)
  return request<TeamInsights>('GET', `/api/cases/insights?${query}`, { signal })
}
