// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import AustralianDateInput from './AustralianDateInput.tsx'
import { australianDateInput, parseAustralianDate, formatDate, formatTimestamp } from '../dateTime.ts'
afterEach(cleanup)

test('manual entry uses explicit day/month order and stores ISO without a timezone conversion', () => {
  function Form() { const [value, setValue] = useState('2026-10-30'); return <><AustralianDateInput aria-label="Business date (DD/MM/YYYY)" value={value} onChange={setValue} /><output>{value}</output></> }
  render(<Form />)
  const input = screen.getByLabelText('Business date (DD/MM/YYYY)') as HTMLInputElement
  expect(input.type).toBe('text')
  expect(input.value).toBe('30/10/2026')
  fireEvent.change(input, { target: { value: '03/04/2026' } })
  expect(screen.getByText('2026-04-03')).toBeTruthy()
  expect(formatDate('2026-04-03', 'America/Los_Angeles')).toBe('3 Apr 2026')
})
test.each(['31/02/2026', '29/02/2026', '10/30/2026', '2026-10-30'])('rejects invalid or unsupported date entry %s', value => { expect(() => parseAustralianDate(value)).toThrow() })
test('leap day and Sydney DST offsets remain explicit', () => {
  expect(parseAustralianDate('29/02/2028')).toBe('2028-02-29')
  expect(australianDateInput('2028-02-29')).toBe('29/02/2028')
  expect(formatTimestamp('2026-10-03T15:59:00Z', 'Australia/Sydney')).toContain('UTC+10:00')
  expect(formatTimestamp('2026-10-03T16:01:00Z', 'Australia/Sydney')).toContain('UTC+11:00')
})
