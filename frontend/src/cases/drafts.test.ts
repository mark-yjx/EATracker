import assert from 'node:assert/strict'
import { beforeEach, test } from 'vitest'
import type { CaseRecord } from '../api/caseDetails.ts'
import { fields, toDraft } from './details.ts'
import { clearDetailDraft, clearDetailDrafts, loadDetailDraft, retainDetailDraftsForUser, saveDetailDraft } from './drafts.ts'

class Store {
  data = new Map<string, string>()
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) { this.data.set(key, value) }
  removeItem(key: string) { this.data.delete(key) }
}
const base = { id: 1, version: 3, ...Object.fromEntries(fields.map(({ key }) => [key, null])) } as CaseRecord
beforeEach(() => clearDetailDrafts())

test('detail recovery retains original nullable baseline/version, draft and financial reason', () => {
  const store = new Store()
  const draft = { ...toDraft(base), business_reference: 'unsaved', approved_hours: '0' }
  saveDetailDraft('user-a', base, draft, 'First fill', store)
  const recovered = loadDetailDraft('user-a', 1, store)!
  assert.equal(recovered.base.version, 3)
  assert.equal(recovered.base.business_reference, null)
  assert.deepEqual(recovered.values, draft)
  assert.equal(recovered.reason, 'First fill')
  assert.deepEqual(Object.keys(recovered.base).sort(), ['id', 'version', ...fields.map(field => field.key)].sort())
})
test('case scope, user change and deliberate sign-out cannot expose or resurrect another draft', () => {
  const store = new Store()
  saveDetailDraft('a', base, { ...toDraft(base), ps_code: 'one' }, '', store)
  saveDetailDraft('a', { ...base, id: 2 }, { ...toDraft(base), ps_code: 'two' }, '', store)
  assert.equal(loadDetailDraft('a', 2, store)?.values.ps_code, 'two')
  assert.equal(loadDetailDraft('b', 1, store), null)
  clearDetailDraft('a', 1, store)
  assert.equal(loadDetailDraft('a', 1, store), null)
  assert.ok(loadDetailDraft('a', 2, store))
  retainDetailDraftsForUser('b', store)
  retainDetailDraftsForUser('a', store)
  assert.equal(loadDetailDraft('a', 2, store), null)
  saveDetailDraft('a', base, toDraft(base), 'reason', store)
  clearDetailDrafts(store)
  assert.equal(loadDetailDraft('a', 1, store), null)
})
test('blocked storage falls back to memory for same-tab reauthentication', () => {
  const blocked = { getItem(): never { throw Error('blocked') }, setItem(): never { throw Error('blocked') }, removeItem(): never { throw Error('blocked') } }
  saveDetailDraft('a', base, { ...toDraft(base), ps_code: 'retained' }, 'reason', blocked)
  assert.equal(loadDetailDraft('a', 1, blocked)?.values.ps_code, 'retained')
  clearDetailDrafts(blocked)
  assert.equal(loadDetailDraft('a', 1, blocked), null)
})
test('corrupt storage and invalid baseline versions are not restored', () => {
  const store = new Store()
  store.setItem('donut.case-detail-drafts.v1', '{invalid')
  assert.equal(loadDetailDraft('a', 1, store), null)
  store.setItem('donut.case-detail-drafts.v1', JSON.stringify([{ userId: 'a', base: { ...base, version: -1 }, values: toDraft(base), reason: '' }]))
  assert.equal(loadDetailDraft('a', 1, store), null)
})

test('drafts validation covers all invalid data branches', () => {
  const store = new Store()
  store.setItem('donut.case-detail-drafts.v1', JSON.stringify([null]))
  assert.equal(loadDetailDraft('a', 1, store), null)
  store.setItem('donut.case-detail-drafts.v1', JSON.stringify(['not-an-object']))
  assert.equal(loadDetailDraft('a', 1, store), null)
  store.setItem('donut.case-detail-drafts.v1', JSON.stringify([{ userId: 'a', reason: '', values: toDraft(base) }]))
  assert.equal(loadDetailDraft('a', 1, store), null)

  store.setItem('donut.case-detail-drafts.v1', JSON.stringify([{ userId: 'a', reason: '', base: { ...base }, values: null }]))
  assert.equal(loadDetailDraft('a', 1, store), null)
  const badBase = { ...base, business_reference: 123 as any } 
  store.setItem('donut.case-detail-drafts.v1', JSON.stringify([{ userId: 'a', reason: '', base: badBase, values: toDraft(base) }]))
  assert.equal(loadDetailDraft('a', 1, store), null)
})