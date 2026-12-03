import { test, expect } from '@playwright/test'

const accounts = [
  { label: 'Demo Supervisor', username: 'synthetic-supervisor', password: 'synthetic-supervisor-only' },
  { label: 'Demo Operations', username: 'synthetic-operations', password: 'synthetic-operations-only' },
]

test('demo roles prefill without signing in and failed credentials stay cleared', async ({ page }) => {
  let submissions = 0
  await page.route('**/api/me', route => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }))
  await page.route('**/demo-access.json', route => route.fulfill({ json: { accounts } }))
  await page.route('**/api/auth/login', route => {
    submissions++
    expect(route.request().postDataJSON()).toEqual({ username: accounts[1].username, password: accounts[1].password })
    return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } })
  })
  await page.goto('/')
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(accounts[0].username)
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(accounts[0].password)
  expect(submissions).toBe(0)
  await page.getByLabel('Demo account', { exact: true }).selectOption(accounts[1].username)
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue(accounts[1].username)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
  await page.getByRole('button', { name: 'Fill demo details again' }).click()
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue(accounts[1].password)
  await page.getByLabel('Demo account', { exact: true }).selectOption('')
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('')
  expect(submissions).toBe(1)
})

test('late demo configuration preserves credentials already entered by the user', async ({ page }) => {
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/me', route => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED' } } }))
  await page.route('**/demo-access.json', async route => { await pending; await route.fulfill({ json: { accounts } }) })
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('manually-entered')
  await page.getByLabel('Password', { exact: true }).fill('manual-synthetic-only')
  release()
  await expect(page.getByLabel('Demo account', { exact: true })).toBeVisible()
  await expect(page.getByLabel('Username', { exact: true })).toHaveValue('manually-entered')
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('manual-synthetic-only')
})
