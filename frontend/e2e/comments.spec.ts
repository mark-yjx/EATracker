import { expect, test } from '@playwright/test'

test('real API comments: author correction, conflict, withdrawal, replacement, and shared reading', async ({ page }) => {
  test.setTimeout(90_000)
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }
  const created = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': `comments-${Date.now()}` }, data: { subject: 'Comment collaboration test', description: 'Synthetic case for browser integration.' } })
  expect(created.status()).toBe(201)
  const record = await created.json()
  await page.goto(`/cases/${record.id}#case-comments`)
  const comments = page.getByRole('region', { name: 'Case comments' })
  // Comments share the case page; the address jumps straight to them.
  await expect(comments).toBeInViewport()
  await expect(page.getByRole('complementary', { name: 'Comments', exact: true })).toBeVisible()
  const composer = comments.getByRole('textbox', { name: 'Comment', exact: true })
  // The composer sits at the end of the timeline; only posted comments count as entries.
  const entries = comments.locator('.comment-entry:not(.is-composer)')
  await composer.fill('<b>Timesheet received</b> from HR')
  const posted = page.waitForResponse(response => response.url().endsWith(`/cases/${record.id}/comments`) && response.request().method() === 'POST')
  await comments.getByRole('button', { name: 'Post comment' }).click()
  const newComment = await (await posted).json()
  const entry = entries.first()
  await expect(entry.locator('.comment-body')).toHaveText('<b>Timesheet received</b> from HR')
  await expect(entry.locator('.comment-body b')).toHaveCount(0)
  await expect(entry).toContainText('CI browser account (you)')

  await entry.getByRole('button', { name: 'Correct' }).click()
  await entry.getByRole('textbox', { name: 'Correct your comment' }).fill('Timesheet received from Salaries')
  const external = await page.request.patch(`/api/cases/${record.id}/comments/${newComment.id}`, { headers, data: { expected_version: 1, body: 'Timesheet received from Payroll' } })
  expect(external.status()).toBe(200)
  await entry.getByRole('button', { name: 'Save correction' }).click()
  await expect(entry).toContainText('A newer version was saved')
  await expect(entry.getByRole('textbox', { name: 'Correct your comment' })).toHaveValue('Timesheet received from Salaries')
  await entry.getByRole('button', { name: 'Use latest version and keep my draft' }).click()
  await entry.getByRole('button', { name: 'Save correction' }).click()
  await expect(entry.locator('.comment-body')).toHaveText('Timesheet received from Salaries')
  await entry.getByRole('button', { name: 'View versions' }).click()
  await expect(entry.getByLabel('Versions of comment by CI browser account')).toContainText('<b>Timesheet received</b> from HR')
  await expect(entry.getByLabel('Versions of comment by CI browser account')).toContainText('Timesheet received from Payroll')

  await entry.getByRole('button', { name: 'Withdraw', exact: true }).click()
  await entry.getByRole('button', { name: 'Confirm withdraw' }).click()
  await expect(entry).toContainText('Comment withdrawn by author')
  await entry.getByRole('button', { name: 'Write replacement' }).click()
  await composer.fill('Corrected: received from Salaries')
  const replacementPosted = page.waitForResponse(response => response.url().endsWith(`/cases/${record.id}/comments`) && response.request().method() === 'POST')
  await comments.getByRole('button', { name: 'Post replacement' }).click()
  const replacementRecord = await (await replacementPosted).json()
  await expect(entries).toHaveCount(2)
  const replacement = entries.last()
  await expect(replacement).toContainText('Replacement for a withdrawn comment')
  await replacement.getByRole('button', { name: 'Add reaction', exact: true }).click()
  await replacement.getByRole('group', { name: 'Pick a reaction' }).getByRole('button', { name: 'Thumbs up', exact: true }).click()
  await expect(replacement.getByRole('button', { name: 'Thumbs up: 1, including you', exact: true })).toHaveAttribute('aria-pressed', 'true')

  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-target')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  const secondLogin = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/login' && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const loginResponse = await secondLogin
  expect(loginResponse.status()).toBe(200)
  expect((await loginResponse.json()).user.username).toBe('ci-e2e-target')
  // Wait for identity adoption as well as the HTTP response: navigating sooner
  // can cancel login or race the account-switch reset back to the root URL.
  await expect(page.getByRole('button', { name: /^Account: CI status demonstration,/ })).toBeVisible()
  const currentIdentity = await page.request.get('/api/me')
  expect(currentIdentity.status()).toBe(200)
  expect((await currentIdentity.json()).user.username).toBe('ci-e2e-target')
  await page.goto(`/cases/${record.id}#case-comments`)
  await expect(comments).toContainText('Corrected: received from Salaries')
  await expect(comments.getByRole('button', { name: 'Correct', exact: true })).toHaveCount(0)
  await expect(comments.getByRole('button', { name: 'Withdraw', exact: true })).toHaveCount(0)
  // Hidden controls are not an authorization boundary. Check the real API with
  // the second user's CSRF proof, then verify the shared record is unchanged.
  const colleagueCsrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  for (const change of [{ body: 'Unauthorized colleague correction' }, { withdrawn: true }]) {
    const denied = await page.request.patch(`/api/cases/${record.id}/comments/${replacementRecord.id}`, {
      headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': colleagueCsrf },
      data: { expected_version: replacementRecord.version, ...change },
    })
    expect(denied.status()).toBe(403)
    expect((await denied.json()).error.code).toBe('COMMENT_NOT_AUTHOR')
  }
  const sharedRead = await page.request.get(`/api/cases/${record.id}/comments`)
  expect(sharedRead.status()).toBe(200)
  const retained = (await sharedRead.json()).items.find((item: { id: number }) => item.id === replacementRecord.id)
  expect(retained.body).toBe('Corrected: received from Salaries')
  expect(retained.is_withdrawn).toBe(false)
  // A colleague sees the reaction as someone else's and can add their own.
  const shared = entries.last()
  await expect(shared.getByRole('button', { name: 'Thumbs up: 1', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await shared.getByRole('button', { name: 'Thumbs up: 1', exact: true }).click()
  await expect(shared.getByRole('button', { name: 'Thumbs up: 2, including you', exact: true })).toHaveAttribute('aria-pressed', 'true')
})
