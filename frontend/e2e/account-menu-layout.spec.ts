import { expect, test } from '@playwright/test'
import { signIn } from './phase3-release-helpers.ts'

test.beforeEach(() => { process.env.PHASE3_USER ??= 'ci-e2e-ops'; process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only' })

// 13 Nov 2026: the sidebar scrolled, which also clipped the account menu sideways.
// Full sidebar (1440) and compact labelled sidebar (1024) must show the whole menu, Sign out included.
for (const width of [1440, 1024]) test(`account menu is not cut off by the sidebar at ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await signIn(page)
  await page.goto('/?view=workspace')
  await page.locator('.rd-side').getByRole('button', { name: /^Account:/ }).click()
  const menu = page.locator('.rd-side .user-menu')
  await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
  const visible = await menu.evaluate(element => {
    const box = element.getBoundingClientRect()
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
      const clip = parent.getBoundingClientRect()
      if (box.left < clip.left - 1 || box.right > clip.right + 1 || box.top < clip.top - 1 || box.bottom > clip.bottom + 1) return false
    }
    return box.right <= innerWidth && box.left >= 0
  })
  expect(visible).toBe(true)
  // The menu's text is not truncated by its own box either.
  for (const text of await menu.locator('strong, small, .user-menu-item').all()) {
    expect(await text.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  }
})

for (const scenario of [
  { account: 'ci-e2e-admin', route: 'accounts', target: /^View account details for/, role: 'button' as const },
  { account: 'ci-e2e-case-supervisor', route: 'payroll', target: /^Reminder rules$/, role: 'tab' as const },
]) test(`mobile navigation leaves ${scenario.route} actions reachable at 320px`, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await signIn(page, scenario.account)
  await page.goto('/?view=' + scenario.route)
  const action = page.getByRole(scenario.role, { name: scenario.target }).first()
  await action.scrollIntoViewIfNeeded()
  const scrollArea = await page.locator('.live-main').boundingBox()
  const tabs = await page.getByRole('navigation', { name: 'Main', exact: true }).boundingBox()
  expect(scrollArea!.y + scrollArea!.height).toBeLessThanOrEqual(tabs!.y + 1)
  expect(await action.evaluate(el => {
    const box = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
  })).toBe(true)
  await action.click()
  if (scenario.route === 'accounts') await expect(page.getByRole('dialog')).toBeVisible()
  else await expect(action).toHaveAttribute('aria-selected', 'true')
})
