import { expect, test } from 'vitest'
import { subtractDecimal } from './money.ts'

test('subtracts decimal strings exactly, without floating point', () => {
  expect(subtractDecimal('390.00', '400.00')).toBe('-10.00')
  expect(subtractDecimal('400', '400.00')).toBe('0.00')
  expect(subtractDecimal('0.1', '0.3')).toBe('-0.20')
  expect(subtractDecimal('123456789012.345', '0.005')).toBe('123456789012.340')
  expect(subtractDecimal('10.5', 'x')).toBeNull()
})
