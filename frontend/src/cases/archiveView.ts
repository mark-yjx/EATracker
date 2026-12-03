import type { CaseRecord } from '../api/caseDetails.ts'
import type { ArchiveFields } from '../api/workspace.ts'

export type HistoryMode = 'completed' | 'archived'

/** `history=deprecated` is the Phase 2 address of the same retained list; old links keep working. */
export function historyMode(raw: string | null): HistoryMode | null {
  if (raw === 'completed') return 'completed'
  if (raw === 'archived' || raw === 'deprecated') return 'archived'
  return null
}

export type ArchiveFacts = { at: string | null; by: string | null; reason: string | null; needsAssignment: boolean; late: string | null }

/** Archive facts for one retained row: the Phase 3 names first, the Phase 2 names while the server still sends only those. */
export function archiveFacts(record: CaseRecord & ArchiveFields): ArchiveFacts {
  const late = record.late_payment
  const days = late?.elapsed_days ?? null
  return {
    at: record.archived_at ?? record.deprecated_at ?? null,
    by: record.archived_by_display_name ?? record.deprecated_by_display_name ?? null,
    reason: record.archive_reason ?? record.deprecation_reason ?? null,
    needsAssignment: record.owner_needs_assignment === true,
    late: late?.state === 'late' && days !== null ? `Payment is ${days} ${days === 1 ? 'day' : 'days'} past the expected date` : late?.state === 'paid_late' ? 'Paid after the expected date' : null,
  }
}
