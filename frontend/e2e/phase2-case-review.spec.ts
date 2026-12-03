import { chooseFilter } from './filter-controls.ts'
import { fillNote } from './case-ui'
import { test, expect, type Page } from '@playwright/test'
import { expectFits } from './page-ready.ts'

async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}
async function writeHeaders(page: Page) {
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  return { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }
}

test('Supervisor archives with a reason; retained detail is immutable and ordinary Operations loses access', async ({ page, browser }) => {
  await signIn(page, 'ci-e2e-case-supervisor')
  const headers = await writeHeaders(page)
  const created = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { subject: `Synthetic retained case ${Date.now()}`, description: 'MVP audit acceptance' } })
  expect(created.status()).toBe(201)
  const record = await created.json()
  const comment = await page.request.post(`/api/cases/${record.id}/comments`, { headers, data: { body: 'Retained audit note' } })
  expect(comment.status()).toBe(201)
  await page.goto(`/cases/${record.id}`)
  await page.getByRole('navigation', { name: 'Case status and tools', exact: true }).getByRole('button', { name: 'More Case actions', exact: true }).click()
  await page.locator('#journey-more-menu').getByRole('button', { name: 'Review and retention', exact: true }).click()
  await page.getByRole('button', { name: 'Mark as archived', exact: true }).click()
  await fillNote(page, 'Reason for archiving', 'Duplicate source — keep for audit')
  await page.getByRole('button', { name: 'Confirm Archived', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Case marked Archived' })).toBeVisible()
  await page.goto(`/cases/${record.id}`)
  await expect(page.getByLabel('Archived Case details')).toContainText(record.subject)
  await expect(page.getByLabel('Case availability')).toContainText('Duplicate source — keep for audit')
  await expect(page.getByLabel('Case comments')).toContainText('Retained audit note')
  await expect(page.getByRole('button', { name: /Edit details|Post comment|Mark as archived|Calculate from saved case|Correct|Withdraw/ })).toHaveCount(0)
  const retained = await page.request.get(`/api/cases/${record.id}`)
  expect((await retained.json()).stage).toBe('Requested')
  const replay = await page.request.post(`/api/cases/${record.id}/deprecate`, { headers, data: { expected_version: record.version, reason: 'retry' } })
  expect(await replay.json()).toEqual({ id: record.id, deprecated: true, archived: true })
  const events = await (await page.request.get(`/api/cases/${record.id}/history`)).json()
  expect(events.filter((event: { event_type: string }) => event.event_type === 'case.archived')).toHaveLength(1)
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const ordinary = await context.newPage()
    await signIn(ordinary, 'ci-e2e-ops')
    expect((await ordinary.request.get(`/api/cases/${record.id}`)).status()).toBe(404)
    expect((await ordinary.request.get('/api/cases/deprecated')).status()).toBe(403)
  } finally { await context.close() }
  await page.setViewportSize({ width: 390, height: 844 })
  await expectFits(page)
})

test('account administrator configures a referenced threshold through the real API', async ({ page }) => {
  await signIn(page, 'ci-e2e-admin')
  await page.goto('/?view=accounts')
  await page.getByRole('link', { name: 'Settings & Policies', exact: true }).click()
  const before = await (await page.request.get('/api/review-policy')).json()
  await page.getByRole('button', { name: 'Change Difference review', exact: true }).click()
  const panel = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
  await chooseFilter(panel, 'Amount basis', 'Actual Above EA payment amount')
  await panel.getByLabel('Currency', { exact: true }).fill('AUD')
  await chooseFilter(panel, 'Boundary', 'At or above (≥)')
  await panel.getByLabel('Decision reference', { exact: true }).fill('Synthetic MVP browser acceptance — not a live business policy')
  await panel.getByLabel('Threshold amount', { exact: true }).fill(before.threshold === '1000.00' ? '1001.00' : '1000.00')
  await fillNote(panel, 'Reason for change', 'Synthetic acceptance run')
  await panel.getByRole('button', { name: 'Check change', exact: true }).click()
  await panel.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' }).check()
  await panel.getByRole('button', { name: 'Confirm change', exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('Policy change recorded')
  const saved = await (await page.request.get('/api/review-policy')).json()
  expect(saved.version).toBe(before.version + 1)
  expect(saved.amount_basis).toBe('actual_payment_amount')
  expect(saved.currency).toBe('AUD')
  expect(saved.boundary).toBe('greater_than_or_equal')
  expect(saved.audit_reference).toBeTruthy()
  await page.reload()
  await expect(page.getByRole('article', { name: 'Difference review', exact: true })).toContainText(`AUD ${saved.threshold}`)
})
