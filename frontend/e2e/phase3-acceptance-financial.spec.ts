import { ok } from './phase3-release-helpers.ts'
import { openDetail } from './payment-task-controls.ts'
import { signInSynthetic } from './phase3-auth.ts'
import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, openPaymentTask, fillNote, allocationOption } from './case-ui.ts'
import { expectFits } from './page-ready.ts'

// Real UI and API against the disposable Phase 3 server. No route interception.
// Only Case creation, ordinary preparation stages and saved calculation are API setup.
// Payment upload, allocation, comparison, Paid, completion, reopening and review are UI actions.
test.use({ actionTimeout: 15_000 })
const traced = new WeakSet<BrowserContext>()
test.afterEach(async ({ context }, info) => {
  if (traced.has(context)) {
    const path = info.outputPath('financial-trace.zip')
    await context.tracing.stop({ path })
    await info.attach('financial-post-login-trace', { path, contentType: 'application/zip' })
  }
})

async function signIn(page: Page, reviewer = false) {
  const username = reviewer ? process.env.PHASE3_REVIEWER ?? 'ci-e2e-case-supervisor' : process.env.PHASE3_USER
  const password = reviewer ? process.env.PHASE3_REVIEWER_PASSWORD ?? process.env.PHASE3_PASSWORD : process.env.PHASE3_PASSWORD
  if (!username || !password) throw new Error('Dedicated synthetic Operations and reviewer credentials are required')
  await signInSynthetic(page, username, password)
}

async function writeHeaders(page: Page) {
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')
  if (!csrf) throw new Error('Synthetic session has no CSRF cookie')
  return { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf.value }
}

async function setupCalculatedCase(page: Page, suffix: string) {
  const headers = await writeHeaders(page)
  let record = await ok(await page.request.post('/api/cases', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    data: { subject: `Synthetic financial UI ${suffix}`, description: 'Disposable financial acceptance Case', approved_hours: '10.00', agreed_rate: '85.00', work_start_date: '2026-02-01', work_end_date: '2026-02-28', chartfield: 'SYN-FIN-CF', business_reference: `SYN-SOW-${suffix}` },
  }))
  for (const stage of ['Approved', 'Submitted to HR', 'Payroll Processing']) {
    record = await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, stage, outcome: { source: 'E2E confirmation', reference: `E2E-${stage}` } } }))
  }
  const calculation = await ok(await page.request.post(`/api/cases/${record.id}/calculations`, { headers, data: { expected_version: record.version } }))
  expect(calculation.amounts.above_ea).toBe('400.00')
  return record as { id: number; payment_id: string; subject: string; version: number; business_reference: string }
}

