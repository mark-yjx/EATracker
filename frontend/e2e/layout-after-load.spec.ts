import { expect, test } from '@playwright/test'
import { expectFits, waitForContent } from './page-ready.ts'

// The width check must run on loaded business content. Slow responses used to let it pass on the loading screen.
test('width checks wait for delayed Workspace and Case responses at 1280, 768 and 375', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const subject = `Layout after load ${Date.now()}`
  const created = await page.request.post('/api/cases', {
    headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': subject },
    data: { subject, description: 'Disposable delayed-response layout regression.' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const id = (await created.json()).id as number

  // Hold every case response for 1.5 s.
  await page.route(/\/api\/cases(\/|\?|$)/, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    await new Promise(resolve => setTimeout(resolve, 1500))
    return route.continue()
  })

  for (const size of [{ width: 1280, height: 800 }, { width: 768, height: 900 }, { width: 375, height: 800 }]) {
    await page.setViewportSize(size)

    await page.goto(`/?view=workspace&show=all&q=${encodeURIComponent(subject)}`)
    // The slow response is visible as a loading state; a measurement taken now would be meaningless.
    await expect(page.locator('.state-panel .spinner, .loading-line').first()).toBeVisible()
    await expectFits(page)
    await expect(page.locator('.loading-line, .state-panel .spinner')).toHaveCount(0)
    await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(1)

    await page.goto(`/cases/${id}`)
    await expect(page.locator('.loading-line, .state-panel .spinner').first()).toBeVisible()
    await waitForContent(page)
    await expect(page.getByRole('heading', { name: new RegExp(subject) }).first()).toBeVisible()
    await expectFits(page)
  }
})
