import { openDetail } from './payment-task-controls.ts'
import { openCasePanel, openPaymentTask, editCaseDetails, fillNote } from './case-ui.ts'
import { allocatePaymentToCase } from './payment-allocation.ts'
import { expect, test } from '@playwright/test'
import { expectFits } from './page-ready.ts'

// Real API + PostgreSQL. All rows and correspondence below are synthetic.
test('Workspace and details share saved supplement evidence and retain differences after follow-up', async ({ page }, testInfo) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(testInfo.project.use.baseURL!).origin, 'X-CSRF-Token': csrf }
  const subject = `Synthetic reconciliation ${Date.now()}`
  const created = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: {
    subject, description: 'Synthetic Above EA supplement review', approved_hours: '10.00', agreed_rate: '85.00', work_start_date: '2026-02-01', work_end_date: '2026-02-28',
  } })
  expect(created.status(), await created.text()).toBe(201)
  const original = await created.json()
  const action = await page.request.post(`/api/cases/${original.id}/actions`, { headers, data: {
    expected_version: original.version, description: 'Contact payroll', deadline: '2026-10-21', deadline_source: 'Synthetic client email',
  } })
  expect(action.status(), await action.text()).toBe(201)
  const current = await (await page.request.get(`/api/cases/${original.id}`)).json()
  const calculated = await page.request.post(`/api/cases/${current.id}/calculations`, { headers, data: { expected_version: current.version } })
  expect(calculated.status(), await calculated.text()).toBe(201)
  const calculation = await calculated.json()
  expect(calculation.amounts.above_ea).toBe('400.00')
  const imported = await page.request.post('/api/actual-payment-imports', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: {
    source_name: 'Synthetic payroll', source_reference: crypto.randomUUID(), source_kind: 'synthetic', amount_basis: 'above_ea_supplement', currency: 'AUD',
    period_start: '2026-02-01', period_end: '2026-02-28', cutoff_at: '2026-03-01T00:00:00Z', coverage_status: 'complete',
    rows: [{ external_row_id: '1', payment_reference: current.payment_id, amount: '390.00', currency: 'AUD', paid_at: '2026-02-28T00:00:00Z' }],
  } })
  expect(imported.status(), await imported.text()).toBe(201)
  const source = await imported.json()
  const paymentId = source.rows.find((row: { submitted: { external_row_id: string }; actual_payment?: { id: string } | null }) => row.submitted.external_row_id === '1')?.actual_payment?.id
  if (!paymentId) throw new Error('Synthetic payment import did not return its payment row.')
  await allocatePaymentToCase(page.request, headers, paymentId, current.id, '390.00')
  const compared = await page.request.post(`/api/cases/${current.id}/reconciliation/runs`, { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: {
    expected_case_version: current.version, calculation_result_id: calculation.id, expected_currency: 'AUD', source_import_id: source.id,
  } })
  expect(compared.status(), await compared.text()).toBe(201)
  await page.getByRole('searchbox', { name: 'Search cases' }).fill(subject)
  await page.getByRole('button', { name: `Review ${subject}` }).click()
  const summary = page.getByRole('region', { name: `Review of ${subject}` })
  await expect(summary.getByText('−$10.00', { exact: true })).toBeVisible()
  await expect(summary).toContainText('Contact payroll')
  await expect(summary).toContainText('Synthetic client email')
  // Demo data is explained once in the page footer, not on each record.
  await expect(summary).not.toContainText('Synthetic data')
  await summary.getByRole('link', { name: 'Open case' }).click()
  await openCasePanel(page, 'case-payment-review')
  const payment = page.locator('#case-payment-review')
  const savedAmounts = payment.locator('.reconciliation-amounts')
  // Assessment loading changes the disclosure's initial open state.
  // Wait for the loaded task controls before toggling it.
  await expect(payment.locator('.payment-task-panel[data-task="evidence"]')).toBeVisible()
  await expect(payment.getByText('Loading payment comparison…', { exact: true })).toHaveCount(0)
  await payment.getByText('Amounts, source evidence and history', { exact: true }).click()
  await expect(savedAmounts.getByText('−$10.00', { exact: true })).toBeVisible()
  await editCaseDetails(page, { references: false })
  await page.getByRole('textbox', { name: 'Hours', exact: true }).fill('20.00')
  await expect(page.getByRole('region', { name: 'Draft contract amount' }).locator('output')).toHaveText('$1,700.00')
  await expect(page.locator('.result-stale')).toContainText('Inputs changed — recalculate')
  await openCasePanel(page, 'case-payment-review')
  await expect(savedAmounts.getByText('$400.00', { exact: true })).toBeVisible()
  await expect(savedAmounts.getByText('−$10.00', { exact: true })).toBeVisible()
  await openPaymentTask(page, 'followup')
  await expect(payment.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await openCasePanel(page, 'case-details')
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Draft contract amount' }).locator('output')).toHaveText('$850.00')
  await expect(page.locator('.result-stale')).toHaveCount(0)
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'evidence')
  await expect(savedAmounts.getByText('$400.00', { exact: true })).toBeVisible()
  await openPaymentTask(page, 'followup')
  await payment.getByLabel('Follow-up status').selectOption('awaiting_finance')
  await fillNote(payment, 'Investigation note', 'Asked payroll to check the short payment')
  await payment.getByLabel('Finance contact or team').fill('Synthetic payroll team')
  await payment.getByLabel('Evidence reference').fill('Synthetic email 123')
  await payment.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(payment).toContainText('Investigation recorded. The payment difference and case stage are unchanged.')
  await openPaymentTask(page, 'evidence')
  await expect(savedAmounts.getByText('−$10.00', { exact: true })).toBeVisible()
  await page.reload()
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'followup')
  // The guided follow-up form keeps earlier entries under its history disclosure.
  await openDetail(payment, 'Investigation history')
  await expect(page.getByText('Asked payroll to check the short payment', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Back to workspace' }).click()
  await page.getByRole('button', { name: `Review ${subject}` }).click()
  await expect(summary).toContainText('Finance follow-up: Awaiting finance feedback')
  await expect(summary.getByText('−$10.00', { exact: true })).toBeVisible()
  expect((await (await page.request.get(`/api/cases/${current.id}`)).json()).stage).toBe(current.stage)
  await page.setViewportSize({ width: 390, height: 844 })
  await expectFits(page)
  await page.screenshot({ path: 'test-results/reconciliation-live-mobile.png', fullPage: true })
})
