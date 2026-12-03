import assert from 'node:assert/strict'
import { test } from 'vitest'
import { navigateToCase, workspaceReturnPath } from './routes.ts'

test('history return preserves filters but cannot redirect outside Workspace', () => {
  const path = '/?view=workspace&history=completed&q=synthetic&paid_from=2026-10-01&paid_to=2026-10-29&offset=20'
  assert.equal(workspaceReturnPath(`?return=${encodeURIComponent(path)}`), path)
  for (const target of ['https://other.invalid', '//other.invalid', '/cases/1', '/?view=accounts']) {
    assert.equal(workspaceReturnPath(`?return=${encodeURIComponent(target)}`), '/?view=workspace')
  }
  assert.equal(workspaceReturnPath('?return=%2F%3Fview%3Dworkspace%26unknown%3Dvalue'), '/?view=workspace')
})

test('the payment source queue return keeps its view and page', () => {
  const path = '/?view=workspace&queue=sources&source_view=all&offset=20'
  assert.equal(workspaceReturnPath(`?return=${encodeURIComponent(path)}`), path)
})

test('navigateToCase pushes state and dispatches event', () => {
  const globalAny = globalThis as any;
  const originalWindow = globalAny.window;
  
  let pushed = false;
  let dispatched = false;

  globalAny.window = {
    history: { pushState: () => { pushed = true; } },
    dispatchEvent: () => { dispatched = true; }
  };

  try {
    navigateToCase(123);
    assert.equal(pushed, true);
    assert.equal(dispatched, true);
  } finally {
    if (originalWindow === undefined) delete globalAny.window;
    else globalAny.window = originalWindow;
  }
});
