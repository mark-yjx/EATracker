import { request } from './http.ts'
import { formatMoney } from '../money.ts'

export type Rule = {
  id: number; version: string; ea_rate: string; effective_from: string; effective_to: string
  business_validation_status: 'confirmed' | 'demonstrator' | 'pending' | null
}
export type Calculation = {
  id: number; case_id: number; calculation_version: number; case_version: number
  inputs: { approved_hours: string | null; agreed_rate: string | null; work_start_date: string | null; work_end_date: string | null }
  rule: Rule | null
  amounts: { agreed_amount: string | null; base_ea: string | null; above_ea: string | null }
  formula: { version: string; expression: string }
  rounding: { mode: string; scale: number }
  steps: { name: string; expression: string; operands: Record<string, string>; unrounded_result: string; rounded_result: string }[]
  validation: { status: 'valid' | 'review_required' | 'invalid'; issues: { code: string; message: string; field: string | null; severity: string }[] }
  calculated_by_user_id: string; calculated_at: string
}
export const listRules = (signal?: AbortSignal) => request<Rule[]>('GET', '/api/calculation-rules', { signal })
export const listCalculations = (id: number, signal?: AbortSignal) => request<Calculation[]>('GET', `/api/cases/${id}/calculations`, { signal })
export const calculateCase = (id: number, version: number) => request<Calculation>('POST', `/api/cases/${id}/calculations`, { body: { expected_version: version } })

// Keep server decimal strings intact: JS Number would lose precision on large amounts.
export const moneyText = (value: string | null) => value === null ? 'Not available' : formatMoney(value) ?? `$${value}`
