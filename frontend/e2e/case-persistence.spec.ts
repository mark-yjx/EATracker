import { expect, test } from '@playwright/test'

test('sign in, create a case, verify API persistence after reload, and sign out', async ({ page }) => {
  const subject = `Browser integration ${Date.now()}`
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()

  await page.getByRole('button', { name: 'New case', exact: true }).click()
  await page.getByLabel('Subject', { exact: false }).fill(subject)
  await page.getByLabel('Description', { exact: false }).fill('Disposable browser test data.')
  const created = page.waitForResponse(response =>
    response.url().endsWith('/api/cases') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: 'Create case', exact: true }).click()
  const response = await created
  expect(response.status()).toBe(201)
  const record = await response.json()
  expect(record.payment_id).toMatch(/^AEA-\d{4}-\d+$/)
  await expect(page.getByRole('heading', { name: 'Payment case created' })).toBeVisible()
  await page.getByRole('button', { name: 'Open case', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/cases/${record.id}$`))
  await expect(page.getByRole('heading', { name: subject, exact: true })).toBeVisible()

  // Reload reads the same case from the authenticated real API; also verify it directly.
  await page.reload()
  await expect(page).toHaveURL(new RegExp(`/cases/${record.id}$`))
  await expect(page.getByRole('heading', { name: subject, exact: true })).toBeVisible()
  const persisted = await page.request.get(`/api/cases/${record.id}`)
  expect(persisted.status()).toBe(200)
  expect((await persisted.json()).subject).toBe(subject)
  await page.screenshot({ path: 'test-results/session-restored.png', fullPage: true })

  await page.getByRole('link', { name: 'Back to workspace' }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  await page.getByRole('button', { name: 'CI browser account', exact: false }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  expect((await page.request.get('/api/me')).status()).toBe(401)
})
