import { expect, test, type Page } from '@playwright/test'

async function login(page: Page, username = 'ci-e2e-ops') {
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}
async function fixture(page: Page) {
  await page.goto('/'); await login(page)
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const response = await page.request.post('/api/cases', { headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': `comments-${Date.now()}` }, data: { subject: 'Comment integration', description: 'Disposable comment fixture.' } })
  expect(response.status()).toBe(201)
  const record = await response.json()
  await page.goto(`/cases/${record.id}#case-comments`)
  await expect(page.getByText('No comments yet.', { exact: true })).toBeVisible()
  return record
}

test('real comments persist as plain text and are readable by a teammate', async ({ page, browser }) => {
  const record = await fixture(page)
  const text = 'Review complete.\n<script>window.commentInjected = true</script>'
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(text)
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Comment added.' })).toBeVisible()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveText(text.replaceAll('\n', ''))
  await expect(page.locator('.comment-heading')).toContainText('CI browser account')
  await expect(page.locator('.comment-body br')).toHaveCount(1)
  expect(await page.evaluate(() => 'commentInjected' in window)).toBe(false)
  await page.reload()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveText(text.replaceAll('\n', ''))
  const context = await browser.newContext()
  try {
    const colleague = await context.newPage()
    await colleague.goto(`${new URL(page.url()).origin}/cases/${record.id}#case-comments`)
    await login(colleague, 'ci-e2e-target')
    await expect(colleague.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveText(text.replaceAll('\n', ''))
  } finally { await context.close() }
  expect((await (await page.request.get(`/api/cases/${record.id}`)).json()).version).toBe(record.version)
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  for (let index = 0; index < 30; index++) {
    expect((await page.request.post(`/api/cases/${record.id}/comments`, { headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }, data: { body: `Additional comment ${index}` } })).status()).toBe(201)
  }
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveCount(25)
  await page.getByRole('button', { name: 'Show 6 earlier comments' }).click()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveCount(31)
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body').first()).toHaveText(text.replaceAll('\n', ''))
})

test('read, validation and access errors preserve the comment draft; expiry restores it for explicit submission', async ({ page }) => {
  const record = await fixture(page)
  const path = `**/api/cases/${record.id}/comments*`
  let status = 503
  await page.route(path, route => route.request().method() === 'GET' && status === 503
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Synthetic read outage' } } })
    : route.request().method() === 'POST'
      ? route.fulfill({ status, json: { error: { code: status === 401 ? 'UNAUTHENTICATED' : 'REJECTED', message: 'Synthetic write rejection', fields: status === 422 ? { body: 'Review the comment text.' } : undefined } } }) : route.continue())
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Retained recovery comment')
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Synthetic read outage')
  status = 422
  await page.getByRole('button', { name: 'Retry comments' }).click()
  await expect(page.getByRole('button', { name: 'Retry comments' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveAttribute('aria-invalid', 'true')
  status = 403
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('administrator')
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue('Retained recovery comment')
  status = 401
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your session ended', exact: true })).toBeVisible()
  await page.unroute(path)
  await login(page)
  await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveValue('Retained recovery comment')
  await expect(page.getByRole('button', { name: 'Post comment', exact: true })).toBeDisabled()
  // The restored page loads current comments first; submitting still requires explicit review.
  await page.getByRole('button', { name: 'I reviewed the comments — keep my draft' }).click()
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveText('Retained recovery comment')
})

test('lost comment acknowledgement requires reading and review without a duplicate POST', async ({ page }) => {
  const record = await fixture(page)
  let posts = 0
  await page.route(`**/api/cases/${record.id}/comments`, async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    posts++
    expect((await route.fetch()).status()).toBe(201)
    await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Synthetic lost acknowledgement' } } })
  })
  await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Saved once')
  await page.getByRole('button', { name: 'Post comment', exact: true }).click()
  await page.getByRole('button', { name: 'Check latest comments', exact: true }).click()
  await expect(page.locator('.comment-entry:not(.is-composer) .comment-body')).toHaveText('Saved once')
  await expect(page.getByRole('button', { name: 'Post comment', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Discard comment draft' }).click()
  expect(posts).toBe(1)
  expect((await (await page.request.get(`/api/cases/${record.id}/comments`)).json()).total).toBe(1)
})
