import type { CasePatch, CaseRecord, OptionalField } from '../api/caseDetails.ts'

export const fields: { key: OptionalField; label: string; type?: 'date'; maxLength?: number }[] = [
  { key: 'business_reference', label: 'Reference', maxLength: 100 },
  { key: 'work_start_date', label: 'Start date', type: 'date' },
  { key: 'work_end_date', label: 'End date', type: 'date' },
  { key: 'approved_hours', label: 'Hours' },
  { key: 'agreed_rate', label: 'Rate' },
  { key: 'expected_pay_cycle', label: 'Pay cycle', maxLength: 50 },
  { key: 'ps_code', label: 'PS code', maxLength: 50 },
  { key: 'chartfield', label: 'Chartfield', maxLength: 100 },
]
export type Draft = Record<OptionalField, string>
export const toDraft = (record: CaseRecord): Draft => Object.fromEntries(
  fields.map(({ key }) => [key, record[key] ?? '']),
) as Draft

export const displayValue = (value: unknown, key?: string): string =>
  value === null || value === undefined ? (key === 'expected_pay_cycle' ? 'Unknown' : 'Not supplied')
    : typeof value === 'object' ? JSON.stringify(value) : String(value)

// Compare decimals as strings, without floating-point rounding or treating blank as zero.
const decimalFields = new Set<OptionalField>(['approved_hours', 'agreed_rate'])
function normalized(key: OptionalField, value: string | null): string | null {
  const text = value?.trim() ?? ''
  if (!text) return null
  if (!decimalFields.has(key) || !/^\d+(?:\.\d{1,2})?$/.test(text)) return text
  const [integer, fraction = ''] = text.split('.')
  return `${integer.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`
}

export function changedFields(base: CaseRecord, draft: Draft): Partial<Record<OptionalField, string | null>> {
  const changes: Partial<Record<OptionalField, string | null>> = {}
  for (const { key } of fields) {
    const value = normalized(key, draft[key])
    if (value !== normalized(key, base[key])) changes[key] = value
  }
  return changes
}

export function needsReason(base: CaseRecord, draft: Draft): boolean {
  const changes = changedFields(base, draft)
  return 'approved_hours' in changes || 'agreed_rate' in changes
}

export function validateDraft(base: CaseRecord, draft: Draft, reason: string): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const { key, maxLength } of fields) {
    const text = draft[key].trim()
    if (maxLength && text.length > maxLength) errors[key] = `Use at most ${maxLength} characters.`
    if (decimalFields.has(key) && text) {
      if (!/^\d+(?:\.\d{1,2})?$/.test(text)) errors[key] = 'Enter a value of 0 or more, with at most two decimal places.'
      else {
        const integer = text.split('.')[0].replace(/^0+/, '')
        if (integer.length > (key === 'approved_hours' ? 8 : 10)) errors[key] = 'This value is too large.'
      }
    }
  }
  if (draft.work_start_date && draft.work_end_date && draft.work_end_date < draft.work_start_date) {
    errors.work_end_date = 'End date cannot be before start date.'
  }
  if (needsReason(base, draft) && !reason.trim()) errors.reason = 'Explain the change to hours or rate.'
  if (reason.trim().length > 1000) errors.reason = 'Use at most 1000 characters.'
  return errors
}

export function buildPatch(base: CaseRecord, draft: Draft, reason: string): CasePatch {
  const changes = changedFields(base, draft)
  return { expected_version: base.version, ...changes,
    ...(needsReason(base, draft) ? { reason: reason.trim() } : {}) }
}

// Retain only the user's intentional edits; preserve a colleague's untouched fields.
export function rebaseDraft(base: CaseRecord, draft: Draft, latest: CaseRecord): Draft {
  const result = toDraft(latest)
  for (const key of Object.keys(changedFields(base, draft)) as OptionalField[]) result[key] = draft[key]
  return result
}
