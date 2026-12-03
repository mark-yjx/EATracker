import assert from 'node:assert/strict'
import { it } from 'vitest'
import { clearCommentDrafts, clearCommentDraft, loadCommentDraft, retainCommentDraftsForUser, saveCommentDraft, type CommentDraft } from './commentDrafts.ts'

function store() {
  const values = new Map<string, string>()
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) } }
}
const draft = (userId: string, caseId: number): CommentDraft => ({
  userId, caseId, body: 'Unsaved context', replacesCommentId: null, editCommentId: 8, editVersion: 2, editBody: 'Correction draft',
})

it('restores only this account and case, then clears comment text on sign-out', () => {
  const storage = store()
  saveCommentDraft(draft('alice', 1), storage)
  saveCommentDraft(draft('alice', 2), storage)
  retainCommentDraftsForUser('alice', storage)
  assert.deepEqual(loadCommentDraft('alice', 1, storage), draft('alice', 1))
  assert.deepEqual(loadCommentDraft('alice', 2, storage), draft('alice', 2))
  saveCommentDraft(draft('bob', 1), storage)
  assert.equal(loadCommentDraft('alice', 1, storage), null)
  retainCommentDraftsForUser('alice', storage)
  assert.equal(loadCommentDraft('bob', 1, storage), null)
  clearCommentDrafts(storage)
  assert.equal(loadCommentDraft('alice', 1, storage), null)
})

it('ignores malformed drafts instead of displaying text for another user', () => {
  const storage = store()
  storage.setItem('donut.case-comment-drafts.v1', JSON.stringify([{ ...draft('alice', 1), editVersion: -1 }]))
  assert.equal(loadCommentDraft('alice', 1, storage), null)
})

it('clears a single draft', () => {
  const storage = store();
  saveCommentDraft(draft('alice', 1), storage);
  
  clearCommentDraft('alice', 1, storage);
  
  assert.equal(loadCommentDraft('alice', 1, storage), null);
});

it('ignores malformed draft payloads', () => {
  const storage = store();

  storage.setItem('donut.case-comment-drafts.v1', 'not-json');
  assert.equal(loadCommentDraft('alice', 1, storage), null);

  storage.setItem('donut.case-comment-drafts.v1', JSON.stringify([{ invalid: 'data' }]));
  assert.equal(loadCommentDraft('alice', 1, storage), null);
});

it('falls back to memory when store.getItem throws', () => {

  const throwingStore = {
    getItem: () => { throw new Error('Simulated storage failure'); },
    setItem: () => {},
    removeItem: () => {},
  };

  saveCommentDraft(draft('alice', 1), undefined); 

  const result = loadCommentDraft('alice', 1, throwingStore);

  assert.deepEqual(result, draft('alice', 1));
});

it('covers edge cases for validation and storage failures', () => {
  const storage = store();

  storage.setItem('donut.case-comment-drafts.v1', JSON.stringify(["string"]));
  assert.equal(loadCommentDraft('alice', 1, storage), null);

  const invalidDraft = {
    userId: 'alice', caseId: 1, body: 'text', editBody: 'text',

  };
  storage.setItem('donut.case-comment-drafts.v1', JSON.stringify([invalidDraft]));
  assert.equal(loadCommentDraft('alice', 1, storage), null);

  saveCommentDraft(draft('alice', 1), storage);
  clearCommentDrafts(storage); 

  const throwingStore = {
    getItem: () => null,
    setItem: () => { throw new Error('Write fail'); },
    removeItem: () => { throw new Error('Remove fail'); }
  };
  saveCommentDraft(draft('alice', 1), throwingStore);
  clearCommentDrafts(throwingStore);
});

it('defaultStore handles sessionStorage throwing an error', () => {
  const globalAny = globalThis as any;
  const original = Object.getOwnPropertyDescriptor(globalAny, 'sessionStorage');

  Object.defineProperty(globalAny, 'sessionStorage', {
    get() { throw new Error('SecurityError'); },
    configurable: true
  });

  try {
    assert.equal(loadCommentDraft('alice', 1), null);
  } finally {
    if (original) Object.defineProperty(globalAny, 'sessionStorage', original);
    else delete globalAny.sessionStorage;
  }
});