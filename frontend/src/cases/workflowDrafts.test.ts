import assert from 'node:assert/strict'
import { test } from 'vitest'
import { blankWorkflow, clearWorkflowDrafts, loadWorkflowDraft, retainWorkflowDraftsForUser, saveWorkflowDraft } from './workflowDrafts.ts'

test('workflow recovery retains the original version and text only for its account and case', () => {
  clearWorkflowDrafts()
  const draft = { ...blankWorkflow(4), action: 'outcome' as const, source: 'HR ticket', note: 'Decision received' }
  saveWorkflowDraft('a', 12, draft)
  assert.deepEqual(loadWorkflowDraft('a', 12), draft)
  assert.equal(loadWorkflowDraft('b', 12), null)
  assert.equal(loadWorkflowDraft('a', 13), null)
  retainWorkflowDraftsForUser('b')
  assert.equal(loadWorkflowDraft('a', 12), null)
  saveWorkflowDraft('b', 12, draft)
  saveWorkflowDraft('b', 12, blankWorkflow(5))
  assert.equal(loadWorkflowDraft('b', 12), null)
  saveWorkflowDraft('b', 12, draft)
  clearWorkflowDrafts()
  assert.equal(loadWorkflowDraft('b', 12), null)
})

test('workflow recovery handles corrupt or invalid data gracefully', () => {
  const globalAny = globalThis as any;
  const originalSessionStorage = globalAny.sessionStorage;
  const mockStorage = new Map<string, string>();
  
  globalAny.sessionStorage = {
    getItem: (key: string) => mockStorage.get(key) ?? null,
    setItem: (key: string, value: string) => mockStorage.set(key, value),
    removeItem: (key: string) => mockStorage.delete(key)
  };

  const KEY = 'donut.workflow-drafts.v1';

  try {
    globalAny.sessionStorage.removeItem(KEY);
    assert.equal(loadWorkflowDraft('a', 1), null);
    globalAny.sessionStorage.setItem(KEY, JSON.stringify({ not: 'array' }));
    assert.equal(loadWorkflowDraft('a', 1), null);
    const invalidEntries = [
      null,
      { userId: 123, caseId: 1 }, 
      { userId: 'a', caseId: '1' }, 
      { userId: 'a', caseId: 1, draft: null }, 
      { userId: 'a', caseId: 1, draft: { action: 'invalid' } }, 
      { userId: 'a', caseId: 1, draft: { action: 'stage', version: '1' } }, 
      { userId: 'a', caseId: 1, draft: { action: 'stage', version: 1, stage: null } } 
    ];
    globalAny.sessionStorage.setItem(KEY, JSON.stringify(invalidEntries));
    assert.equal(loadWorkflowDraft('a', 1), null);
    globalAny.sessionStorage.setItem(KEY, 'invalid-json{');
    assert.equal(loadWorkflowDraft('a', 1), null);

  } finally {
    if (originalSessionStorage === undefined) {
      delete globalAny.sessionStorage;
    } else {
      globalAny.sessionStorage = originalSessionStorage;
    }
  }
});