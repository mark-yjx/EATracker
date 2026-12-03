import { fillNote } from './case-ui'
import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}

test('supervisor creates, validates, publishes pending checkpoint and retires an immutable rule', async ({ page }) => {
  await signIn(page, 'ci-e2e-supervisor')
  await expect(page.getByRole('heading', { name: 'EA rule management' })).toBeVisible()
  const version = `EA-BROWSER-${Date.now()}`
  await page.getByLabel('Version', { exact: true }).fill(version)
  await page.getByLabel('EA rate (per hour)', { exact: true }).fill('61.2500')
  await page.getByLabel('Effective from', { exact: true }).fill('2040-01-01')
  await page.getByLabel('Effective to', { exact: true }).fill('2040-12-31')
  await page.getByRole('combobox', { name: /^Business validation/ }).selectOption('confirmed')
  await page.getByLabel('Source reference', { exact: true }).fill('Synthetic browser test authority')
  await fillNote(page, 'Reason for change', 'Disposable browser regression')
  await page.getByRole('button', { name: 'Create draft revision', exact: true }).click()
  const row = page.getByRole('row').filter({ hasText: version })
  await expect(row).toContainText('Draft')
  await row.getByRole('button', { name: 'Validate', exact: true }).click()
  await page.getByRole('dialog', { name: `Validate ${version}`, exact: true }).getByRole('textbox', { name: 'Rule decision reason', exact: true }).fill('Synthetic browser lifecycle test')
  await page.getByRole('dialog', { name: `Validate ${version}`, exact: true }).getByRole('button', { name: 'Confirm decision', exact: true }).click()
  await expect(row).toContainText('Validated')
  await row.getByRole('button', { name: 'Publish', exact: true }).click()
  await page.getByRole('dialog', { name: `Publish ${version}`, exact: true }).getByRole('textbox', { name: 'Rule decision reason', exact: true }).fill('Synthetic browser lifecycle test')
  await page.getByRole('dialog', { name: `Publish ${version}`, exact: true }).getByRole('button', { name: 'Confirm decision', exact: true }).click()
  await expect(row).toContainText('Waiting for checkpoint')
  await page.reload()
  await expect(row).toContainText('Waiting for checkpoint')
  await row.getByRole('button', { name: 'Retire', exact: true }).click()
  await page.getByRole('dialog', { name: `Retire ${version}`, exact: true }).getByRole('textbox', { name: 'Rule decision reason', exact: true }).fill('Synthetic browser lifecycle test')
  await page.getByRole('dialog', { name: `Retire ${version}`, exact: true }).getByRole('button', { name: 'Confirm decision', exact: true }).click()
  await expect(row).toContainText('Retired')
  await row.getByRole('button', { name: 'History', exact: true }).click()
  const history = page.locator('.ea-history')
  await expect(history.getByRole('listitem')).toHaveCount(4)
  await expect(history).toContainText('Synthetic browser lifecycle test')
  await page.screenshot({ path: 'test-results/supervisor-lifecycle.png', fullPage: true })
})

for (const username of ['ci-e2e-ops', 'ci-e2e-admin']) {
  test(`${username} cannot access supervisor rule administration`, async ({ page }) => {
    await signIn(page, username)
    await expect(page.getByRole('link', { name: 'EA rules', exact: true })).toHaveCount(0)
    expect((await page.request.get('/api/supervisor/ea-rules')).status()).toBe(403)
    await page.goto('/?view=ea-rules')
    await expect(page.getByRole('heading', { name: 'EA rule management' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  })
}
