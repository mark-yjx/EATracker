import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { signIn, setupCalculatedCase, uploadFinalPayment, capture } from './phase3-release-helpers.ts'

// EA-63: real sign-in, real backend, no route interception.
// Case A has no payment. Case B has a recorded final payment. A is opened directly, so B's source must never be chosen for it.
test('workspace opens on exceptions, keeps All and sources, and never picks another Case payment source', async ({ page }, info) => {
  // Includes real financial setup and nine full-page responsive captures.
  test.setTimeout(60_000)
  const suffix = randomUUID()
  await signIn(page)
  const caseA = await setupCalculatedCase(page, `${suffix}-A`)
  const caseB = await setupCalculatedCase(page, `${suffix}-B`)
  const payment = await uploadFinalPayment(page, caseB, suffix)

  // AC1: the first view is Needs attention without a click, and All stays one click away.
  await page.goto('/?view=workspace')
  const attention = page.getByRole('group', { name: 'Attention filter' })
  await expect(attention.getByRole('button', { name: /^Needs attention/ })).toHaveAttribute('aria-pressed', 'true')
  // AC2: pending verification has its own label and filter beside the other exceptions.
  await page.getByRole('button', { name: /^Filters/ }).click()
  await expect(page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: /^Verify payment evidence/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await capture(page, info, 'workspace-default')
  await attention.getByRole('button', { name: /^All\s*\d+$/ }).click()
  await expect(attention.getByRole('button', { name: /^All\s*\d+$/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page).toHaveURL(/show=all/)
  await page.goto('/?view=workspace&show=all')
  await expect(attention.getByRole('button', { name: /^All\s*\d+$/ })).toHaveAttribute('aria-pressed', 'true')

  // AC3: the source is discoverable from the workspace without opening a Case.
  await page.goto('/?view=workspace&queue=sources&source_view=all')
  await expect(page.getByLabel(`Source ${payment.sourceName} ${payment.sourceContext}`)).toBeVisible()
  await page.getByRole('button', { name: 'Needs action', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Needs action', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await capture(page, info, 'sources-needs-action')

  // AC4: opening Case A directly does not select B's source. The choice stays empty.
  await page.goto(`/cases/${caseA.id}#case-payment-review`)
  await expect(page.getByRole('heading', { name: new RegExp(caseA.subject) }).first()).toBeVisible()
  const review = page.locator('#case-payment-review')
  await expect(review.locator('.payment-choice')).toHaveCount(1)
  await expect(review.locator('.payment-choice.is-selected')).toHaveCount(0)
  await expect(review.locator('.payment-choice input[type=radio]:checked')).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Source allocation', exact: true })).toHaveCount(0)

  // An explicit link to B's source is honoured for B.
  await page.goto(`/cases/${caseB.id}?payment_source=${payment.paymentId}#case-payment-review`)
  await expect(page.locator('#case-payment-review .payment-choice.is-selected')).toContainText(payment.sourceName)

  // AC5: the three pages fit the demonstration screen and a small one.
  for (const size of [{ width: 1366, height: 768 }, { width: 1024, height: 600 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size)
    for (const path of ['/?view=workspace', '/?view=workspace&queue=sources', `/cases/${caseB.id}#case-payment-review`]) {
      await page.goto(path)
      await capture(page, info, `${size.width}x${size.height}-${path.replace(/\W+/g, '-')}`)
    }
  }
})
