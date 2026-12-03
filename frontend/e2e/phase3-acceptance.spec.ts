import { expect, test, type BrowserContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, fillNote } from './case-ui'
import { expectFits } from './page-ready.ts'
import { signInSynthetic } from './phase3-auth.ts'

const traced = new WeakSet<BrowserContext>()
test.afterEach(async ({ context }, testInfo) => {
  if (traced.has(context)) {
    const path = testInfo.outputPath('trace.zip')
    await context.tracing.stop({ path })
    await testInfo.attach('post-login-trace', { path, contentType: 'application/zip' })
  }
})

// Real file input and real HTTP requests; no route mocks or API-seeded Cases.
// This is the expected-request intake slice, not the complete reconciliation journey.
test('A01/A29 partial: request upload, preview, explicit confirmation and date retention', async ({ page }, testInfo) => {
  const user = process.env.PHASE3_USER
  const password = process.env.PHASE3_PASSWORD
  if (!user || !password) throw new Error('PHASE3_USER and PHASE3_PASSWORD are required')
  await signInSynthetic(page, user, password)
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  if (process.env.PHASE3_TRACE === '1') {
    await page.context().tracing.start({ screenshots: true, snapshots: true })
    traced.add(page.context())
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Upload & compare', exact: true }).click()
  const reference = `P3-${randomUUID()}`
  const csv = [
    'Payment Reference,Title,Description,SOW Reference,Approved Hours,Agreed Rate,Work Start Date,Work End Date',
    `${reference},Synthetic timezone ${reference.slice(-8)},Expected request only,SOW-${reference},10,300,04/10/2026,31/10/2026`,
    '',
  ].join('\n')
  await page.getByLabel('Import file', { exact: true }).setInputFiles({ name: 'phase3-request.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  const previewResponse = page.waitForResponse(r => r.url().endsWith('/api/case-imports/preview') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview file', exact: true }).click()
  const preview = await previewResponse
  expect(preview.status()).toBe(201)
  const batch = await preview.json()
  expect(batch.rows[0].case_id).toBeFalsy()
  expect(batch.rows[0].values.work_start_date).toBe('2026-10-04')
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('1to create')
  await testInfo.attach('preview', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
  await page.getByRole('button', { name: 'Review and confirm', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const confirmation = page.waitForResponse(r => /\/api\/case-imports\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST')
  // Keyboard activation exercises the actual confirmation button.
  await dialog.getByRole('button', { name: 'Create 1 case', exact: true }).focus()
  await page.keyboard.press('Enter')
  const response = await confirmation
  expect(response.status()).toBe(200)
  const saved = await response.json()
  const created = saved.rows.find((row: { case_id?: number }) => row.case_id)
  expect(created).toBeTruthy()
  await expect(page.getByRole('heading', { name: '1 case created', exact: true })).toBeVisible()
  const recordResponse = await page.request.get(`/api/cases/${created.case_id}`)
  expect(recordResponse.status()).toBe(200)
  const record = await recordResponse.json()
  expect(record.work_start_date).toBe('2026-10-04')
  expect(record.work_end_date).toBe('2026-10-31')
  expect(record.stage).not.toBe('Paid')
  expect(record.stage).not.toBe('Reconciled')
  await page.reload()
  await expect(page.getByRole('heading', { name: '1 case created', exact: true })).toBeVisible()
  await page.goto(`/cases/${created.case_id}`)
  await openCasePanel(page, 'case-details')
  await page.getByRole('button', { name: 'Edit Start date', exact: true }).click()
  const start = page.getByLabel('Start date (DD/MM/YYYY)', { exact: true })
  await expect(start).toBeFocused()
  await expect(start).toHaveValue('04/10/2026')
  await start.fill('31/02/2026')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('form', { name: 'Edit case details', exact: true })).toBeVisible()
  await expect.poll(() => page.locator('[aria-invalid="true"]').count()).toBeGreaterThan(0)
  const rejected = await page.request.get(`/api/cases/${created.case_id}`)
  expect((await rejected.json()).work_start_date).toBe('2026-10-04')
  await start.fill('05/10/2026')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toBeVisible()
  const updated = await page.request.get(`/api/cases/${created.case_id}`)
  expect((await updated.json()).work_start_date).toBe('2026-10-05')
  const desktop = testInfo.project.name === 'desktop-sydney'
  await openCasePanel(page, 'case-coordination')
  await page.getByRole('button', { name: 'Record next action', exact: true }).click()
  await fillNote(page, 'Action description', 'Synthetic Sydney midnight follow-up')
  await page.getByLabel('Action deadline', { exact: true }).fill(desktop ? '2026-10-08T00:00' : '2026-10-07T21:00')
  await page.getByLabel('Deadline source', { exact: true }).fill('Synthetic fixed UTC instant')
  const taskResponse = page.waitForResponse(r => r.url().endsWith(`/api/cases/${created.case_id}/actions`) && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Save next action', exact: true }).click()
  const task = await taskResponse
  expect(task.status()).toBe(201)
  expect((await task.json()).deadline).toBe('2026-10-07T13:00:00Z')
  const coordination = page.getByRole('region', { name: 'Ownership and next action', exact: true })
  await expect(coordination).toContainText(desktop ? '8 Oct 2026, 00:00' : '7 Oct 2026, 21:00')
  // The Case journey shows the viewer's time zone in its header (compact on phones).
  await expect(page.locator('.time-zone-notice:visible')).toContainText('UTC')
  await expectFits(page)
  await testInfo.attach('confirmed', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})
