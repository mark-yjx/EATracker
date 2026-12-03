import { expect, test } from '@playwright/test'
import { signIn } from './phase3-release-helpers.ts'
import { expectFits } from './page-ready.ts'

test.beforeEach(() => { process.env.PHASE3_USER ??= 'ci-e2e-ops'; process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only' })

for (const width of [2560, 1707, 1024, 390, 320]) test(`task navigation stays readable and keyboard accessible at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 960 })
  await signIn(page)
  await page.goto('/?view=workspace')
  const main = page.getByRole('navigation', { name: 'Main', exact: true })
  const mobile = width < 700
  const labels = ['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Settings & Policies']
  await expect(main.getByRole('link')).toHaveCount(mobile ? 3 : 6)
  for (const label of labels.slice(0, mobile ? 3 : 6)) await expect(main.getByRole('link', { name: label, exact: true })).toBeVisible()
  if (!mobile && width < 1100) {
    await expect(main.getByText('Cases', { exact: true })).toBeVisible()
    await expect(main.getByText('Upload', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Sign out', exact: true }).getByText('Sign out')).toBeVisible()
  }
  await main.getByRole('link', { name: 'Upload & compare', exact: true }).click()
  await expect(page.getByRole('navigation', { name: 'Import sources' })).toBeVisible()
  await expect(main.getByRole('link', { name: 'Upload & compare', exact: true })).toHaveAttribute('aria-current', 'page')
  await expectFits(page)
  if (mobile) {
    const trigger = page.getByRole('button', { name: 'More', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'More', exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog).toHaveCSS('opacity', '1')
    await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)')
    expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(true)
    const close = dialog.getByRole('button', { name: 'Close More', exact: true })
    const signOut = dialog.getByRole('button', { name: 'Sign out', exact: true })
    await expect(close).toBeFocused()
    await page.keyboard.press('Shift+Tab'); await expect(signOut).toBeFocused()
    await page.keyboard.press('Tab'); await expect(close).toBeFocused()
    await page.screenshot({ path: info.outputPath('more-navigation.png'), fullPage: true })
    await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(trigger).toBeFocused()
    await trigger.click()
    await dialog.getByRole('link', { name: 'Payroll calendar', exact: true }).click()
    await expect(page).toHaveURL(/view=payroll/)
    await expect(dialog).not.toBeVisible()
  }
  // Sidebar and More coexist in the DOM. Every description must identify its own copy.
  const ids = await page.locator('[id]').evaluateAll(elements => elements.map(element => element.id))
  expect(new Set(ids).size).toBe(ids.length)
  if (width >= 1100) {
    const descriptions = await main.locator('.rd-lbl small').evaluateAll(elements => elements.map(element => {
      const rgb = (value: string) => value.match(/[\d.]+/g)!.map(Number)
      const luminance = (color: number[]) => color.slice(0, 3).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0)
      let parent: Element | null = element, background = [255, 255, 255]
      while (parent) { const color = rgb(getComputedStyle(parent).backgroundColor); if (color.length === 3 || color[3] === 1) { background = color; break }; parent = parent.parentElement }
      const style = getComputedStyle(element), fg = luminance(rgb(style.color)), bg = luminance(background)
      return { text: element.textContent, ratio: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05), clipped: element.scrollWidth > element.clientWidth + 1 }
    }))
    await info.attach('navigation-contrast', { body: JSON.stringify(descriptions, null, 2), contentType: 'application/json' })
    for (const item of descriptions) { expect(item.ratio, item.text ?? '').toBeGreaterThanOrEqual(4.5); expect(item.clipped).toBe(false) }
  }
  await expectFits(page)
  await page.screenshot({ path: info.outputPath('task-navigation.png'), fullPage: true })
})
