import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { ok, signIn, writeHeaders } from './phase3-release-helpers.ts'
import { expectFits } from './page-ready.ts'

test.beforeEach(() => { process.env.PHASE3_USER ??= 'ci-e2e-ops'; process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only' })

// Real API + disposable PostgreSQL. Viewports cover 2K, reduced CSS space and mobile.
for (const viewport of [{ width: 2560, height: 1440 }, { width: 1707, height: 960 }, { width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  test(`workspace shows the blocker, follow-up, timing and payroll cutoff at ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport)
    await signIn(page, true)
    const headers = await writeHeaders(page)
    const settings = await ok(await page.request.get('/api/payroll/settings'))
    await ok(await page.request.put('/api/payroll/settings', { headers, data: { expected_version: settings.version, warning_days: 3, reason: 'Disposable troubleshooting acceptance calendar' } }))
    const cycleId = randomUUID(), suffix = randomUUID()
    const now = Math.floor(Date.now() / 60_000) * 60_000, day = 86_400_000
    const cutoff = new Date(now + day).toISOString(), deadline = new Date(now + 2 * day).toISOString()
    await ok(await page.request.put(`/api/payroll/cycles/${cycleId}`, { headers, data: {
      expected_version: 0, label: 'Upcoming payroll cutoff', period_start: new Date(now).toISOString().slice(0, 10), period_end: new Date(now + 7 * day).toISOString().slice(0, 10), cutoff,
      pay_date: new Date(now + 7 * day).toISOString().slice(0, 10), source: 'Synthetic calendar for browser validation', active: true, reason: 'Synthetic schedule',
    } }))
    const created = await ok(await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: {
      subject: `Payroll follow-up ${suffix}`, description: 'Synthetic request with a blocked approval and a recorded follow-up.', approved_hours: '8', agreed_rate: '85', work_start_date: '2026-02-01', work_end_date: '2026-02-28',
    } }))
    await ok(await page.request.put(`/api/payroll/cases/${created.id}`, { headers, data: { expected_case_version: created.version, cycle_id: cycleId, reason: 'Synthetic assignment' } }))
    await ok(await page.request.post(`/api/cases/${created.id}/blockers`, { headers, data: { description: 'Above EA hours approval is missing; confirm the approved hours before HR submission.' } }))
    const current = await ok(await page.request.get(`/api/cases/${created.id}`))
    const action = 'Contact the Faculty approver about the outstanding Above EA hours, then send the approved request to HR before the payroll cutoff.'
    await ok(await page.request.post(`/api/cases/${created.id}/actions`, { headers, data: { expected_version: current.version, description: action, deadline, deadline_source: 'Synthetic follow-up agreement' } }))
    await page.goto(`/?view=workspace&q=${encodeURIComponent(suffix)}`)
    const row = page.locator('.wl-row')
    await expect(row).toHaveCount(1)
    await expect(row.getByText(action, { exact: true })).toBeVisible()
    await expect(row.getByText('Stage recorded · 0 days ago')).toBeVisible()
    await expect(row.locator('.wl-reason-text')).toContainText('Above EA hours approval is missing')
    await expect(row.locator('.wl-owner-name')).toHaveText('CI independent supervisor')
    await expect(row.locator('.wl-payroll-deadline')).toContainText('Upcoming payroll cutoff')
    await expect(row.getByText(/^Follow-up due/)).toBeVisible()
    const details = row.getByRole('button', { name: /more reasons?:/ })
    await details.focus()
    await page.keyboard.press('Enter')
    const findings = row.getByRole('list', { name: 'Additional findings' })
    await expect(findings).toBeVisible()
    expect(await findings.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(details).toBeFocused()
    await expectFits(page)
    const clipped = await row.evaluate(root => [...root.querySelectorAll<HTMLElement>('.wl-case,.wl-reasons,.wl-metrics,.wl-owner,.wl-row-actions,a,p,.wl-cell-main')]
      .filter(element => element.checkVisibility() && element.scrollWidth > element.clientWidth + 2)
      .map(element => ({ text: element.textContent, width: element.clientWidth, scrollWidth: element.scrollWidth })))
    expect(clipped).toEqual([])
    await page.screenshot({ path: info.outputPath('workspace-troubleshooting.png'), fullPage: true })
    await row.getByRole('link', { name: 'Update follow-up' }).click()
    await expect(page.locator('#case-coordination')).toBeVisible()
    await expect(page.locator('#case-coordination')).toContainText(action)
    // Reload re-evaluates the page without replacing the stage event with an edit time.
    await page.goto(`/?view=workspace&q=${encodeURIComponent(suffix)}`)
    await page.reload()
    await expect(row.getByText(action, { exact: true })).toBeVisible()
    await expect(row.getByText('Stage recorded · 0 days ago')).toBeVisible()
  })
}

test('revised approved hours return to the attention queue until the new approval is recorded', async ({ page }, info) => {
  await signIn(page)
  const headers = await writeHeaders(page)
  const ref = randomUUID()
  let record = await ok(await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': ref }, data: {
    subject: `Revised teaching hours ${ref}`, description: 'Synthetic teaching request with an approved rate.',
    approved_hours: '8', agreed_rate: '85', work_start_date: '2026-02-01', work_end_date: '2026-02-28',
  } }))
  const update = async (data: object) => {
    record = await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, ...data } }))
  }
  await update({ stage: 'Approved', outcome: { source: 'Approver email', reference: 'Original hours approved' } })
  await update({ approved_hours: '10', reason: 'Two additional teaching hours' })
  await page.goto(`/?view=workspace&q=${ref}`)
  const filter = page.getByRole('button', { name: /Approval needed again/ })
  await filter.click()
  const row = page.locator('li.wl-row').filter({ hasText: ref })
  await expect(row).toContainText('Changed after approval: approved hours')
  await expect(row).toContainText('Ask the approver to confirm the revised hours')
  await expect(row.getByRole('link', { name: 'Review calculation' })).toHaveAttribute('href', `/cases/${record.id}#case-calculations`)
  await expectFits(page)
  await page.screenshot({ path: info.outputPath('reapproval-queue.png') })
  await update({ stage: 'Approved', outcome: { source: 'Approver email', reference: 'Revised hours approved' } })
  await page.reload()
  await expect(row).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Clear filters', exact: true }).last()).toBeVisible()
})
