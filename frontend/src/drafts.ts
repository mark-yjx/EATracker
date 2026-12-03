// Keeps an unsaved new-case form in this browser tab so an expired session does not lose it
// (docs/auth-api.md: "keep the unsaved Case draft locally"). sessionStorage only: it is cleared
// when the tab closes, and it is removed on a deliberate sign-out. The draft belongs to one user
// and is never offered to a different account. It holds form text and the submission ID, no credentials.

import { emptyCaseForm, type CaseFormValues } from './validation.ts'

const KEY = 'donut.case-draft.v1'

export type CaseDraft = { userId: string; values: CaseFormValues; submissionId: string }

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}

const isDraft = (value: unknown): value is CaseDraft => {
  if (!value || typeof value !== 'object') return false
  const d = value as Record<string, unknown>
  if (typeof d.userId !== 'string' || typeof d.submissionId !== 'string') return false
  const v = d.values as Record<string, unknown> | undefined
  return !!v && Object.keys(emptyCaseForm).every(k => typeof v[k] === 'string')
}

export function loadDraft(userId: string, store: Store | undefined = defaultStore()): CaseDraft | null {
  try {
    const raw = store?.getItem(KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isDraft(parsed) && parsed.userId === userId ? parsed : null
  } catch { return null }
}

export function saveDraft(draft: CaseDraft, store: Store | undefined = defaultStore()): void {
  try { store?.setItem(KEY, JSON.stringify(draft)) } catch { /* storage full or blocked: the form still works */ }
}

export function clearDraft(store: Store | undefined = defaultStore()): void {
  try { store?.removeItem(KEY) } catch { /* ignore */ }
}

/** A draft worth restoring has at least one non-empty field. */
export const hasContent = (values: CaseFormValues) => Object.values(values).some(v => v.trim() !== '')
