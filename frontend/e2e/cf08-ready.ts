import { expect, type Locator, type Page, type TestInfo } from '@playwright/test'

/** A screenshot is evidence only after the requested business content is loaded. */
export async function captureLoaded(page: Page, info: TestInfo, name: string, content: Locator) {
  await expect(content).toBeVisible()
  await expect(page.locator('[aria-busy="true"]:visible')).toHaveCount(0)
  await expect(page.locator('[role="status"]:visible').filter({ hasText: /^(Loading|Updating) / })).toHaveCount(0)
  await page.evaluate(async () => { await document.fonts.ready })
  const size = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }))
  expect(size.content).toBeLessThanOrEqual(size.viewport + 1)
  await info.attach(`${name}-loaded-${size.viewport}`, {
    body: await page.screenshot({ fullPage: true, path: info.outputPath(`${name}.png`), style: '.skip-link:not(:focus) { visibility: hidden; }' }), contentType: 'image/png',
  })
}
