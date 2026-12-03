/** Exact cents; the Case API accepts at most two fractional places. Never use Number for amounts. */
export function paymentInput(value: string, field: 'approved_hours' | 'agreed_rate') {
  const text = value.trim()
  const label = field === 'approved_hours' ? 'Hours' : 'Agreed rate'
  if (!text) return { error: `${label} is missing. Enter a value to preview the contract amount.` }
  if (/^\d+\.$/.test(text)) return { error: `Finish the decimal for ${label.toLowerCase()}.` }
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return { error: `${label}: enter 0 or more with at most two decimal places.` }
  const [whole, fraction = ''] = text.split('.')
  const significant = whole.replace(/^0+/, '')
  if (significant.length > (field === 'approved_hours' ? 8 : 10)) return { error: `${label} is too large.` }
  return { cents: BigInt(significant || '0') * 100n + BigInt(fraction.padEnd(2, '0')) }
}

export function contractPreview(hours: string, rate: string): { amount: string | null; errors: Partial<Record<'approved_hours' | 'agreed_rate', string>> } {
  const h = paymentInput(hours, 'approved_hours'), r = paymentInput(rate, 'agreed_rate')
  const errors: Partial<Record<'approved_hours' | 'agreed_rate', string>> = {}
  if (h.error) errors.approved_hours = h.error
  else if (h.cents === 0n) errors.approved_hours = 'Hours is 0. A calculation requires hours greater than zero.'
  if (r.error) errors.agreed_rate = r.error
  if (Object.keys(errors).length || h.cents === undefined || r.cents === undefined) return { amount: null, errors }
  // Product is in ten-thousandths; divide by 100 to get cents, half up for nonnegative inputs.
  const cents = (h.cents * r.cents + 50n) / 100n
  return { amount: `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`, errors }
}
