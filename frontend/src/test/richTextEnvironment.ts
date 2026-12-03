// jsdom does not perform layout; ProseMirror queries these methods when moving
// the caret. Browser E2E tests exercise real selection, layout and formatting.
if (typeof Range !== 'undefined') {
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect()
  if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
}
if (typeof document !== 'undefined' && !document.elementFromPoint) document.elementFromPoint = () => null
import type { UserEvent } from '@testing-library/user-event'


// user-event simulates contenteditable typing with per-character Range mutations;
// jsdom does not reproduce the browser selection/DOM-observer sequence ProseMirror
// needs. Paste dispatches its supported clipboard event and real editor transaction.
// Character-by-character typing, middle edits and Bold are covered in Playwright.
export async function pasteRichNote(user: UserEvent, editor: HTMLElement, text: string) {
  await user.click(editor)
  await user.paste(text)
}
