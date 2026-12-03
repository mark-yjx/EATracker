import { ApiError, request } from './http.ts'
import type { CaseRecord } from './caseDetails.ts'

export type WorkspaceFilters = { q: string; stage: string; owner: string; blocked: string }
export const emptyFilters: WorkspaceFilters = { q: '', stage: '', owner: '', blocked: '' }
export type CaseList = { items: CaseRecord[]; total: number; limit: number; offset: number }
/** Archive and late-payment facts (Phase 3). Absent while the server only sends the Phase 2 fields. */
export type ArchiveFields = {
  archived?: boolean
  archived_at?: string | null
  archived_by_display_name?: string | null
  archive_reason?: string | null
  owner_needs_assignment?: boolean
  late_payment?: { state: string; elapsed_days: number | null; expected_payment_date: string | null } | null
}
export type ArchivedCaseList = Omit<CaseList, 'items'> & { items: (CaseRecord & ArchiveFields)[] }
export type CaseSummary = { total: number; stage_counts: Record<string, number>; blocked_count: number }
export type CaseOwner = { user_id: string; display_name: string | null; active: boolean }

export function workspaceQuery(filters: WorkspaceFilters): URLSearchParams {
  const query = new URLSearchParams()
  if (filters.q.trim()) query.set('q', filters.q.trim())
  if (filters.stage) query.set('stage', filters.stage)
  if (filters.owner) query.set('owner_user_id', filters.owner)
  if (filters.blocked) query.set('blocked', filters.blocked)
  return query
}

export async function loadWorkspace(filters: WorkspaceFilters, offset: number, signal: AbortSignal) {
  const query = workspaceQuery(filters)
  const [list, statistics, owners] = await Promise.all([
    request<CaseList>('GET', `/api/cases?${query}&limit=20&offset=${offset}`, { signal }),
    request<CaseSummary>('GET', `/api/cases/summary?${query}`, { signal }).then(
      summary => ({ summary, summaryError: '' }),
      cause => {
        if (signal.aborted || cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) throw cause
        return { summary: null, summaryError: cause instanceof Error ? cause.message : 'Statistics could not be loaded.' }
      },
    ),
    request<CaseOwner[]>('GET', '/api/cases/owners', { signal }),
  ])
  return { list, ...statistics, owners }
}
