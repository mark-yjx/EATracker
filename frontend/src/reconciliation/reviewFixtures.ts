// Synthetic presentation fixtures only. Never import into a live API adapter.
import type { ComparisonKind, ReconciliationSnapshot, ReconciliationViewState } from './view.ts'

const money = (amount: string) => ({ amount, currency: 'AUD' })
const base: ReconciliationSnapshot = {
  data_origin: 'synthetic',
  case_id: 12,
  payment_reference: 'SYNTHETIC-CASE-012',
  run_id: 'SYNTHETIC-RUN-07',
  run_version: 2,
  generated_at: '2026-10-20T09:30:00Z',
  expected: { amount: money('400.00'), basis: 'above_ea', calculation_version: 3, rule_version: 'SYNTHETIC-EA-V1' },
  actual: { amount: money('390.00'), basis: 'above_ea', source: 'Synthetic October supplement sample.csv' },
  comparison: {
    kind: 'under', variance: money('-10.00'),
    explanation: 'The supplied result is AUD 10.00 below the saved Above EA supplement. Review the payment evidence before recording a decision.',
    rule_version: 'SYNTHETIC-EXACT-REFERENCE-V1', tolerance: money('0.00'),
  },
  coverage: {
    status: 'complete', period: '1–15 October 2026', cutoff: '2026-10-16T06:00:00Z',
    explanation: 'The sample declares all supplement payments for this period and cutoff are included.',
  },
  sources: [
    { id: 'SYN-ROW-003', source: 'Synthetic October supplement sample.csv', source_row: '3', reference: 'SYNTHETIC-CASE-012', paid_on: '2026-10-08', amount: money('200.00'), allocation: 'included', explanation: 'Matched to this supplement using the supplied exact-reference rule.' },
    { id: 'SYN-ROW-008', source: 'Synthetic October supplement sample.csv', source_row: '8', reference: 'SYNTHETIC-CASE-012', paid_on: '2026-10-15', amount: money('190.00'), allocation: 'included', explanation: 'Second instalment included by the supplied allocation policy.' },
    { id: 'SYN-ROW-011', source: 'Synthetic October supplement sample.csv', source_row: '11', reference: 'SYNTHETIC-CASE-099', paid_on: '2026-10-15', amount: money('75.00'), allocation: 'excluded', explanation: 'This row belongs to another obligation and contributes nothing to this actual total.' },
  ],
  findings: [{ id: 'F-01', title: 'Payment below the saved expectation', explanation: 'Two included instalments total AUD 390.00 against AUD 400.00 expected. The original source rows are retained.', blocking: true, state: 'open', source_row_ids: ['SYN-ROW-003', 'SYN-ROW-008'] }],
}

export const reviewScenarios = [
  ['under', 'Below expected'],
  ['equal', 'Amounts match'],
  ['over', 'Above expected'],
  ['missing', 'No payment · complete coverage'],
  ['unknown', 'Actual unknown'],
  ['basis', 'Basis unconfirmed'],
  ['partial', 'Partial coverage'],
  ['ambiguous', 'Ambiguous match'],
  ['loading', 'Loading'],
  ['error', 'Load failed'],
  ['unavailable', 'No result yet'],
  ['stale', 'Earlier version'],
  ['long', 'Long values'],
] as const
export type ReviewScenario = typeof reviewScenarios[number][0]

