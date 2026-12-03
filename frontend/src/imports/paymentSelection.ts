import type { PaymentConfirm, PaymentPreview, PaymentRow, PaymentRowStatus } from '../api/paymentIntake.ts'

// The user's choices over a stored actual-payment preview. Pure functions, so the rules are tested without a browser.

export type PaymentSelection = { selected: string[]; keepSeparate: string[] }

/** Only rows the server marks selected_by_default start selected; a possible duplicate never does. */
export function initialPaymentSelection(batch: PaymentPreview): PaymentSelection {
  return { selected: batch.rows.filter(row => row.selectable && row.selected_by_default && !row.requires_decision).map(row => row.row_id), keepSeparate: [] }
}

export function togglePaymentRow(selection: PaymentSelection, row: PaymentRow): PaymentSelection {
  if (!row.selectable) return selection
  if (selection.selected.includes(row.row_id)) {
    return { selected: selection.selected.filter(id => id !== row.row_id), keepSeparate: selection.keepSeparate.filter(id => id !== row.row_id) }
  }
  return { ...selection, selected: [...selection.selected, row.row_id] }
}

/** Keeping a possible duplicate separate is a deliberate human decision; it also selects the row. */
export function setKeepSeparate(selection: PaymentSelection, row: PaymentRow, keep: boolean): PaymentSelection {
  if (!row.selectable || !row.requires_decision) return selection
  if (keep) return { selected: selection.selected.includes(row.row_id) ? selection.selected : [...selection.selected, row.row_id], keepSeparate: [...selection.keepSeparate.filter(id => id !== row.row_id), row.row_id] }
  return { selected: selection.selected.filter(id => id !== row.row_id), keepSeparate: selection.keepSeparate.filter(id => id !== row.row_id) }
}

export function undecidedRows(batch: PaymentPreview, selection: PaymentSelection): PaymentRow[] {
  return batch.rows.filter(row => row.requires_decision && selection.selected.includes(row.row_id) && !selection.keepSeparate.includes(row.row_id))
}

/** Why confirming is not possible yet; null when it is. */
export function confirmBlocker(batch: PaymentPreview, selection: PaymentSelection): string | null {
  if (batch.status !== 'previewed') return 'This preview is no longer open for confirmation.'
  if (!selection.selected.length) return 'Select at least one row to record as payment evidence.'
  if (undecidedRows(batch, selection).length) return 'Decide whether each possible duplicate is kept separate, or untick it.'
  return null
}

export function confirmRequest(batch: PaymentPreview, selection: PaymentSelection): PaymentConfirm {
  const known = new Set(batch.rows.filter(row => row.selectable).map(row => row.row_id))
  const selected = selection.selected.filter(id => known.has(id))
  return { selected_row_ids: selected, keep_separate_row_ids: selection.keepSeparate.filter(id => selected.includes(id)) }
}

export const PAYMENT_STATUS_LABELS: Record<PaymentRowStatus, string> = {
  new: 'New payment evidence',
  repeat: 'Already recorded',
  source_conflict: 'Conflicts with the recorded source',
  possible_duplicate: 'Possible duplicate',
  invalid: 'Needs correction',
}

/** Every row is counted once, by its server status, so the parts add up to row_count. */
export function paymentSummary(batch: PaymentPreview, selection: PaymentSelection): Record<PaymentRowStatus, number> & { selected: number } {
  const counts = { new: 0, repeat: 0, source_conflict: 0, possible_duplicate: 0, invalid: 0, selected: 0 }
  for (const row of batch.rows) {
    counts[row.status]++
    if (selection.selected.includes(row.row_id)) counts.selected++
  }
  return counts
}

/** After confirming, the choices are what the server recorded: only rows with an outcome were selected. */
export function confirmedSelection(batch: PaymentPreview): PaymentSelection {
  const recorded = batch.rows.filter(row => row.decision)
  return { selected: recorded.map(row => row.row_id), keepSeparate: recorded.filter(row => row.decision === 'keep_separate').map(row => row.row_id) }
}

/** An open preview starts from the saved choices or the defaults; a confirmed or expired one never invents ticks. */
export const openingSelection = (batch: PaymentPreview, saved: PaymentSelection | null): PaymentSelection =>
  batch.status === 'confirmed' ? confirmedSelection(batch) : batch.status === 'expired' ? { selected: [], keepSeparate: [] } : saved ?? initialPaymentSelection(batch)
