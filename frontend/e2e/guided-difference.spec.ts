import { fillNote } from './case-ui'
import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { signInSynthetic } from './phase3-auth.ts'
import { ok, setupCalculatedCase, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'
import { fitsOrScrolls } from './guided-layout.ts'

test('a difference guides Operations to an independent review, then payment and reconciliation', async ({ page, browser }, info) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(12_000)
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  const record = await setupCalculatedCase(page, randomUUID())
  const headers = await writeHeaders(page)
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, ps_code: 'SYN-PS' } }))
  const payment = await uploadFinalPayment(page, record, randomUUID(), '390.00')
  await page.goto(`/cases/${record.id}?payment_source=${payment.paymentId}`)
  const current = page.getByRole('region', { name: 'Current guided step', exact: true })
  const allocation = current.getByRole('region', { name: 'Source allocation', exact: true })
  await allocation.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('390.00')
  await allocation.getByLabel('Attribution basis 1', { exact: true }).selectOption('supporting_evidence')
  await fillNote(allocation, 'Attribution evidence 1', 'Matched the retained SOW and teaching dates')
  await allocation.getByRole('button', { name: 'Check allocation', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: 'Check allocation', exact: true })
  await confirmation.getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
  await confirmation.getByRole('button', { name: 'Confirm allocation', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'investigation')
  const investigation = current.getByRole('form', { name: 'Record investigation', exact: true })
  await investigation.getByLabel('Follow-up status', { exact: true }).selectOption('pending_review')
  await fillNote(investigation, 'Investigation note', 'The final supplement is $10 below the saved calculation. Finance confirmed the documented adjustment. Please review the retained explanation and payment.')
  await investigation.getByRole('textbox', { name: 'Evidence reference', exact: true }).fill('SYN-FIN-ADJUSTMENT-001')
  for (const [width, height] of [[1440, 900], [390, 844], [360, 640], [320, 568]]) {
    await page.setViewportSize({ width, height })
    await fitsOrScrolls(page, [investigation.getByLabel('Follow-up status', { exact: true }), investigation.locator('[data-note-label="Investigation note"] button'), investigation.getByRole('textbox', { name: 'Evidence reference', exact: true }), investigation.getByRole('button', { name: 'Submit for supervisor review', exact: true })])
    await page.screenshot({ path: info.outputPath(`difference-request-${width}x${height}.png`) })
  }
  await investigation.getByRole('button', { name: 'Submit for supervisor review', exact: true }).click()
  await expect(current.getByRole('heading', { name: 'Supervisor review needed', exact: true })).toBeVisible()
  await expect(current.getByRole('form', { name: 'Supervisor difference review', exact: true })).toHaveCount(0)
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Payroll Processing')
  const reviewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const reviewer = await reviewerContext.newPage()
    reviewer.setDefaultTimeout(12_000)
    await signInSynthetic(reviewer, 'ci-e2e-case-supervisor', 'synthetic-ci-e2e-only')
    await reviewer.goto(`/cases/${record.id}`)
    const reviewStep = reviewer.getByRole('region', { name: 'Current guided step', exact: true })
    await expect(reviewStep).toHaveAttribute('data-journey-task', 'investigation')
    const form = reviewStep.getByRole('form', { name: 'Supervisor difference review', exact: true })
    await fillNote(form, 'Supervisor review note', 'Independently checked the $10 adjustment, final payment source and explanation. Approval keeps the actual amount unchanged.')
    for (const [width, height] of [[1440, 900], [390, 844], [360, 640], [320, 568]]) {
      await reviewer.setViewportSize({ width, height })
      await fitsOrScrolls(reviewer, [form.getByLabel('Difference review decision', { exact: true }), form.locator('[data-note-label="Supervisor review note"] button'), form.getByRole('button', { name: 'Approve difference', exact: true })])
      await reviewer.screenshot({ path: info.outputPath(`difference-review-${width}x${height}.png`) })
    }
    await form.getByRole('button', { name: 'Approve difference', exact: true }).click()
    await expect(reviewStep).toHaveAttribute('data-journey-task', 'payment')
  } finally { await reviewerContext.close() }
  await page.reload()
  await expect(current).toHaveAttribute('data-journey-task', 'payment')
  const completion = current.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await completion.getByRole('checkbox').check()
  await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'reconcile')
  await completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).click()
  await expect(current).toHaveAttribute('data-journey-task', 'complete')
  const reconciled = await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))
  expect(reconciled.snapshot.actual.amount.amount).toBe('390.00')
  expect(reconciled.snapshot.difference_reviewed).toBe(true)
})
