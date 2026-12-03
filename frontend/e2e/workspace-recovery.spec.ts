import { expect, test } from '@playwright/test'

test('statistics outage leaves real search, pagination and case navigation usable, then recovers', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const prefix = `Summary recovery ${Date.now()}`
  for (let index = 0; index < 21; index++) {
    const response = await page.request.post('/api/cases', {
      headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': `${prefix}-${index}` },
      data: { subject: `${prefix} ${index}`, description: 'Disposable statistics outage regression.' },
    })
    expect(response.status(), await response.text()).toBe(201)
  }
  let unavailable = true
  await page.route('**/api/cases/summary?*', route => unavailable
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Synthetic statistics outage.' } } })
    : route.continue())
  await page.getByRole('searchbox', { name: 'Search cases' }).fill(prefix)
  // The queue now supplies its own correctly scoped stage facets.
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('dialog', { name: 'Filters', exact: true }).getByRole('group', { name: 'Stage', exact: true }).getByRole('button', { name: /^Requested\s*21$/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(20)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(1)
  await expect(page.getByRole('navigation', { name: 'Case pages' })).toContainText(/21[–-]21 of 21/)
  unavailable = false
  await page.reload()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('dialog', { name: 'Filters', exact: true }).getByRole('group', { name: 'Stage', exact: true }).getByRole('button', { name: /^Requested\s*21$/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('navigation', { name: 'Case pages' })).toContainText('21–21 of 21')
  const link = page.locator('.wl-title').first()
  const href = await link.getAttribute('href')
  await link.click()
  await expect(page).toHaveURL(new RegExp(`${href}$`))
  await expect(page.getByRole('heading', { name: new RegExp(prefix) })).toBeVisible()
})
