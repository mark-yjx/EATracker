import type { ImportBatch, Selection } from '../api/imports.ts'

// Keeps the user's ticks and choices for one preview across a refresh. sessionStorage only, keyed by
// batch id, and checked against the batch on the way back in, so stale or foreign ids are dropped.

const key = (id: string) => `donut.import.selection.v1.${id}`

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}

export function saveSelection(id: string, selection: Selection, store: Store | undefined = defaultStore()): void {
  try { store?.setItem(key(id), JSON.stringify(selection)) } catch { /* storage blocked: choices just reset on refresh */ }
}

export function clearSelection(id: string, store: Store | undefined = defaultStore()): void {
  try { store?.removeItem(key(id)) } catch { /* ignore */ }
}

export function loadSelection(batch: ImportBatch, store: Store | undefined = defaultStore()): Selection | null {
  try {
    const raw = store?.getItem(key(batch.id))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Selection> | null
    if (!parsed || !Array.isArray(parsed.excluded) || typeof parsed.choices !== 'object' || parsed.choices === null) return null
    const ready = new Set(batch.rows.filter(r => r.status === 'ready').map(r => r.row_id))
    const excluded = parsed.excluded.filter((id): id is string => typeof id === 'string' && ready.has(id))
    const choices: Record<string, string | null> = {}
    for (const group of batch.conflict_groups) {
      const value = (parsed.choices as Record<string, unknown>)[group.group_id]
      if (value === null || (typeof value === 'string' && group.row_ids.includes(value))) choices[group.group_id] = value
    }
    return { excluded, choices }
  } catch { return null }
}
