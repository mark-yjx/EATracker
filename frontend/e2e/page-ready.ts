import { expect, type Page } from '@playwright/test'

const LOADING = '.loading-line, .mini-spinner, .spinner, [aria-busy="true"]'

/** Wait until the page shows business content, not its loading screen. */
export async function waitForContent(page: Page) {
  await expect(page.locator('#main-content :is(h1, h2)').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await expect(page.locator(LOADING)).toHaveCount(0)
}

/** Measure width only after the content has loaded, so a loading screen cannot pass the check. */
export async function expectFits(page: Page) {
  await waitForContent(page)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}
