// Client-side checks for the new payment case form (S02 AC3). They mirror the server rules in
// docs/cases-api.md so the user sees field errors early; the server stays the authority.
// Messages never repeat the entered value.

export type CaseFormValues = {
  subject: string
  description: string
  business_reference: string
  approved_hours: string
  agreed_rate: string
  work_start_date: string
  work_end_date: string
  expected_pay_cycle: string
  ps_code: string
  chartfield: string
}

export const emptyCaseForm: CaseFormValues = {
  subject: '',
  description: '',
  business_reference: '',
  approved_hours: '',
  agreed_rate: '',
  work_start_date: '',
  work_end_date: '',
  expected_pay_cycle: '',
  ps_code: '',
  chartfield: '',
}

/** Everything except the subject and description may be left blank and added later. */
export const OPTIONAL_FIELDS = ['business_reference', 'approved_hours', 'agreed_rate', 'work_start_date', 'work_end_date', 'expected_pay_cycle', 'ps_code', 'chartfield'] as const

export const hasOptionalContent = (values: CaseFormValues) => OPTIONAL_FIELDS.some(key => values[key].trim() !== '')

export const LIMITS = { subject: 200, description: 2000, business_reference: 100 } as const

const DECIMAL = /^\d+(\.\d{1,2})?$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

function isRealDate(value: string): boolean {
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d
}

export type FieldErrors = Partial<Record<keyof CaseFormValues, string>>

export function validateCaseForm(values: CaseFormValues): FieldErrors {
  const errors: FieldErrors = {}
  const subject = values.subject.trim()
  const description = values.description.trim()
  const reference = values.business_reference.trim()

  if (!subject) errors.subject = 'Enter a short title for this payment.'
  else if (subject.length > LIMITS.subject) errors.subject = `Use ${LIMITS.subject} characters or fewer.`

  if (!description) errors.description = 'Enter a concise reason for this case.'
  else if (description.length > LIMITS.description) errors.description = `Use ${LIMITS.description} characters or fewer.`

  if (reference.length > LIMITS.business_reference) errors.business_reference = `Use ${LIMITS.business_reference} characters or fewer.`

  for (const key of ['approved_hours', 'agreed_rate'] as const) {
    const value = values[key].trim()
    if (value && !DECIMAL.test(value)) errors[key] = 'Enter a value of 0 or more with up to two decimal places.'
  }

  const start = values.work_start_date.trim()
  const end = values.work_end_date.trim()
  if (start && !isRealDate(start)) errors.work_start_date = 'Enter a valid date.'
  if (end && !isRealDate(end)) errors.work_end_date = 'Enter a valid date.'
  if (!errors.work_start_date && !errors.work_end_date && start && end && end < start) {
    errors.work_end_date = 'The end date cannot be before the start date.'
  }
  return errors
}

export const hasErrors = (errors: FieldErrors) => Object.keys(errors).length > 0
