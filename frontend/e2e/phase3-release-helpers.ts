import { captureLoaded } from './cf08-ready.ts'
import { signInSynthetic } from './phase3-auth.ts'
import { expectFits } from './page-ready.ts'
import { expect, type APIResponse, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, openPaymentTask, fillNote } from './case-ui.ts'

// Real UI and API against the disposable Phase 3 server. No route interception.
// Only Case creation, ordinary preparation stages and saved calculation are API setup.
// Payment upload, allocation, comparison, Paid, completion, reopening and review are UI actions.
export async function signIn(page: Page, reviewer: boolean | string = false) {
  const username = typeof reviewer === 'string' ? reviewer : reviewer ? process.env.PHASE3_REVIEWER ?? 'ci-e2e-case-supervisor' : process.env.PHASE3_USER
  const password = reviewer ? process.env.PHASE3_REVIEWER_PASSWORD ?? process.env.PHASE3_PASSWORD : process.env.PHASE3_PASSWORD
  if (!username || !password) throw new Error('Dedicated synthetic Operations and reviewer credentials are required')
  await signInSynthetic(page, username, password)
}

export async function writeHeaders(page: Page) {
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')
  if (!csrf) throw new Error('Synthetic session has no CSRF cookie')
  return { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf.value }
}

export async function ok(response: Pick<APIResponse, 'ok' | 'status' | 'text' | 'json'>) {
  if (!response.ok()) {
    const detail = await response.text().catch(() => '')
    throw new Error(`HTTP ${response.status()} ${detail}`.trim())
  }
  return response.json()
}

export async function setupCalculatedCase(page: Page, suffix: string, hours = 10) {
  const headers = await writeHeaders(page)
  let record = await ok(await page.request.post('/api/cases', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { subject: `Synthetic financial UI ${suffix}`, description: 'Disposable financial acceptance Case', approved_hours: String(hours), agreed_rate: '85.00', work_start_date: '2026-02-01', work_end_date: '2026-02-28', chartfield: 'SYN-FIN-CF', business_reference: `SYN-SOW-${suffix}` },
  }))
  for (const stage of ['Approved', 'Submitted to HR', 'Payroll Processing']) {
    record = await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, stage, outcome: { source: 'E2E confirmation', reference: `E2E-${stage}` } } }))
  }
  const calculation = await ok(await page.request.post(`/api/cases/${record.id}/calculations`, { headers, data: { expected_version: record.version } }))
  expect(calculation.amounts.above_ea).toBe((hours * 40).toFixed(2))
  return record as { id: number; payment_id: string; subject: string; version: number; business_reference: string }
}

