// One display format for every amount, read from exact decimal strings.
// Never convert money to a JS number: large values would lose cents.

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/** "1234567" → "1,234,567". */
export const groupThousands = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * "$1,800.00", "−$10.00", "+$10.00" (signed). At least two decimals; extra
 * supplied digits are kept, never rounded away. AUD shows as "$"; any other
 * currency keeps its code so a mismatch stays visible. Null when not a decimal.
 */
export function formatMoney(amount: string, { currency = 'AUD', signed = false }: { currency?: string; signed?: boolean } = {}): string | null {
  const match = DECIMAL.exec(amount.trim())
  if (!match) return null
  const [, negative, integer, fraction = ''] = match
  const whole = integer.replace(/^0+(?=\d)/, '')
  const nonzero = /[1-9]/.test(whole + fraction)
  const sign = !nonzero ? '' : negative ? '−' : signed ? '+' : ''
  const symbol = currency === 'AUD' ? '$' : `${currency} `
  return `${sign}${symbol}${groupThousands(whole)}.${fraction.padEnd(2, '0')}`
}

/** Exact "a − b" for decimal strings (BigInt, no floating point). Null when either is not a decimal. */
export function subtractDecimal(a: string, b: string): string | null {
  const left = DECIMAL.exec(a.trim()), right = DECIMAL.exec(b.trim())
  if (!left || !right) return null
  const scale = Math.max(2, (left[3] ?? '').length, (right[3] ?? '').length)
  const scaled = ([, negative, integer, fraction = '']: RegExpExecArray) => BigInt(`${negative}${integer}${fraction.padEnd(scale, '0')}`)
  const difference = scaled(left) - scaled(right)
  const digits = (difference < 0n ? -difference : difference).toString().padStart(scale + 1, '0')
  return `${difference < 0n ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`
}
