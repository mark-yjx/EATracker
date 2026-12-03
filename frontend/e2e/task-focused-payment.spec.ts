import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, openPaymentTask, expectReconcileBlocked, expectPaymentCompletionBlocked, editCaseDetails } from './case-ui.ts'
import { allocatePaymentToCase } from './payment-allocation.ts'
import { ok, setupCalculatedCase, signIn, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'
import { expectFits } from './page-ready.ts'

test('task payment stale basis: a previously eligible completion is locked after saved inputs change', async ({ page }) => {
  process.env.PHASE3_USER ??= 'ci-e2e-ops'
  process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  const source = await uploadFinalPayment(page, record, randomUUID())
  await allocatePaymentToCase(page.request, await writeHeaders(page), source.paymentId, record.id, '400.00')
  await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'complete')
  const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await completion.getByRole('checkbox').first().check()
  await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeEnabled()
  const current = await ok(await page.request.get(`/api/cases/${record.id}`))
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers: await writeHeaders(page), data: { expected_version: current.version, approved_hours: '11.00', reason: 'Synthetic regression: a second operator corrects the evidenced hours' } }))
  await page.reload()
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'complete')
  await expect(completion).toContainText('Resolve current comparison blockers:')
  await expectReconcileBlocked(completion)
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
})

// Real HTTP and retained synthetic evidence. No intercepted business responses.
for (const width of [1280, 768, 375]) {
 for (const hasDifference of [false, true]) {
  test(`task payment ${width} ${hasDifference ? 'problem' : 'matching'}: check drawer, cancel and confirm`, async ({ page }, info) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 900 })
    // Reuse the ordinary CI seed rather than requiring release credentials.
    process.env.PHASE3_USER ??= 'ci-e2e-ops'
    process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
    await signIn(page)
    const record = await setupCalculatedCase(page, randomUUID())
    const amount = hasDifference ? '390.00' : '400.00'
    const source = await uploadFinalPayment(page, record, randomUUID(), amount)
    await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
    await openCasePanel(page, 'case-payment-review')
    if (width === 1280 && !hasDifference) {
      await editCaseDetails(page)
      const code = page.locator('#case-details input[data-field="ps_code"]')
      await code.fill('SYN-PS-65')
      await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
      await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).ps_code).toBe('SYN-PS-65')
      await openCasePanel(page, 'case-payment-review')
      await expect(page.getByRole('button', { name: 'Add PS code', exact: true })).toHaveCount(0)
    }
    await openPaymentTask(page, 'allocate')
    const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
    // The guided allocation form starts with this Case's line; adding another would select line 2.
    await panel.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill(amount)
    await expect(panel.getByRole('combobox', { name: /^Attribution basis 1/ })).toHaveValue('source_identifier')
    await expect(panel.getByLabel('Attribution evidence 1', { exact: true })).toHaveCount(0)
    await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
    const drawer = page.getByRole('dialog', { name: 'Check allocation', exact: true })
    await expect(drawer).toBeVisible()
    if (hasDifference) await expect(drawer.getByRole('region', { name: 'Allocation differences' })).toContainText('−$10.00')
    else await expect(drawer.getByText('Matches expected', { exact: true })).toBeVisible()
    await expect(drawer.getByRole('button', { name: 'Confirm allocation', exact: true })).toBeDisabled()
    await expectFits(page)
    await info.attach(`${hasDifference ? 'problem' : 'matching'}-drawer-${width}`, { body: await page.screenshot({ path: info.outputPath('drawer.png') }), contentType: 'image/png' })
    await page.keyboard.press('Tab')
    expect(await drawer.evaluate(element => element.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Check allocation', exact: true })).toBeFocused()
    expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('0.00')
    // The normal operation has four commands; navigation and cancellation are separate.
    await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
    await drawer.getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
    await drawer.getByRole('button', { name: 'Confirm allocation', exact: true }).click()
    await expect(drawer).toHaveCount(0)
    // The guide continues to payment when amounts match and to follow-up when they differ.
    const steps = page.getByRole('group', { name: 'Payment steps', exact: true })
    await expect(steps.getByRole('button', { name: hasDifference ? 'Resolve difference' : 'Record payment', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
    if (hasDifference) {
      // Completion is not offered while the difference is unresolved and payment unrecorded.
      await expectPaymentCompletionBlocked(page)
      expect((await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))).snapshot.difference_reviewed).toBe(false)
      await openPaymentTask(page, 'followup')
      await expect(page.getByRole('form', { name: 'Record investigation', exact: true })).toBeVisible()
      await info.attach(`problem-followup-${width}`, { body: await page.screenshot({ path: info.outputPath('followup.png') }), contentType: 'image/png' })
      return
    }
    await openPaymentTask(page, 'complete')
    await expect(completion.getByRole('checkbox').first()).toBeVisible()
    await completion.getByRole('checkbox').first().check()
    await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
    await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
    await completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).click()
    await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Reconciled')
    await openCasePanel(page, 'case-payment-review')
    // A matching Case has no difference task in the guided steps.
    await expect(page.getByRole('group', { name: 'Payment steps', exact: true }).getByRole('button', { name: 'Resolve difference', exact: true })).toHaveCount(0)
    await expect(page.getByRole('form', { name: 'Record investigation', exact: true })).toHaveCount(0)
    expect((await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))).snapshot.comparison.kind).toBe('equal')
    await info.attach(`completed-${width}`, { body: await page.screenshot({ fullPage: true, path: info.outputPath('completed.png') }), contentType: 'image/png' })
    // An ordinary endpoint still cannot bypass evidenced transitions.
    const current = await ok(await page.request.get(`/api/cases/${record.id}`))
    const bypass = await page.request.patch(`/api/cases/${record.id}`, { headers: await writeHeaders(page), data: { expected_version: current.version, stage: 'Paid' } })
    expect(bypass.ok()).toBe(false)
  })
 }
}
