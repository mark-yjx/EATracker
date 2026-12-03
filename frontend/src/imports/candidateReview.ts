import type { ExtractedField, ExtractionCandidate, MaterialKind } from '../api/emailIntake.ts'
import { IMPORT_FIELDS } from '../api/imports.ts'
import { PAYMENT_FIELDS } from '../api/paymentIntake.ts'

// How an extracted candidate is reviewed and routed. Pure functions, so the rules are tested without a browser.

export const KIND_LABELS: Record<MaterialKind, string> = {
  expected_request: 'Expected payment request',
  actual_payment: 'Actual payment evidence',
  supporting_evidence: 'Supporting evidence',
  unknown: 'Not classified',
}

export type Route = 'case' | 'payment' | 'none'

/** Requests go to the Case preview, payments to payment evidence; anything else is never routed automatically. */
export function routeOf(candidate: ExtractionCandidate): Route {
  return candidate.classification === 'expected_request' ? 'case' : candidate.classification === 'actual_payment' ? 'payment' : 'none'
}

/** Extracted names that mean the same payment field in the payment template. */
const PAYMENT_ALIASES: Record<string, string> = { source_transaction_id: 'transaction_id', unclassified_amount: 'amount', employee_zid: 'recipient_zid' }

const firstSuggestion = (fields: ExtractedField[] | undefined) => fields?.find(field => field.suggested)?.suggested ?? ''

/** Start values for the human review: the extractor's own proposal, nothing invented. */
export function caseDraft(candidate: ExtractionCandidate): Record<string, string> {
  return Object.fromEntries(IMPORT_FIELDS.map(field => [field, candidate.proposed_case_values[field] ?? '']))
}

export function paymentDraft(candidate: ExtractionCandidate): Record<string, string> {
  const draft = Object.fromEntries(PAYMENT_FIELDS.map(([field]) => [field, '']))
  for (const [name, fields] of Object.entries(candidate.fields)) {
    const target = PAYMENT_ALIASES[name] ?? name
    if (target in draft && !draft[target]) draft[target] = firstSuggestion(fields)
  }
  return draft
}

/** Fields where the email gave more than one distinct value: the person must choose, not the program. */
export function ambiguousFields(candidate: ExtractionCandidate): string[] {
  return Object.entries(candidate.fields)
    .filter(([, fields]) => new Set(fields.flatMap(field => [field.suggested, ...field.alternatives]).filter(Boolean)).size > 1)
    .map(([name]) => name)
}

/** Blank strings become null; the server decides whether a missing value is an error. */
export const reviewedValues = (draft: Record<string, string>): Record<string, string | null> =>
  Object.fromEntries(Object.entries(draft).map(([field, value]) => [field, value.trim() ? value.trim() : null]))

export function locationText(field: ExtractedField): string {
  const { source } = field
  const where = [source.page != null && `page ${source.page}`, source.row != null && `row ${source.row}`, source.line != null && `line ${source.line}`, source.cell && `cell ${source.cell}`].filter(Boolean).join(', ')
  return where ? `${source.filename} (${where})` : source.filename
}

const MATCH_TEXT = {
  no_match: 'No existing Case matches.',
  candidates: 'More than one existing Case could match; check each before using this email.',
  unique_candidate: 'One existing Case matches.',
  identity_conflict: 'The identifiers in this email point to different Cases.',
} as const
export const matchText = (candidate: ExtractionCandidate): string => MATCH_TEXT[candidate.match_status]

/** Why the candidate cannot be previewed yet; null when it can. */
export function previewBlocker(route: Route, confirmedKind: boolean, note: string, values: Record<string, string | null>): string | null {
  if (route === 'none') return 'This material is not a request or a payment, so it is not previewed.'
  if (!confirmedKind) return route === 'case' ? 'Confirm that this is an expected payment request.' : 'Confirm that this is actual payment evidence.'
  if (!note.trim()) return 'Explain the classification and any corrections.'
  if (!Object.values(values).some(Boolean)) return 'Enter at least one field.'
  return null
}
