import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { ok, setupCalculatedCase, signIn, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'
import { signInSynthetic } from './phase3-auth.ts'

test.beforeEach(() => {
  process.env.PHASE3_USER ??= 'ci-e2e-ops'
  process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
})

test('batch compares selected payments, retains the difference and completes only the clean case', async ({ page }, info) => {
  test.setTimeout(120_000)
  await signIn(page)
  const suffix = randomUUID()
  const clean = await setupCalculatedCase(page, `p1-clean-${suffix}`)
  const short = await setupCalculatedCase(page, `p1-short-${suffix}`)
  const cleanSource = await uploadFinalPayment(page, clean, `p1-clean-${suffix}`)
  await uploadFinalPayment(page, short, `p1-short-${suffix}`, '390.00')
  await page.goto('/?view=reconciliation&show=ready')
  await page.getByRole('searchbox', { name: 'Search payments and cases' }).fill(suffix)
  await page.getByRole('button', { name: 'Reconcile 2 payments', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Reconcile payments' })
  await confirm.getByRole('button', { name: 'Reconcile 2', exact: true }).click()
  await expect(page.getByText('2 payments compared · 1 Case reconciled', { exact: true })).toBeVisible()
  await expect(page.getByText('Paid $10.00 less than the expected Above EA amount.', { exact: true })).toBeVisible()
  await expect(page.getByText(short.subject, { exact: true })).toBeVisible()
  expect((await ok(await page.request.get(`/api/cases/${clean.id}`))).stage).toBe('Reconciled')
  expect((await ok(await page.request.get(`/api/cases/${short.id}`))).stage).toBe('Payroll Processing')
  const amount = (await ok(await page.request.get(`/api/actual-payments/${cleanSource.paymentId}/allocation`))).allocated
  expect(amount).toBe('400.00')
  await page.getByRole('button', { name: /^Reconciled\b/ }).click()
  await page.reload()
  await expect(page.getByText(clean.subject, { exact: true })).toBeVisible()
  expect((await ok(await page.request.get(`/api/actual-payments/${cleanSource.paymentId}/allocation`))).allocated).toBe(amount)
  await page.screenshot({ path: info.outputPath('batch-complete.png'), fullPage: true })
})

test('workspace survives refresh and an explicit sign-out switches to the other team', async ({ page }, info) => {
  await signIn(page)
  const subject = `P1 refresh ${randomUUID()}`
  const record = await ok(await page.request.post('/api/cases', {
    headers: { ...await writeHeaders(page), 'Idempotency-Key': randomUUID() },
    data: { subject, description: 'Synthetic refresh and account switch regression.' },
  }))
  await page.goto(`/?view=workspace&show=all&q=${encodeURIComponent(subject)}`)
  await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(1)
  await page.reload()
  await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(1)
  await expect(page.getByText(subject, { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
  await expect(page.locator('.wl-rows > .wl-row')).toHaveCount(1)
  await expect(page.locator('.loading-line')).toHaveCount(0)
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
  if (!await signOut.first().isVisible()) await page.getByRole('button', { name: 'More', exact: true }).click()
  await signOut.filter({ visible: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  await signInSynthetic(page, 'ci-e2e-foreign', 'synthetic-ci-e2e-only')
  await page.goto('/?view=reconciliation')
  await expect(page.getByText('Nothing to investigate.', { exact: true })).toBeVisible()
  const other = await ok(await page.request.get('/api/payment-batch'))
  expect(other.payments).toHaveLength(0)
  expect((await page.request.get(`/api/cases/${record.id}`)).status()).toBe(404)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'More', exact: true }).click()
  const more = page.getByRole('dialog', { name: 'More', exact: true })
  await expect(more.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('mobile-signout.png'), fullPage: true })
  await more.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
})

test('investigation keeps concurrent amount, attribution and final-evidence problems visible', async ({ page }, info) => {
  test.setTimeout(120_000)
  await signIn(page)
  const suffix = randomUUID()
  const partial = await setupCalculatedCase(page, `partial-${suffix}`)
  const project = await setupCalculatedCase(page, `project-${suffix}`)
  const partialSource = await uploadFinalPayment(page, partial, `partial-${suffix}`, '399.99', { completion: 'instalment' })
  const projectSource = await uploadFinalPayment(page, project, `project-${suffix}`, '399.99', { chartfield: 'OTHER-FUND' })
  await page.goto('/?view=reconciliation&show=ready')
  await page.getByRole('searchbox', { name: 'Search payments and cases' }).fill(suffix)
  await page.getByRole('button', { name: 'Reconcile 1 payment', exact: true }).click()
  await page.getByRole('dialog', { name: 'Reconcile payments' }).getByRole('button', { name: 'Reconcile 1', exact: true }).click()
  await expect(page.getByText('1 payment compared · 0 Cases reconciled', { exact: true })).toBeVisible()
  const partialRow = page.locator('.batch-table tbody tr').filter({ hasText: partialSource.sourceName })
  const projectRow = page.locator('.batch-table tbody tr').filter({ hasText: projectSource.sourceName })
  await expect(partialRow).toContainText('Paid $0.01 less than the expected Above EA amount.')
  await expect(partialRow).toContainText('No allocated payment is marked as the final payment for this Case.')
  await expect(projectRow).toContainText('Paid $0.01 less than the expected Above EA amount.')
  await expect(projectRow).toContainText('Chartfield / project differs: Case SYN-FIN-CF, payment OTHER-FUND')
  for (const record of [partial, project]) expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Payroll Processing')
  await page.reload()
  await expect(partialRow).toContainText('final payment')
  await expect(projectRow).toContainText('OTHER-FUND')
  await page.screenshot({ path: info.outputPath('all-exception-reasons.png'), fullPage: true })
})