export async function uploadFinalPayment(page: Page, record: { payment_id: string; business_reference: string }, suffix: string, amount = '400.00', overrides: { chartfield?: string; completion?: string; transaction?: string; sourceName?: string; filename?: string; cutoff?: string } = {}) {
  const sourceName = overrides.sourceName ?? `Synthetic final ${suffix}`
  const sourceContext = 'February financial UI acceptance'
  await page.goto('/?view=imports&source=payments')
  const csv = `Transaction ID,Internal Payment ID,Employee zID,Amount,Currency,Payment Date,Period Start,Period End,SOW Reference,Chartfield,Payment Completion\n${overrides.transaction ?? `TX-${suffix}`},${record.payment_id},z1234567,${amount},AUD,28/02/2026,01/02/2026,28/02/2026,${record.business_reference},${overrides.chartfield ?? "SYN-FIN-CF"},${overrides.completion ?? "final"}\n`
  await page.getByLabel('Payment file (CSV or XLSX)', { exact: true }).setInputFiles({ name: overrides.filename ?? 'synthetic-final-payment.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await page.getByLabel('Source name', { exact: true }).fill(sourceName)
  await page.getByLabel('Source context (ledger or export)', { exact: true }).fill(sourceContext)
  await page.getByRole('combobox', { name: 'Source kind', exact: true }).selectOption('synthetic')
  await page.getByRole('combobox', { name: 'Amount basis', exact: true }).selectOption('above_ea_supplement')
  await page.getByRole('combobox', { name: 'Coverage', exact: true }).selectOption('complete')
  await page.getByLabel('Currency (optional)', { exact: true }).fill('AUD')
  await page.getByLabel('Period start (DD/MM/YYYY)', { exact: true }).fill('01/02/2026')
  await page.getByLabel('Period end (DD/MM/YYYY)', { exact: true }).fill('28/02/2026')
  await page.getByLabel('Coverage cutoff (your timezone)', { exact: true }).fill(overrides.cutoff ?? '2026-03-01T12:00')
  const previewResponse = page.waitForResponse(response => response.url().endsWith('/api/payment-intake/previews') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview payments', exact: true }).click()
  const preview = await ok(await previewResponse)
  expect(preview.coverage_status).toBe('complete')
  expect(preview.cutoff_at).toMatch(/Z$/)
  expect(['new', 'source_conflict', 'repeat']).toContain(preview.rows[0].status)
  if (preview.rows[0].status === 'source_conflict') await page.getByRole('region', { name: 'Payment preview', exact: true }).getByRole('checkbox').first().check()
  expect(preview.rows[0].values.completion).toBe(overrides.completion ?? 'final')
  const confirmedResponse = page.waitForResponse(response => /\/api\/payment-intake\/[^/]+\/confirm$/.test(response.url()) && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Record selected evidence', exact: true }).click()
  const confirmed = await ok(await confirmedResponse)
  const paymentId = confirmed.rows[0].actual_payment_id as string
  expect(paymentId).toBeTruthy()
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('Evidence recorded')
  return { sourceName, sourceContext, paymentId }
}

export async function capture(page: Page, info: TestInfo, name: string) {
  await expectFits(page)
  await captureLoaded(page, info, name, page.getByRole('heading', { level: 1 }).first())
}

export async function allocationPage(page: Page, paymentId: string) {
  await page.goto(`/?view=workspace&queue=sources&source_view=all&payment_id=${paymentId}`)
  const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
  // A previous document can finish its request during navigation. Verify the
  // identity supplied by the workspace that the new page actually rendered.
  await expect(panel).toHaveAttribute('data-source-payment-id', paymentId)
  await expect(panel.getByRole('button', { name: 'Allocation options', exact: true })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Add allocation line', exact: true })).toBeVisible()
  return panel
}

export async function allocate(page: Page, paymentId: string, lines: { case_id: number; amount: string }[], reason = 'Explicitly verified every obligation and retained source') {
  const panel = await allocationPage(page, paymentId)
  const refreshBasis = panel.getByRole('button', { name: 'Use reviewed source basis for this draft', exact: true })
  if (await refreshBasis.isVisible()) await refreshBasis.click()
  while (await panel.getByRole('button', { name: /^Remove line / }).count()) await panel.getByRole('button', { name: /^Remove line / }).last().click()
  for (const [index, line] of lines.entries()) {
    await panel.getByRole('button', { name: 'Add allocation line', exact: true }).click()
    await panel.getByRole('button', { name: new RegExp(`^Case ${index + 1} `) }).click()
    await panel.getByRole('searchbox', { name: 'Search cases' }).fill(`#${line.case_id}`)
    await panel.getByRole('button', { name: new RegExp(`^#${line.case_id} ·`) }).click()
    await panel.getByLabel(`Allocation amount ${index + 1} (AUD)`, { exact: true }).fill(line.amount)
    await panel.getByLabel(`Attribution basis ${index + 1}`).selectOption('supporting_evidence')
    await fillNote(panel, `Attribution evidence ${index + 1}`, 'Reviewed explicit SOW and project attribution')
  }

  await fillNote(panel, 'Whole-group reason', reason)
  await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
  const submitted = page.waitForResponse(response => response.url().endsWith('/workflow/confirm') && response.request().method() === 'POST')
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByRole('button', { name: /^(Confirm allocation|Submit complete fixed correction for review)$/ }).click()
  await ok(await submitted)
  return panel
}

export async function compareCase(page: Page, caseId: number, paymentId: string, { openCompletion = true } = {}) {
  await page.goto(`/cases/${caseId}?payment_source=${paymentId}#case-payment-review`)
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'allocate')
  const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
  await panel.getByRole('button', { name: 'Allocation options', exact: true }).click()
  await page.getByRole('dialog', { name: 'Allocation options', exact: true }).getByRole('button', { name: 'Recheck evidence', exact: true }).click()
  const check = page.getByRole('dialog', { name: 'Recheck evidence', exact: true })
  await check.getByRole('textbox', { name: 'Comparison reason', exact: true }).fill('Compare saved calculation with all current allocated evidence')
  await expect(check.getByRole('button', { name: 'Run check', exact: true })).toBeEnabled()
  const compared = page.waitForResponse(response => response.url().endsWith('/comparison') && response.request().method() === 'POST')
  await check.getByRole('button', { name: 'Run check', exact: true }).click()
  await ok(await compared)
  // A new comparison is new saved evidence: the journey moves on from the allocation tools by itself.
  if (openCompletion) await openPaymentTask(page, 'complete')
  return page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
}

export async function finishCase(page: Page, caseId: number, paymentId: string) {
  const completion = await compareCase(page, caseId, paymentId)
  // Comparison and lifecycle eligibility refresh independently. A zero count
  // while evidence is loading is not proof that there is nothing to confirm.
  const note = completion.locator('[data-note-label="Completion evidence / reason"] button')
  await expect(note).toBeEnabled()

  await expect(note).toBeVisible()
  await fillNote(completion, 'Completion evidence / reason', 'Verified final source, execution date, complete coverage and current comparison')
  if ((await ok(await page.request.get(`/api/cases/${caseId}`))).stage !== 'Paid') {
    const checkboxes = completion.getByRole('checkbox')
    await expect(checkboxes.first()).toBeVisible()
    for (let i = 0; i < await checkboxes.count(); i++) await checkboxes.nth(i).check()
    await expect(completion.getByRole('button', { name: 'Record payment', exact: true })).toBeEnabled()
    await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
    await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${caseId}`))).stage).toBe('Paid')
  }
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeEnabled()
  await completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${caseId}`))).stage).toBe('Reconciled')
}

export async function reviewAllocation(page: Page, paymentId: string, decision: string) {
  const panel = await allocationPage(page, paymentId)
  const form = panel.getByRole('form', { name: /^Review fixed proposal / }).last()
  await form.getByRole('combobox', { name: 'Decision', exact: true }).selectOption(decision)
  await fillNote(form, 'Decision reason', 'Independent check of the complete group and current original conclusion')
  await form.getByLabel('I reviewed every affected Case and the complete fixed version.', { exact: true }).check()
  const response = page.waitForResponse(value => value.url().endsWith('/workflow/review') && value.request().method() === 'POST')
  await form.getByRole('button', { name: 'Record explicit review outcome', exact: true }).click()
  await ok(await response)
}
