import type { PaymentPreview } from '../api/paymentIntake.ts'
import type { PaymentSelection } from './paymentSelection.ts'

// Keeps the ticks and keep-separate decisions for one payment preview across a refresh. sessionStorage only. A decision
// belongs to the signed-in user and operations team that made it, so the key carries both next to the preview id, and
// the ids are checked against the preview on the way back in. Sign-out clears everything; a different user or team
// signing in drops what is not theirs. Session expiry keeps the same user's choices.

export type SelectionOwner = { userId: string; teamId: string | null }

const PREFIX = 'donut.payment.selection.'
const part = (value: string | null) => encodeURIComponent(value ?? '')
const ownerPrefix = (owner: SelectionOwner) => `${PREFIX}v2.${part(owner.userId)}.${part(owner.teamId)}.`
const key = (owner: SelectionOwner, id: string) => `${ownerPrefix(owner)}${part(id)}`

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>
const defaultStore = (): Store | undefined => {
  try { return typeof sessionStorage === 'undefined' ? undefined : sessionStorage } catch { return undefined }
}

export function savePaymentSelection(owner: SelectionOwner, id: string, selection: PaymentSelection, store: Store | undefined = defaultStore()): void {
  try { store?.setItem(key(owner, id), JSON.stringify(selection)) } catch { /* storage blocked: choices just reset on refresh */ }
}

export function clearPaymentSelection(owner: SelectionOwner, id: string, store: Store | undefined = defaultStore()): void {
  try { store?.removeItem(key(owner, id)) } catch { /* ignore */ }
}

function removeWhere(drop: (name: string) => boolean, store: Store | undefined) {
  try {
    if (!store) return
    const names: string[] = []
    for (let index = 0; index < store.length; index++) {
      const name = store.key(index)
      if (name?.startsWith(PREFIX) && drop(name)) names.push(name)
    }
    names.forEach(name => store.removeItem(name))
  } catch { /* ignore */ }
}

/** A deliberate sign-out leaves no payment decision behind, including entries from the earlier un-owned format. */
export function clearPaymentSelections(store: Store | undefined = defaultStore()): void {
  removeWhere(() => true, store)
}

/** After sign-in, keep only the decisions of this user and team. Entries without an owner are dropped. */
export function retainPaymentSelectionsForOwner(owner: SelectionOwner, store: Store | undefined = defaultStore()): void {
  const mine = ownerPrefix(owner)
  removeWhere(name => !name.startsWith(mine), store)
}

export function loadPaymentSelection(owner: SelectionOwner, batch: PaymentPreview, store: Store | undefined = defaultStore()): PaymentSelection | null {
  try {
    const raw = store?.getItem(key(owner, batch.id))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PaymentSelection> | null
    if (!parsed || !Array.isArray(parsed.selected) || !Array.isArray(parsed.keepSeparate)) return null
    const selectable = new Set(batch.rows.filter(row => row.selectable).map(row => row.row_id))
    const keepable = new Set(batch.rows.filter(row => row.selectable && row.requires_decision).map(row => row.row_id))
    const selected = parsed.selected.filter((id): id is string => typeof id === 'string' && selectable.has(id))
    const keepSeparate = parsed.keepSeparate.filter((id): id is string => typeof id === 'string' && keepable.has(id) && selected.includes(id))
    return { selected, keepSeparate }
  } catch { return null }
}