export function reviewState(scenario: ReviewScenario): ReconciliationViewState {
  if (scenario === 'loading') return { kind: 'loading' }
  if (scenario === 'error') return { kind: 'error', explanation: 'The comparison could not be retrieved. Retry to load the saved result.' }
  if (scenario === 'unavailable') return { kind: 'unavailable', explanation: 'No reconciliation result is available for this case. Expected calculations can still be reviewed.' }
  const snapshot = structuredClone(base)
  if (scenario === 'equal' || scenario === 'over') {
    const equal = scenario === 'equal'
    snapshot.actual.amount = money(equal ? '400.00' : '410.00')
    snapshot.sources[1].amount = money(equal ? '200.00' : '210.00')
    snapshot.comparison.kind = scenario
    snapshot.comparison.variance = money(equal ? '0.00' : '10.00')
    snapshot.comparison.explanation = equal
      ? 'The included payments match the saved expectation. This finding does not change the case to Reconciled.'
      : 'The supplied result is AUD 10.00 above the saved expectation. Investigate the included instalments.'
    snapshot.findings = equal ? [] : [{ ...snapshot.findings[0], title: 'Payment above the saved expectation', explanation: 'Two included instalments total AUD 410.00 against AUD 400.00 expected.' }]
  }
  if (scenario === 'unknown' || scenario === 'basis' || scenario === 'partial' || scenario === 'ambiguous' || scenario === 'missing') {
    const kind: ComparisonKind = scenario === 'basis' ? 'unknown' : scenario
    const descriptions = {
      unknown: 'No actual-payment data has been supplied. This does not establish that the payment is missing.',
      basis: 'The source payment basis has not been confirmed. Total pay and an Above EA supplement cannot be compared interchangeably.',
      partial: 'Only part of the period is covered. The current total cannot establish a missing or underpaid amount.',
      ambiguous: 'More than one obligation could match this source row. No ambiguous amount is allocated to the case.',
      missing: 'The supplied complete-coverage result contains no eligible payment for this obligation. Review the declared scope and cutoff.',
    }
    snapshot.comparison = { ...snapshot.comparison, kind, variance: null, explanation: descriptions[scenario] }
    snapshot.findings = [{ id: 'F-01', title: scenario === 'missing' ? 'No eligible payment in the declared coverage' : scenario === 'ambiguous' ? 'Allocation requires review' : 'Evidence is incomplete', explanation: descriptions[scenario], blocking: true, state: 'open', source_row_ids: [] }]
    if (scenario === 'unknown') {
      snapshot.actual = { amount: null, basis: null, source: null }
      snapshot.sources = []
      snapshot.coverage = { status: 'unknown', period: null, cutoff: null, explanation: 'No dataset coverage has been supplied.' }
    }
    if (scenario === 'basis') snapshot.expected = { ...snapshot.expected, basis: null }
    if (scenario === 'partial') {
      snapshot.actual.amount = money('200.00')
      snapshot.sources = [snapshot.sources[0]]
      snapshot.coverage = { ...snapshot.coverage, status: 'partial', explanation: 'The first payment file is available; the remaining period is still outstanding.' }
    }
    if (scenario === 'ambiguous') {
      snapshot.actual.amount = null
      snapshot.sources = [{ ...snapshot.sources[0], allocation: 'candidate', explanation: 'This source row matches multiple candidate obligations; none has been selected.' }]
      snapshot.findings[0].source_row_ids = [snapshot.sources[0].id]
    }
    if (scenario === 'missing') {
      // An explicit zero is supplied by this complete-coverage fixture, never
      // derived in the UI from an empty array or a missing actual value.
      snapshot.actual.amount = money('0.00')
      snapshot.comparison.variance = money('-400.00')
      snapshot.sources = []
    }
  }
  if (scenario === 'long') {
    snapshot.expected.amount = money('999999980000.00')
    snapshot.actual.amount = money('999999979990.00')
    snapshot.sources = [{ ...snapshot.sources[0], id: 'SOURCE-REFERENCE-WITH-A-LONG-UNBROKEN-IDENTIFIER-012345678901234567890123456789', source: 'A long supplied filename for the October supplement reconciliation review.csv', amount: snapshot.actual.amount }]
    snapshot.findings[0] = { ...snapshot.findings[0], explanation: 'The supplied total is AUD 10.00 below the saved expectation.', source_row_ids: [snapshot.sources[0].id] }
  }
  if (scenario === 'stale') return { kind: 'stale', snapshot, explanation: 'Case details or payment data have changed since this result was recorded. Keep your investigation notes and refresh the comparison before deciding.' }
  return { kind: 'ready', snapshot }
}
