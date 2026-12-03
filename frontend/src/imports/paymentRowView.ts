import type { PaymentRow } from '../api/paymentIntake.ts'
import { PAYMENT_FIELDS } from '../api/paymentIntake.ts'
import { formatDate } from '../dateTime.ts'

// What a payment row shows in the preview. Template field names, so the payee and the payment date are never dropped.

const SHOWN = ['recipient_zid', 'payment_reference', 'transaction_id', 'amount', 'payment_date', 'ps_code', 'chartfield'] as const
const LABEL = Object.fromEntries(PAYMENT_FIELDS) as Record<string, string>

export function rowFacts(row: PaymentRow): { label: string; value: string }[] {
  const currency = row.values.currency
  return SHOWN.flatMap(key => {
    const value = row.values[key]
    if (!value) return []
    const shown = key === 'payment_date' ? formatDate(value) : key === 'amount' && currency ? `${value} ${currency}` : value
    return [{ label: LABEL[key], value: shown }]
  })
}

const OUTCOMES: Record<string, string> = {
  imported: 'Recorded as new payment evidence',
  duplicate: 'Already recorded; nothing was added',
  conflict: 'Conflict kept for review',
  keep_separate: 'Kept as a separate payment',
}

/** What confirming did with this row; a row the person did not select was not recorded. */
export const outcomeLabel = (row: PaymentRow): string => row.decision ? OUTCOMES[row.decision] ?? row.decision : 'Not recorded'