async function uploadFinalPayment(page: Page, record: { payment_id: string; business_reference: string }, suffix: string) {
  const sourceName = `Synthetic final ${suffix}`
  const sourceContext = 'February financial UI acceptance'
  await page.goto('/?view=imports&source=payments')
  const csv = `Transaction ID,Internal Payment ID,Employee zID,Amount,Currency,Payment Date,Period Start,Period End,SOW Reference,Chartfield,Payment Completion\nTX-${suffix},${record.payment_id},z1234567,400.00,AUD,28/02/2026,01/02/2026,28/02/2026,${record.business_reference},SYN-FIN-CF,final\n`
  await page.getByLabel('Payment file (CSV or XLSX)', { exact: true }).setInputFiles({ name: 'synthetic-final-payment.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await page.getByLabel('Source name', { exact: true }).fill(sourceName)
  await page.getByLabel('Source context (ledger or export)', { exact: true }).fill(sourceContext)
  await page.getByRole('combobox', { name: 'Source kind', exact: true }).selectOption('synthetic')
  await page.getByRole('combobox', { name: 'Amount basis', exact: true }).selectOption('above_ea_supplement')
  await page.getByRole('combobox', { name: 'Coverage', exact: true }).selectOption('complete')
  await page.getByLabel('Currency (optional)', { exact: true }).fill('AUD')
  await page.getByLabel('Period start (DD/MM/YYYY)', { exact: true }).fill('01/02/2026')
  await page.getByLabel('Period end (DD/MM/YYYY)', { exact: true }).fill('28/02/2026')
  await page.getByLabel('Coverage cutoff (your timezone)', { exact: true }).fill('2026-03-01T12:00')
  const previewResponse = page.waitForResponse(response => response.url().endsWith('/api/payment-intake/previews') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview payments', exact: true }).click()
  const preview = await ok(await previewResponse)
  expect(preview.coverage_status).toBe('complete')
  expect(preview.cutoff_at).toMatch(/Z$/)
  expect(preview.rows[0].status).toBe('new')
  expect(preview.rows[0].values.completion).toBe('final')
  const confirmedResponse = page.waitForResponse(response => /\/api\/payment-intake\/[^/]+\/confirm$/.test(response.url()) && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Record selected evidence', exact: true }).click()
  const confirmed = await ok(await confirmedResponse)
  const paymentId = confirmed.rows[0].actual_payment_id as string
  expect(paymentId).toBeTruthy()
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('Evidence recorded')
  return { sourceName, sourceContext, paymentId }
}

async function capture(page: Page, info: TestInfo, name: string) {
  await expectFits(page)
  await info.attach(name, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
}

test('A18/A19/A20/A28 real file to allocation, comparison, evidenced completion, reopening and independent protected correction', async ({ page, browser }, info) => {
  test.setTimeout(120_000)
  await signIn(page)
  if (process.env.PHASE3_TRACE === '1') {
    await page.context().tracing.start({ screenshots: true, snapshots: true })
    traced.add(page.context())
  }
  const suffix = randomUUID()
  const record = await setupCalculatedCase(page, suffix)
  const source = await uploadFinalPayment(page, record, suffix)
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Payroll Processing')

  // Start from an unlinked payment source, not an API-preseeded allocation.
  await page.goto('/?view=workspace&queue=sources&source_view=all')
  const sourceRow = page.getByLabel(`Source ${source.sourceName} ${source.sourceContext}`, { exact: true })
  await expect(sourceRow).toContainText('No Case is linked yet')
  await sourceRow.getByRole('button', { name: 'Allocate or review source', exact: true }).click()
  const workspace = page.getByRole('region', { name: 'Source allocation', exact: true })
  await workspace.getByRole('button', { name: 'Add allocation line', exact: true }).click()
  await workspace.getByRole('button', { name: /^Case 1 / }).click()
  await workspace.getByRole('searchbox', { name: 'Search cases' }).fill(`#${record.id}`)
  await workspace.getByRole('button', { name: new RegExp(`^#${record.id} ·`) }).click()
  await workspace.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('400.00')
  await workspace.getByLabel('Attribution basis 1').selectOption('supporting_evidence')
  await fillNote(workspace, 'Attribution evidence 1', 'Internal Payment ID and Chartfield verified against the retained source')

  await fillNote(workspace, 'Whole-group reason', 'Allocate the final Above EA payment to its verified Case')
  await allocationOption(workspace, 'Save draft')
  await expect(workspace).toContainText('Draft saved for your account')
  await allocationOption(workspace, 'Review saved draft')
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByRole('button', { name: 'Confirm allocation', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('400.00')
  await expect(sourceRow).toContainText('Fully allocated')
  if (await page.getByRole('button', { name: 'Close Allocation workspace', exact: true }).isVisible()) await page.getByRole('button', { name: 'Close Allocation workspace', exact: true }).click()
  await sourceRow.getByRole('button', { name: /^View details for / }).click()
  // Keep a real press on the link: expanding source details must not move it before release.
  await sourceRow.getByRole('link', { name: `Open Case #${record.id}`, exact: true }).click({ delay: 100 })
  await expect(page).toHaveURL(url => url.pathname === `/cases/${record.id}`
    && url.searchParams.get('payment_source') === source.paymentId && url.hash === '#case-payment-review')

  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'allocate')
  const caseWorkspace = page.getByRole('region', { name: 'Source allocation', exact: true })
  await caseWorkspace.getByRole('button', { name: 'Allocation options', exact: true }).click()
  await page.getByRole('dialog', { name: 'Allocation options', exact: true }).getByRole('button', { name: 'Recheck evidence', exact: true }).click()
  const check = page.getByRole('dialog', { name: 'Recheck evidence', exact: true })
  await check.getByLabel('Comparison reason', { exact: true }).fill('Check the saved Above EA calculation against the confirmed final payment')
  await check.getByRole('button', { name: 'Run check', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))).snapshot?.comparison.kind).toBe('equal')
  await openPaymentTask(page, 'evidence')
  const identity = page.getByRole('region', { name: 'Identity and attribution', exact: true })
  await openDetail(identity, 'View passed checks and retained differences')
  await expect(identity.getByRole('row', { name: /^Explicit internal Payment ID / })).toContainText('✓ Matched')
  await expect(identity.getByRole('row', { name: /^Employee zID / })).toContainText('? Missing or uncertain')
  for (const name of ['Money', 'Timing', 'Original evidence']) await expect(page.getByRole('region', { name, exact: true })).toBeVisible()
  await openPaymentTask(page, 'complete')
  const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await expect(completion.getByRole('checkbox')).toHaveCount(1)
  await completion.getByRole('checkbox').check()

  await fillNote(completion, 'Completion evidence / reason', 'Verified final execution date and retained final-payment evidence')
  await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeEnabled()
  await completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Reconciled')
  await capture(page, info, 'financial-case-completed')

  await page.goto('/?view=workspace&queue=sources&source_view=all')
  await expect(sourceRow).toContainText('Reconciled · all 1 Case')
  if (await page.getByRole('button', { name: 'Close Allocation workspace', exact: true }).isVisible()) await page.getByRole('button', { name: 'Close Allocation workspace', exact: true }).click()
  await sourceRow.getByRole('button', { name: /^View details for / }).click()
  // Keep a real press on the link: expanding source details must not move it before release.
  await sourceRow.getByRole('link', { name: `Open Case #${record.id}`, exact: true }).click({ delay: 100 })
  await expect(page).toHaveURL(url => url.pathname === `/cases/${record.id}`
    && url.searchParams.get('payment_source') === source.paymentId && url.hash === '#case-payment-review')
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'complete')
  await fillNote(completion, 'Reason for reopening', 'Withdraw the reconciliation conclusion for a source allocation correction')
  await completion.getByRole('button', { name: 'Reopen reconciliation with a reason', exact: true }).click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')

  // The API commit can precede the browser's refreshed source response. Review
  // the newly rendered basis before explicitly adopting it for this draft.
  await openPaymentTask(page, 'allocate')
  const reopenedWorkspace = await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/workflow/workspace`))
  await caseWorkspace.getByRole('button', { name: 'Allocation options', exact: true }).click()
  await page.getByRole('dialog', { name: 'Allocation options', exact: true }).getByRole('button', { name: 'Payment source', exact: true }).click()
  const sourceDetails = page.getByRole('dialog', { name: 'Payment source', exact: true })
  await openDetail(sourceDetails, 'Source reference')
  await expect(sourceDetails).toContainText(`Source version ${reopenedWorkspace.source_version} · Allocation version ${reopenedWorkspace.allocation_version}`)
  await sourceDetails.getByRole('button', { name: 'Done', exact: true }).click()
  await caseWorkspace.getByRole('button', { name: 'Use reviewed source basis for this draft', exact: true }).click()
  await caseWorkspace.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('300.00')
  await fillNote(caseWorkspace, 'Whole-group reason', 'Correct the attribution; retain the unapplied balance for review')
  await caseWorkspace.getByRole('button', { name: 'Check allocation', exact: true }).click()
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
  await page.getByRole('dialog', { name: 'Check allocation', exact: true }).getByRole('button', { name: 'Submit complete fixed correction for review', exact: true }).click()
  await expect(caseWorkspace.getByRole('option', { name: 'Approve whole correction group', exact: true })).toHaveCount(0)
  expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('400.00')

  const reviewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: info.project.use.viewport, locale: 'en-AU', timezoneId: info.project.use.timezoneId })
  reviewerContext.setDefaultTimeout(15_000)
  try {
    const reviewer = await reviewerContext.newPage()
    await signIn(reviewer, true)
    await reviewer.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
    await openCasePanel(reviewer, 'case-payment-review')
    await openPaymentTask(reviewer, 'allocate')
    const proposal = reviewer.getByRole('form', { name: /^Review fixed proposal / })
    await expect(proposal).toHaveCount(1)
    await proposal.getByRole('combobox', { name: 'Decision', exact: true }).selectOption('approve')
    await fillNote(proposal, 'Decision reason', 'Independently checked every allocation and retained original evidence')
    await proposal.getByLabel('I reviewed every affected Case and the complete fixed version.', { exact: true }).check()
    await proposal.getByRole('button', { name: 'Record explicit review outcome', exact: true }).click()
    await expect.poll(async () => (await ok(await reviewer.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('300.00')
    expect((await ok(await reviewer.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
    await capture(reviewer, info, 'independently-reviewed-protected-correction')
  } finally { await reviewerContext.close().catch(() => {}) }
  await page.goto('/?view=workspace&queue=sources&source_view=all')
  await expect(sourceRow.locator('.ps-source-row [data-label="Unallocated"]')).toContainText('$100.00')
  await expect(sourceRow).toContainText('In progress')
})
