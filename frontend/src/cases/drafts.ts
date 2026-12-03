import type { CaseRecord, OptionalField } from '../api/caseDetails.ts'
import { fields, type Draft } from './details.ts'

// Tab-local recovery only: no session cookies, credentials or automatic submissions.
const KEY = 'donut.case-detail-drafts.v1'
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type Baseline = Pick<CaseRecord, 'id' | 'version' | OptionalField>
export type DetailDraft = { userId: string; base: Baseline; values: Draft; reason: string }
let memory: DetailDraft[] = []
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}
function valid(value: unknown): value is DetailDraft {
  if (!value || typeof value !== 'object') return false
  const draft = value as DetailDraft
  return typeof draft.userId === 'string' && typeof draft.reason === 'string'
    && !!draft.base && Number.isSafeInteger(draft.base.id) && draft.base.id > 0
    && Number.isSafeInteger(draft.base.version) && draft.base.version > 0
    && !!draft.values && fields.every(({ key }) => typeof draft.values[key] === 'string'
      && (draft.base[key] === null || typeof draft.base[key] === 'string'))
}
function read(store: Store | undefined): DetailDraft[] {
  let raw: string | null | undefined
  try { raw = store?.getItem(KEY) } catch { return memory }
  if (!raw) return memory
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every(valid) ? parsed : []
  } catch { return [] }
}
function write(drafts: DetailDraft[], store: Store | undefined) {
  memory = drafts
  try {
    if (drafts.length) store?.setItem(KEY, JSON.stringify(drafts))
    else store?.removeItem(KEY)
  } catch { /* Memory still preserves same-tab reauthentication when storage is blocked. */ }
}
export function loadDetailDraft(userId: string, caseId: number, store = defaultStore()): DetailDraft | null {
  return read(store).find(draft => draft.userId === userId && draft.base.id === caseId) ?? null
}
export function saveDetailDraft(userId: string, base: CaseRecord, values: Draft, reason: string, store = defaultStore()): void {
  const baseline = Object.fromEntries(fields.map(({ key }) => [key, base[key]])) as Pick<CaseRecord, OptionalField>
  const draft: DetailDraft = { userId, base: { id: base.id, version: base.version, ...baseline }, values: { ...values }, reason }
  // Keep multiple cases for one user; never retain another user's drafts on account change.
  write([...read(store).filter(item => item.userId === userId && item.base.id !== base.id), draft], store)
}
export function clearDetailDraft(userId: string, caseId: number, store = defaultStore()): void {
  write(read(store).filter(item => item.userId !== userId || item.base.id !== caseId), store)
}
export function clearDetailDrafts(store = defaultStore()): void { write([], store) }
export function retainDetailDraftsForUser(userId: string, store = defaultStore()): void {
  write(read(store).filter(item => item.userId === userId), store)
}
