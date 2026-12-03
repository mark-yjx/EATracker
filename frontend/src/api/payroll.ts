import { request } from './http.ts'
export type PayrollSettings = { version: number; warning_days: number | null; escalation_contact?: string | null; special_deadline: string | null; special_label: string | null; special_source: string | null; timezone: string; day_basis: string }
export type Cycle = { id: string; version: number; label: string; period_start: string; period_end: string; cutoff: string; pay_date: string; source: string; active: boolean }
export type CycleValues = Omit<Cycle, 'id' | 'version'>
export type RiskReason = { code: string; label: string; deadline: string; source: string; state: string; days_remaining: number }
export type CasePayroll = { case_id: number; case_version: number; cycle: Cycle | null; settings: PayrollSettings; state: string; explanation: string; evaluated_on: string; reasons: RiskReason[] }
export type PayrollHistory = { id: string; actor_user_id: string; actor_name: string; occurred_at: string; reason: string | null; before_values: Record<string, unknown>; after_values: Record<string, unknown> }
export async function getPayrollSettings(signal?: AbortSignal) {
  const result = await request<PayrollSettings>('GET', '/api/payroll/settings', { signal })
  if (!result || !Number.isInteger(result.version) || !(result.warning_days === null || Number.isInteger(result.warning_days))) throw new Error('Payroll settings are incomplete. Refresh before editing.')
  return result
}
export async function getPayrollCycles(signal?: AbortSignal) {
  const result = await request<Cycle[]>('GET', '/api/payroll/cycles', { signal })
  if (!Array.isArray(result)) throw new Error('Payroll cycles are incomplete. Refresh before selecting a cycle.')
  return result
}
export const savePayrollSettings = (body: Omit<PayrollSettings, 'version' | 'timezone' | 'day_basis'> & { expected_version: number; reason: string }) => request<PayrollSettings>('PUT', '/api/payroll/settings', { body })
export const savePayrollCycle = (id: string, body: CycleValues & { expected_version: number; reason: string }) => request<Cycle>('PUT', `/api/payroll/cycles/${id}`, { body })
export async function getCasePayroll(id: number, signal?: AbortSignal) {
  const result = await request<CasePayroll>('GET', `/api/payroll/cases/${id}`, { signal })
  if (!result || result.case_id !== id || !result.settings || !Array.isArray(result.reasons)) throw new Error('Payroll information for this Case is incomplete. Refresh before reviewing.')
  return result
}
export const selectPayrollCycle = (id: number, body: { expected_case_version: number; cycle_id: string | null; reason: string }) => request<CasePayroll>('PUT', `/api/payroll/cases/${id}`, { body })
export const getPayrollHistory = (id: string, offset = 0, signal?: AbortSignal) => request<PayrollHistory[]>('GET', `/api/payroll/history/${id}?limit=100&offset=${offset}`, { signal })
