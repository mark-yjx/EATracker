import { openCasePanel, fillNote } from './case-ui.ts'
import { expect, test, type Page } from '@playwright/test'

async function login(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-case-supervisor')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
}

test('Payroll validation identifies the field and preserves an editable draft across server rejection', async ({ page }) => {
  await login(page)
  await page.goto('/?view=payroll')
  await page.getByRole('button', { name: 'Add payroll cycle', exact: true }).click()
  const form = page.getByRole('form', { name: 'Payroll cycle', exact: true })
  const input = (label: string) => ['Calendar source', 'Configuration change reason'].includes(label) ? page.locator(`textarea[aria-label=${JSON.stringify(label)}]`) : form.getByLabel(label, { exact: true })
  await input('Cycle label').fill('Synthetic recovery draft')
  await input('Period start').fill('2026-10-01')
  await input('Period end').fill('2026-10-14')
  await input('Payroll cutoff').fill('2026-10-23T14:30')
  await input('Pay date').fill('2026-10-01')
  await fillNote(form, 'Calendar source', 'Synthetic calendar')
  await fillNote(form, 'Configuration change reason', 'Regression draft retained')
  let writes = 0
  await page.route('**/api/payroll/cycles/*', async route => {
    if (route.request().method() !== 'PUT') return route.continue()
    writes++
    return route.fulfill({ status: 422, json: { error: { code: 'VALIDATION_ERROR', message: 'Check the calendar source.', fields: { 'body.source': 'Include the approved calendar reference.' } } } })
  })
  await page.getByRole('dialog', { name: 'Add payroll cycle', exact: true }).getByRole('button', { name: 'Save cycle', exact: true }).click()
  await expect(input('Pay date')).toHaveAttribute('aria-invalid', 'true')
  await expect(input('Pay date')).toHaveAccessibleDescription(/cutoff.*Sydney calendar date/)
  expect(writes).toBe(0)
  await input('Pay date').fill('2026-10-25')
  await page.getByRole('dialog', { name: 'Add payroll cycle', exact: true }).getByRole('button', { name: 'Save cycle', exact: true }).click()
  await expect(input('Calendar source')).toHaveAttribute('aria-invalid', 'true')
  await expect(input('Calendar source')).toHaveAccessibleDescription('Include the approved calendar reference.')
  await expect(input('Cycle label')).toHaveValue('Synthetic recovery draft')
  await expect(form.locator('[data-note-label="Calendar source"] button')).toBeEnabled()
  await expect(page.getByRole('dialog', { name: 'Add payroll cycle', exact: true }).getByRole('button', { name: 'Save cycle', exact: true })).toBeEnabled()
  await fillNote(form, 'Calendar source', 'Corrected approved calendar reference')
  await expect(input('Calendar source')).not.toHaveAttribute('aria-invalid', 'true')
  expect(writes).toBe(1)
})

test('an uncertain Next action can be reviewed without losing the draft or silently resubmitting', async ({ page }) => {
  await login(page)
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const response = await page.request.post('/api/cases', { headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': crypto.randomUUID() }, data: { subject: `Uncertain next action ${Date.now()}`, description: 'Synthetic browser recovery verification' } })
  expect(response.status(), await response.text()).toBe(201)
  const record = await response.json()
  await page.goto(`/cases/${record.id}`)
  await openCasePanel(page, 'case-coordination')
  await page.getByRole('button', { name: 'Record next action', exact: true }).click()
  const form = page.getByRole('form', { name: 'Next action', exact: true })
  const description = page.locator('textarea[aria-label="Action description"]')
  await fillNote(form, 'Action description', 'Keep this action while reviewing the saved state')
  let writes = 0
  await page.route(`**/api/cases/${record.id}/actions`, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    writes++
    return writes === 1 ? route.abort('failed') : route.continue()
  })
  await form.getByRole('button', { name: 'Save next action' }).click()
  await expect(description).toBeDisabled()
  await form.getByRole('button', { name: 'Review latest Case' }).click()
  await expect(form.getByRole('region', { name: 'Review saved state and draft' })).toBeVisible()
  await expect(description).toHaveValue('Keep this action while reviewing the saved state')
  expect(writes).toBe(1)
  await form.getByRole('button', { name: 'Keep draft and continue editing' }).click()
  await expect(description).toBeEditable()
  expect(writes).toBe(1)
  await form.getByRole('button', { name: 'Save next action' }).click()
  await expect(form).toHaveCount(0)
  expect(writes).toBe(2)
  const actions = await (await page.request.get(`/api/cases/${record.id}/actions`)).json()
  expect(actions).toHaveLength(1)
  expect(actions[0].description).toBe('Keep this action while reviewing the saved state')
})

test('a failed Insights refresh retains the selected chart while a failed new scope cannot reuse old data', async ({ page }) => {
  await login(page)
  await page.goto('/?view=insights')
  await expect(page.getByLabel('Team workload totals')).toBeVisible()
  const days = page.locator('.activity-trend-day[aria-pressed="true"]')
  const selected = await days.getAttribute('data-date')
  let fail = true
  await page.route('**/api/cases/insights?**', route => fail ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Synthetic read failure' } } }) : route.continue())
  await page.getByRole('button', { name: 'Refresh insights', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Showing the last successful update')
  await expect(page.getByLabel('Team workload totals')).toBeVisible()
  await expect(days).toHaveAttribute('data-date', selected!)
  fail = false
  await page.getByRole('button', { name: 'Retry refresh', exact: true }).click()
  await expect(page.locator('.insights-refresh-warning')).toHaveCount(0)
  await expect(days).toHaveAttribute('data-date', selected!)
  fail = true
  await page.getByRole('group', { name: 'Insights scope', exact: true }).getByRole('button', { name: 'My work', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Insights unavailable' })).toBeVisible()
  await expect(page.getByLabel('Team workload totals')).toHaveCount(0)
  await expect(page.getByLabel('My workload totals')).toHaveCount(0)
})
