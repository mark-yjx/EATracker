import assert from 'node:assert/strict'
import { test } from 'vitest'
import { contractPreview } from './contractPreview.ts'

test('contract amounts use exact half-up cents, including values outside safe Number precision', () => {
  for (const [hours, rate, expected] of [
    ['0.10', '0.05', '0.01'], ['0.10', '0.04', '0.00'], ['1.25', '12.34', '15.43'],
    ['99999999.99', '9999999999.99', '999999999899000000.00'],
    ['2', '0', '0.00'], ['00001.20', '00003.40', '4.08'],
  ]) assert.equal(contractPreview(hours, rate).amount, expected)
})

test('missing, zero, partial, invalid and over-range inputs stay distinct', () => {
  assert.match(contractPreview('', '1').errors.approved_hours!, /missing/)
  assert.match(contractPreview('0', '1').errors.approved_hours!, /Hours is 0/)
  assert.match(contractPreview('1.', '1').errors.approved_hours!, /Finish the decimal/)
  for (const hours of ['-1', 'NaN', 'Infinity', '1e2', '1,000', '.5', '1.001', '100000000']) {
    assert.equal(contractPreview(hours, '1').amount, null, hours)
  }
  for (const rate of ['', '-1', '0.001', '10000000000']) assert.equal(contractPreview('1', rate).amount, null, rate)
  assert.equal(contractPreview('99999999.99', '9999999999.99').errors.approved_hours, undefined)
})

test('repeated edits are stateless and do not accumulate rounding', () => {
  for (let iteration = 0; iteration < 20; iteration++) {
    assert.equal(contractPreview('0.10', '0.05').amount, '0.01')
    assert.equal(contractPreview('', '0.05').amount, null)
    assert.equal(contractPreview('0.10', '0.04').amount, '0.00')
  }
})
