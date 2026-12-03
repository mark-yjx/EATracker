import { requestFull } from './http.ts'

// Contract: docs/cases-api.md (EA-22). Money is a decimal string; dates are YYYY-MM-DD.

export type CaseRecord = {
  id: number
  payment_id: string
  subject: string
  description: string
  /** Not provided is null: nothing is invented to fill it. */
  business_reference: string | null
  /** Imported Cases only: the Payment Reference from the file (searchable). */
  import_reference?: string | null
  approved_hours: string | null
  agreed_rate: string | null
  work_start_date: string | null
  work_end_date: string | null
  expected_pay_cycle: string | null
  ps_code: string | null
  chartfield: string | null
  stage: string
  allowed_next_stages: string[]
  owner_user_id: string
  owner_display_name: string | null
  /** Current server account state; disabling preserves the owner reference (S06 AC3). */
  owner_active: boolean
  is_blocked: boolean
  open_blockers: unknown[]
  source: string
  created_by_user_id: string
  created_at: string
  updated_at: string
  version: number
}

export type CreateCaseInput = {
  subject: string
  description: string
  business_reference?: string
  approved_hours?: string
  agreed_rate?: string
  work_start_date?: string
  work_end_date?: string
  expected_pay_cycle?: string
  ps_code?: string
  chartfield?: string
}

/** A fresh submission ID, created when the form opens and reused for every retry of that form. */
export function newSubmissionId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  const bytes = c.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

/** Optional values that are blank are left out, so the server stores them as unset instead of 0. */
export function creationPayload(input: CreateCaseInput): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text !== '') out[key] = text
  }
  return out
}

export type CreatedCase = { record: CaseRecord; replayed: boolean }

export async function createCase(input: CreateCaseInput, submissionId: string): Promise<CreatedCase> {
  const { status, data } = await requestFull<CaseRecord>('POST', '/api/cases', {
    body: creationPayload(input),
    headers: { 'Idempotency-Key': submissionId },
  })
  return { record: data, replayed: status === 200 }
}

/** Owner label with the inactive marker the workspace and case pages use (S06 AC3). */
export const ownerLabel = (c: Pick<CaseRecord, 'owner_display_name'> & Partial<Pick<CaseRecord, 'owner_active'>>) =>
  `${c.owner_display_name ?? 'Unknown owner'}${c.owner_active === false ? ' (inactive)' : ''}`
