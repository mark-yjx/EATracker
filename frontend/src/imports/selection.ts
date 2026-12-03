import type { ConfirmRequest, ImportBatch, ImportRow, Selection } from '../api/imports.ts'
import { IMPORT_FIELDS, FIELD_LABELS, MAX_FILE_BYTES } from '../api/imports.ts'
import { australianDateInput, parseAustralianDate } from '../dateTime.ts'

// The user's choices over a stored preview. Pure functions, so the rules are tested without a browser.

/** Eligible rows start selected (selected_by_default). Conflict groups start unresolved. */
export function initialSelection(batch: ImportBatch): Selection {
  return { excluded: batch.rows.filter(r => r.status === 'ready' && !r.selected_by_default).map(r => r.row_id), choices: {} }
}

export function isSelected(selection: Selection, row: ImportRow): boolean {
  if (row.status === 'ready') return !selection.excluded.includes(row.row_id)
  if (row.status === 'choice_required' && row.conflict_group_id) return selection.choices[row.conflict_group_id] === row.row_id
  return false
}

export function toggleRow(selection: Selection, row: ImportRow): Selection {
  if (row.status !== 'ready') return selection
  const excluded = selection.excluded.includes(row.row_id)
    ? selection.excluded.filter(id => id !== row.row_id)
    : [...selection.excluded, row.row_id]
  return { ...selection, excluded }
}

/** `rowId` is the chosen candidate, or null to leave the whole group out. */
export function chooseInGroup(selection: Selection, groupId: string, rowId: string | null): Selection {
  return { ...selection, choices: { ...selection.choices, [groupId]: rowId } }
}

export const unresolvedGroupIds = (batch: ImportBatch, selection: Selection): string[] =>
  batch.conflict_groups.filter(g => !(g.group_id in selection.choices)).map(g => g.group_id)

export type Summary = {
  create: number
  /** Selected rows whose values were changed automatically. */
  changed: number
  duplicates: number
  conflicts: number
  invalid: number
  /** Unticked ready rows, and groups the user left out entirely. */
  excluded: number
  /** Candidates of a resolved group that the user did not pick. */
  notChosen: number
  /** Candidates of a group that still needs a decision. */
  undecided: number
}

/** Every input row is counted exactly once, so the parts always add up to row_count. */
export function summarize(batch: ImportBatch, selection: Selection): Summary {
  const s: Summary = { create: 0, changed: 0, duplicates: 0, conflicts: 0, invalid: 0, excluded: 0, notChosen: 0, undecided: 0 }
  for (const row of batch.rows) {
    switch (row.status) {
      case 'duplicate': s.duplicates++; break
      case 'conflict': s.conflicts++; break
      case 'invalid': s.invalid++; break
      case 'ready':
        if (isSelected(selection, row)) { s.create++; if (row.normalizations.length) s.changed++ } else s.excluded++
        break
      case 'choice_required': {
        const choice = row.conflict_group_id ? selection.choices[row.conflict_group_id] : undefined
        if (choice === undefined) s.undecided++
        else if (choice === null) s.excluded++
        else if (choice === row.row_id) { s.create++; if (row.normalizations.length) s.changed++ } else s.notChosen++
        break
      }
    }
  }
  return s
}

export const canConfirm = (batch: ImportBatch, selection: Selection): boolean =>
  batch.status === 'previewed' && unresolvedGroupIds(batch, selection).length === 0

/** Row and group IDs only. The server takes every value from its own stored preview. */
export function confirmRequest(batch: ImportBatch, selection: Selection): ConfirmRequest {
  const known = new Set(batch.rows.filter(r => r.status === 'ready').map(r => r.row_id))
  return {
    preview_version: batch.preview_version,
    excluded_row_ids: selection.excluded.filter(id => known.has(id)),
    group_choices: batch.conflict_groups.map(g => ({ group_id: g.group_id, row_id: selection.choices[g.group_id] ?? null })),
  }
}

/** Fields whose canonical values differ between the candidates of a conflict group. */
export function differingFields(rows: ImportRow[]): string[] {
  return IMPORT_FIELDS.filter(field => new Set(rows.map(r => r.values[field] ?? '')).size > 1)
}

export type Change = { field: string; label: string; original: string; canonical: string }

/** Dates shown to the user are day/month/year; stored preview values stay ISO. */
export function displayImportValue(field: string, value: string | null | undefined): string {
  const text = value ?? ''
  if (field !== 'work_start_date' && field !== 'work_end_date') return text
  const formatted = australianDateInput(text)
  try {
    parseAustralianDate(formatted)
    return formatted
  } catch {
    return text // Keep invalid input visible so it can be corrected.
  }
}

/** Fields where the file held something different from what would be created. */
/** "7.5", " 7.50 " and "7.500" are the same number; padding alone is not worth reporting. */
const decimalKey = (value: string) => {
  const text = value.trim()
  if (!/^\d+(?:\.\d*)?$/.test(text)) return null
  return text.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
}

export function changesOf(row: ImportRow): Change[] {
  return IMPORT_FIELDS.flatMap(field => {
    const original = row.original[field] ?? ''
    const canonical = row.values[field] ?? ''
    if (original === canonical) return []
    // Changing only the date's storage spelling does not change the user's date.
    if (displayImportValue(field, original) === displayImportValue(field, canonical)) return []
    // Only two-decimal padding ("10" → "10.00"): the value is unchanged, so leave it out
    // of the change list. "All values" still shows what the file held.
    const key = decimalKey(original)
    if (key !== null && key === decimalKey(canonical)) return []
    return [{ field, label: FIELD_LABELS[field], original, canonical }]
  })
}

/** A quick check before upload. The server stays the authority on everything else. */
export function checkFile(file: { name: string; size: number }): string | null {
  const name = file.name.toLowerCase()
  if (!name.endsWith('.csv') && !name.endsWith('.xlsx')) return 'Choose a .csv or .xlsx file. Legacy .xls and macro workbooks are not supported.'
  if (file.size === 0) return 'The file is empty.'
  if (file.size > MAX_FILE_BYTES) return 'The file is larger than 1 MiB. Split it into smaller files.'
  return null
}

export type RowOutcome = 'created' | 'duplicate' | 'conflict' | 'invalid' | 'excluded'

/** What happened to a row of a confirmed batch, from the batch alone (so it survives a refresh). */
export function outcomeOf(row: ImportRow): RowOutcome {
  if (row.case_id !== null) return 'created'
  if (row.status === 'duplicate' || row.status === 'conflict' || row.status === 'invalid') return row.status
  return 'excluded'
}

export function resultCounts(batch: ImportBatch): Record<RowOutcome, number> {
  const counts: Record<RowOutcome, number> = { created: 0, duplicate: 0, conflict: 0, invalid: 0, excluded: 0 }
  for (const row of batch.rows) counts[outcomeOf(row)]++
  return counts
}
