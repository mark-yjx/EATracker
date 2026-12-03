import { openCasePanel, fillNote } from './case-ui.ts'
import { expect, test, type Page } from '@playwright/test'

test.use({ timezoneId: 'America/Los_Angeles' })

async function login(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-case-supervisor')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
}

test('Local deadline editing persists the same UTC instant from Los Angeles and refuses local DST gaps and folds', async ({ page }, info) => {
  await login(page)
  expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('America/Los_Angeles')
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(info.project.use.baseURL!).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': crypto.randomUUID() }
  const created = await page.request.post('/api/cases', { headers, data: { subject: `Sydney minute deadline ${Date.now()}`, description: 'Synthetic browser test; Sydney 23 October demo schedule.' } })
  expect(created.status(), await created.text()).toBe(201)
  const original = await created.json()
  await page.goto(`/cases/${original.id}`)
  // The journey keeps team follow-up under "Next action and owner".
  await openCasePanel(page, 'case-coordination')
  const task = page.getByRole('region', { name: 'Ownership and next action' })
  await task.getByRole('button', { name: 'Record next action', exact: true }).click()
  await fillNote(page, 'Action description', 'Review the synthetic agreement before the Sydney demo')
  await page.getByLabel('Action deadline').fill('2026-10-22T20:00')
  await page.getByLabel('Deadline source', { exact: true }).fill('Synthetic Sydney demo plan, 23 October at 14:00 AEDT')
  await expect(page.locator('.time-zone-notice:visible')).toHaveCount(1)
  await expect(page.locator('.time-zone-notice:visible')).toContainText('Times in Los Angeles')
  await page.getByRole('button', { name: 'Save next action', exact: true }).click()
  await expect(task.getByRole('button', { name: 'Edit next action', exact: true })).toBeVisible()
  await expect(task.locator('.task-deadline')).toContainText('22 Oct 2026, 20:00')
  const saved = await (await page.request.get(`/api/cases/${original.id}`)).json()
  expect(saved.current_action.deadline).toBe('2026-10-23T03:00:00Z')
  expect(saved.stage).toBe(original.stage)
  expect(saved.current_action.due_evaluation.timezone).toBe('Australia/Sydney')
  expect(saved.current_action.due_evaluation.evaluated_at).toMatch(/Z$/)

  await task.getByRole('button', { name: 'Edit next action', exact: true }).click()
  await expect(page.getByLabel('Action deadline')).toHaveValue('2026-10-22T20:00')
  const writes: string[] = []
  page.on('request', request => {
    if (['POST', 'PATCH', 'PUT'].includes(request.method()) && request.url().includes(`/api/cases/${original.id}/actions`)) writes.push(request.url())
  })
  for (const [minute, error] of [
    ['2026-03-08T02:30', 'That local time does not exist because daylight saving starts. Choose another time.'],
    ['2026-11-01T01:30', 'That local time occurs twice when daylight saving ends. Choose a time outside the repeated hour.'],
  ]) {
    await page.getByLabel('Action deadline').fill(minute)
    await page.getByRole('button', { name: 'Save next action', exact: true }).click()
    await expect(task.locator('#coordination-deadline-error')).toHaveText(error)
    await expect(page.getByLabel('Action deadline')).toHaveAttribute('aria-invalid', 'true')
    await expect(page.getByLabel('Action deadline')).toHaveAttribute('aria-describedby', /coordination-deadline-error/)
    expect(writes).toHaveLength(0)
    const unchanged = await (await page.request.get(`/api/cases/${original.id}`)).json()
    expect(unchanged.version).toBe(saved.version)
    expect(unchanged.current_action.deadline).toBe(saved.current_action.deadline)
    await expect(page.getByLabel('Action deadline')).toHaveValue(minute)
  }
  await task.getByRole('button', { name: 'Cancel', exact: true }).click()
  // The saved instant and rendered local wall time also survive a real reload.
  await page.reload()
  await openCasePanel(page, 'case-coordination')
  await task.getByRole('button', { name: 'Edit next action', exact: true }).click()
  await expect(page.getByLabel('Action deadline')).toHaveValue('2026-10-22T20:00')
  await task.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('link', { name: 'Reports', exact: true }).click()
  const stamp = page.locator('.data-freshness time')
  await expect(stamp).toBeVisible()
  expect(await stamp.getAttribute('datetime')).toMatch(/Z$/)
  await page.locator('.data-freshness summary').click()
  await expect(page.locator('.data-freshness')).toContainText(/\d{2}:\d{2}:\d{2}/)
  await expect(page.locator('.data-freshness')).not.toContainText(/Sydney|AEDT|AEST|UTC|GMT/)
  await expect(page.locator('.time-zone-notice:visible')).toHaveCount(1)
})
