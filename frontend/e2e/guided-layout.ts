import { expect, type Page, type Locator } from '@playwright/test'

const ACTIONS = '.journey-submit,.case-form-actions,.heading-actions'

/** The control is visible, inside the viewport, not covered, and clear of the overlaid action bar. */
async function expectClear(control: Locator) {
  await expect(control).toBeVisible()
  // Viewport emulation can finish before Chrome repaints its hit-test tree.
  // Poll the actual geometry/occlusion, without scrolling the page for the test.
  await expect.poll(() => control.evaluate((el, actionsSelector) => {
    const r = el.getBoundingClientRect()
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
    const actions = [...(el.closest('.journey-current')?.querySelectorAll(actionsSelector) ?? [])].filter(node => (node as HTMLElement).checkVisibility())
    const footer = actions.at(-1)?.getBoundingClientRect()
    return {
      visibleBox: r.width > 0 && r.height > 0,
      inViewport: r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1,
      unobscured: !!top && (el.contains(top) || top.contains(el)),
      aboveActions: !footer || !!el.closest(actionsSelector) || r.bottom <= footer.top + 1,
    }
  }, ACTIONS), { message: 'The current input/action fits, is reachable and is clear of the action bar' }).toEqual({ visibleBox: true, inViewport: true, unobscured: true, aboveActions: true })
}

async function expectNoPageScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1)).toBe(true)
}

/** Every listed control is usable on the first screen, without scrolling. */
export async function inFirstScreen(page: Page, controls: Locator[]) {
  for (const control of controls) await expectClear(control)
  await expectNoPageScroll(page)
}

/**
 * Below 600 px of height the step, its money context and the form cannot all fit,
 * so the work area scrolls (amounts are never hidden to make room). Each control
 * is still reachable by scrolling that area, clear of the pinned action bar.
 */
export async function reachableInWorkArea(page: Page, controls: Locator[]) {
  for (const control of controls) {
    // Reach the control as a keyboard user would: focus scrolls it clear of the bar (scroll-margin).
    await control.evaluate((el, actionsSelector) => new Promise(done => { if (!el.closest(actionsSelector)) (el as HTMLElement).focus(); requestAnimationFrame(() => requestAnimationFrame(done)) }), ACTIONS)
    await expectClear(control)
  }
  await expectNoPageScroll(page)
}

export const fitsOrScrolls = (page: Page, controls: Locator[]) =>
  (page.viewportSize()?.height ?? 900) < 600 ? reachableInWorkArea(page, controls) : inFirstScreen(page, controls)
