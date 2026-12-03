import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { signInSynthetic } from './phase3-auth.ts'

test('synthetic login waits for a delayed real response and authenticates the requested viewer once', async ({ page }) => {
  let submissions = 0
  await page.route('**/api/auth/login', async route => {
    submissions++
    await new Promise(resolve => setTimeout(resolve, 750))
    await route.continue()
  })
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  expect(submissions).toBe(1)
  const me = await page.request.get('/api/me')
  expect(me.status()).toBe(200)
  expect((await me.json()).user.username).toBe('ci-e2e-ops')
})

test('synthetic login reports a failed HTTP response without retrying or leaking credentials', async ({ page }, info) => {
  let submissions = 0
  const password = 'Synthetic-diagnostic-only-never-log-this'
  await page.route('**/api/auth/login', route => {
    submissions++
    return route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Synthetic diagnostic outage' } } })
  })
  await expect(signInSynthetic(page, 'ci-e2e-ops', password)).rejects.toThrow(/Synthetic login returned HTTP 503/)
  expect(submissions).toBe(1)
  const diagnostic = info.attachments.find(item => item.name === 'phase3-auth-diagnostics')!
  const contents = diagnostic.body?.toString() ?? await readFile(diagnostic.path!, 'utf8')
  expect(contents).toContain('503')
  expect(contents).toContain('waiting for login response')
  expect(contents).not.toContain(password)
  expect(contents).not.toContain('csrf')
})
