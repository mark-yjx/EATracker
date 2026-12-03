import { expect, test } from 'vitest'
import { contextProblem, emptyContext, toSourceContext } from './SourceContextFields.tsx'

test('complete coverage requires an explicit period and cutoff before preview', () => {
  const draft = { ...emptyContext, source_name: 'Synthetic payroll', source_context: 'October', coverage_status: 'complete' as const }
  expect(contextProblem(draft)).toContain('period start, period end and coverage cutoff')
  expect(contextProblem({ ...draft, period_start: '2026-10-01', period_end: '2026-10-31', cutoff_at: '2026-11-01T12:00' })).toBeNull()
})

test('source context retains pure dates and sends the cutoff as an aware UTC instant', () => {
  const draft = { ...emptyContext, source_name: 'Synthetic payroll', source_context: 'October', period_start: '2026-10-01', period_end: '2026-10-31', cutoff_at: '2026-11-01T12:00' }
  const result = toSourceContext(draft)
  expect(result.period_start).toBe('2026-10-01')
  expect(result.period_end).toBe('2026-10-31')
  expect(result.cutoff_at).toBe(new Date(draft.cutoff_at).toISOString())
  expect(result.cutoff_at).toMatch(/Z$/)
  expect(toSourceContext({ ...draft, cutoff_at: '' }).cutoff_at).toBeNull()
})

test('invalid or reversed source periods are not submitted', () => {
  const draft = { ...emptyContext, source_name: 'Synthetic payroll', source_context: 'October' }
  expect(contextProblem({ ...draft, period_start: '31/13/2026' })).toContain('DD/MM/YYYY')
  expect(contextProblem({ ...draft, period_start: '2026-10-31', period_end: '2026-10-01' })).toContain('Period end')
  expect(contextProblem({ ...draft, cutoff_at: 'not a date' })).toContain('valid coverage cutoff')
})
