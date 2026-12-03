import { expect, test } from 'vitest'
import { policyHighlight } from './policyPresentation.ts'
import type { Revision, Values } from './api.ts'
const revision = (values: Values): Revision => ({ kind: values.kind, values, status: 'effective', version: 1, reason: null, created_at: null, effective_at: null, changed_by_user_id: null })
test.each([
  [{ kind: 'review' }, 'Not configured', 'Amount basis not configured · Boundary not configured'],
  [{ kind: 'review', threshold: '10.00', amount_basis: 'actual_payment_amount', boundary: 'greater_than_or_equal' }, 'Currency unknown 10.00', 'Actual Above EA payment amount · At or above (≥)'],
  [{ kind: 'late_payment' }, 'Not configured', 'Follow up when elapsed Sydney calendar days exceed this threshold.'],
  [{ kind: 'late_payment', follow_up_after_days: 1 }, '1 day', 'Follow up when elapsed Sydney calendar days exceed this threshold.'],
  [{ kind: 'ps_code', required_from_stage: null }, 'Optional', 'No mandatory stage.'],
] satisfies [Values, string, string][])('keeps incomplete or optional policy settings explicit: %j', (values, value, context) => {
  expect(policyHighlight(revision(values))).toEqual({ value, context })
})
