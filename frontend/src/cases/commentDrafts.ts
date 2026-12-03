// A comment draft survives a session expiry in this browser tab, but never a deliberate sign-out.
const KEY = 'donut.case-comment-drafts.v1'
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export type CommentDraft = {
  userId: string
  caseId: number
  body: string
  replacesCommentId: number | null
  editCommentId: number | null
  editVersion: number | null
  editBody: string
}
let memory: CommentDraft[] = []
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}
const validId = (value: unknown) => value === null || Number.isSafeInteger(value) && Number(value) > 0
function valid(value: unknown): value is CommentDraft {
  if (!value || typeof value !== 'object') return false
  const item = value as CommentDraft
  return typeof item.userId === 'string' && Number.isSafeInteger(item.caseId) && item.caseId > 0
    && typeof item.body === 'string' && typeof item.editBody === 'string'
    && validId(item.replacesCommentId) && validId(item.editCommentId) && validId(item.editVersion)
}
function read(store: Store | undefined): CommentDraft[] {
  let raw: string | null | undefined
  try { raw = store?.getItem(KEY) } catch { return memory }
  if (!raw) return memory
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every(valid) ? parsed : []
  } catch { return [] }
}
function write(drafts: CommentDraft[], store: Store | undefined) {
  memory = drafts
  try {
    if (drafts.length) store?.setItem(KEY, JSON.stringify(drafts))
    else store?.removeItem(KEY)
  } catch { /* Keep the same-tab fallback when storage is unavailable. */ }
}
export function loadCommentDraft(userId: string, caseId: number, store = defaultStore()): CommentDraft | null {
  return read(store).find(item => item.userId === userId && item.caseId === caseId) ?? null
}
export function saveCommentDraft(draft: CommentDraft, store = defaultStore()) {
  write([...read(store).filter(item => item.userId === draft.userId && item.caseId !== draft.caseId), draft], store)
}
export function clearCommentDraft(userId: string, caseId: number, store = defaultStore()) {
  write(read(store).filter(item => item.userId !== userId || item.caseId !== caseId), store)
}
export function clearCommentDrafts(store = defaultStore()) { write([], store) }
export function retainCommentDraftsForUser(userId: string, store = defaultStore()) {
  write(read(store).filter(item => item.userId === userId), store)
}
