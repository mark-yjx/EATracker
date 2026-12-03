// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { StageProgress } from './StageProgress.tsx'
import { pageTitle } from '../pageTitle.ts'
import { formatMoney } from '../money.ts'

afterEach(cleanup)

// Review of the 21 Oct client demo: one Case showed two different "Next" items.
test('a row shows the current next action as "Next", and otherwise names the next stage', () => {
  const { rerender } = render(<StageProgress variant="compact" stage="Requested" allowedNext={['Approved']} nextAction="Request the missing hours" />)
  expect(screen.getByText('Next: Request the missing hours')).toBeTruthy()
  expect(screen.queryByText(/Record the approval/)).toBeNull()

  rerender(<StageProgress variant="compact" stage="Requested" allowedNext={['Approved']} nextAction={null} />)
  expect(screen.getByText('Next stage: Approved')).toBeTruthy()
  expect(screen.queryByText(/^Next: /)).toBeNull()
})

test('browser tab titles name the page before the application', () => {
  document.title = 'Operations — Above EA'
  expect(pageTitle(null)).toMatch(/Above EA$/)
  expect(pageTitle('Imports')).toMatch(/^Imports · /)
  expect(pageTitle('#12 Sustainability leadership')).toMatch(/^#12 Sustainability leadership · /)
})

test('every amount uses one format with thousands separators', () => {
  expect(formatMoney('3600.00')).toBe('$3,600.00')
  expect(formatMoney('1000000000.00')).toBe('$1,000,000,000.00')
  expect(formatMoney('-30.00', { signed: true })).toBe('−$30.00')
  expect(formatMoney('10.00', { signed: true })).toBe('+$10.00')
  expect(formatMoney('0.00', { signed: true })).toBe('$0.00')
  expect(formatMoney('12.5')).toBe('$12.50')
  expect(formatMoney('1000.00', { currency: 'USD' })).toBe('USD 1,000.00')
  expect(formatMoney('abc')).toBeNull()
})
