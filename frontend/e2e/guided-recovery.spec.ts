import { openCasePanel } from './case-ui.ts'
import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { signInSynthetic } from './phase3-auth.ts'
import { ok, writeHeaders } from './phase3-release-helpers.ts'
import { inFirstScreen } from './guided-layout.ts'
import { answerStage } from './case-ui.ts'

async function requestedCase(page: Page, calculate = true) {
  page.setDefaultTimeout(12_000)
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  const headers = await writeHeaders(page)
  const record = await ok(await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: {
    subject: 'Synthetic guided recovery', description: 'Isolated browser recovery verification', approved_hours: '10', agreed_rate: '85', work_start_date: '2026-02-01', work_end_date: '2026-02-28',
  } }))
  if (calculate) await ok(await page.request.post(`/api/cases/${record.id}/calculations`, { headers, data: { expected_version: record.version } }))
  await page.goto(`/cases/${record.id}`)
  return { record, headers, current: page.getByRole('region', { name: 'Current guided step', exact: true }) }
}

test('lost approval reply retains confirmation, reads history and never submits the stage twice', async ({ page }) => {
  const { record, current } = await requestedCase(page)
  const form = current.locator('.journey-stage-form')
  await answerStage(form, 'Yes, approval received', 'Email or message from the approver', { 'Message link or details': 'SYN-APP-LOST' })
  let writes = 0
  await page.route(`**/api/cases/${record.id}`, async route => {
    if (route.request().method() !== 'PATCH') return route.continue()
    writes++
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    await route.abort('failed')
  })
  await form.getByRole('button', { name: 'Save approval', exact: true }).click()
  await expect(current.getByRole('heading', { name: 'Check the last confirmation', exact: true })).toBeVisible()
  await expect(form.getByRole('textbox', { name: 'Message link or details', exact: true })).toHaveValue('SYN-APP-LOST')
  await form.getByRole('button', { name: 'Check latest', exact: true }).click()
  await expect(form).toContainText('Saved Case: Approved')
  await expect(form.getByRole('button', { name: 'Save approval', exact: true })).toBeDisabled()
  await form.getByRole('button', { name: 'Continue from saved Case', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'payroll')
  expect(writes).toBe(1)
  const history = await ok(await page.request.get(`/api/cases/${record.id}/history`))
  expect(history.filter((event: { changes: { stage?: { new: string } } }) => event.changes.stage?.new === 'Approved')).toHaveLength(1)
})

test('a concurrent Case update requires review and retains the approval source and reference', async ({ page }) => {
  const { record, headers, current } = await requestedCase(page)
  const form = current.locator('.journey-stage-form')
  await answerStage(form, 'Yes, approval received', 'Other approval record', { 'Who or where approved it': 'Reviewed approval letter', 'How to find the record': 'SYN-APP-CONFLICT' })
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, chartfield: 'UPDATED-ELSEWHERE' } }))
  await form.getByRole('button', { name: 'Save approval', exact: true }).click()
  await expect(current.getByRole('heading', { name: 'Check the last confirmation', exact: true })).toBeVisible()
  await expect(form.getByRole('textbox', { name: 'Who or where approved it', exact: true })).toHaveValue('Reviewed approval letter')
  await expect(form.getByRole('textbox', { name: 'How to find the record', exact: true })).toHaveValue('SYN-APP-CONFLICT')
  await expect(form.getByRole('button', { name: 'Save approval', exact: true })).toBeDisabled()
  await form.getByRole('button', { name: 'Keep my reviewed draft', exact: true }).click()
  await form.getByRole('button', { name: 'Save approval', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'payroll')
  const saved = await ok(await page.request.get(`/api/cases/${record.id}`))
  expect(saved.stage).toBe('Approved')
  expect(saved.chartfield).toBe('UPDATED-ELSEWHERE')
})

test('reloading an entered approval shows its retained draft for review', async ({ page }) => {
  const { current } = await requestedCase(page)
  const form = current.locator('.journey-stage-form')
  await answerStage(form, 'Yes, approval received', 'Other approval record', { 'Who or where approved it': 'Retained approval evidence', 'How to find the record': 'SYN-RELOAD' })
  page.once('dialog', dialog => dialog.accept())
  await page.reload()
  await expect(current.getByRole('heading', { name: 'Check the last confirmation', exact: true })).toBeVisible()
  await expect(form.getByRole('textbox', { name: 'How to find the record', exact: true })).toHaveValue('SYN-RELOAD')
  await expect(form.getByRole('button', { name: 'Save approval', exact: true })).toBeDisabled()
  await form.getByRole('button', { name: 'Keep my reviewed draft', exact: true }).click()
  await form.getByRole('button', { name: 'Save approval', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'payroll')
})

test('a saved calculation with a lost reply is reviewed before the guide offers approval', async ({ page }) => {
  const { record, current } = await requestedCase(page, false)
  let writes = 0
  await page.route(`**/api/cases/${record.id}/calculations`, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    writes++
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort('failed')
  })
  await current.getByRole('button', { name: 'Calculate from saved case', exact: true }).click()
  await expect(current.getByRole('heading', { name: 'Check the saved calculation', exact: true })).toBeVisible()
  await current.getByRole('button', { name: 'Check latest', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'calculation')
  await expect(current.getByRole('button', { name: 'Calculate from saved case', exact: true })).toBeDisabled()
  await current.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'approval')
  expect(writes).toBe(1)
})

test('a supporting reference opens its actual input and returns to the current step after saving', async ({ page }) => {
  const { record, current } = await requestedCase(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await openCasePanel(page, 'case-details')
  await expect(current).toContainText('Isolated browser recovery verification')
  await expect(current.getByRole('button', { name: 'Copy Internal Payment ID', exact: true })).toBeVisible()
  await current.getByRole('button', { name: 'Add PS code', exact: true }).click()
  await expect(current.getByLabel('PS code', { exact: true })).toBeFocused()
  await inFirstScreen(page, [current.getByLabel('PS code', { exact: true }), current.getByRole('button', { name: 'Save details & continue', exact: true })])
  await current.getByLabel('PS code', { exact: true }).fill('SYN-PS-REVIEWED')
  await current.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'approval')
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).ps_code).toBe('SYN-PS-REVIEWED')
})
