import { fillNote } from './case-ui'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { expectFits } from './page-ready.ts'
import { signInSynthetic } from './phase3-auth.ts'

test.setTimeout(90_000)
const traced = new WeakSet<BrowserContext>()
test.afterEach(async ({ context }, info) => {
  if (traced.has(context)) {
    const path = info.outputPath('trace.zip')
    await context.tracing.stop({ path })
    await info.attach('post-login-trace', { path, contentType: 'application/zip' })
  }
})

async function signIn(page: Page) {
  if (!process.env.PHASE3_USER || !process.env.PHASE3_PASSWORD) throw new Error('Dedicated synthetic credentials are required')
  await signInSynthetic(page, process.env.PHASE3_USER, process.env.PHASE3_PASSWORD)
  if (process.env.PHASE3_TRACE === '1') {
    await page.context().tracing.start({ screenshots: true, snapshots: true })
    traced.add(page.context())
  }
}

test('A01/A11 actual payment file enters real preview, confirms and reuses renamed evidence', async ({ page }, info) => {
  await signIn(page)
  await page.goto('/?view=imports&source=payments')
  await expect(page.getByRole('heading', { name: 'Record actual payments', exact: true })).toBeVisible()
  const identity = randomUUID()
  const csv = `Transaction ID,Payment Reference,Employee zID,Amount,Currency,Payment Date,Chartfield\nTX-${identity},,z1234567,500.00,AUD,30/10/2026,SYN-CF\n`
  const upload = async (name: string, contents = csv) => {
    await page.getByLabel('Payment file (CSV or XLSX)', { exact: true }).setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(contents) })
    await page.getByLabel('Source name', { exact: true }).fill(`Synthetic Phase 3 ${identity}`)
    await page.getByLabel('Source context (ledger or export)', { exact: true }).fill('Synthetic Above EA October')
    await page.getByRole('combobox', { name: 'Source kind', exact: true }).selectOption('synthetic')
    await page.getByRole('combobox', { name: 'Amount basis', exact: true }).selectOption('above_ea_supplement')
    await page.getByRole('combobox', { name: 'Coverage', exact: true }).selectOption('partial')
    const response = page.waitForResponse(r => r.url().endsWith('/api/payment-intake/previews') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Preview payments', exact: true }).click()
    const result = await response
    expect(result.status()).toBe(201)
    return result.json()
  }
  const preview = await upload('synthetic-payroll.csv')
  expect(preview.status).toBe('previewed')
  expect(preview.rows[0].actual_payment_id).toBeNull()
  expect(preview.rows[0].values.payment_date).toBe('2026-10-30')
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('1 new')
  const confirmation = page.waitForResponse(r => /\/api\/payment-intake\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Record selected evidence', exact: true }).focus()
  await page.keyboard.press('Enter')
  const response = await confirmation
  expect(response.status()).toBe(200)
  const confirmed = await response.json()
  expect(confirmed.rows[0].actual_payment_id).toBeTruthy()
  const canonical = confirmed.rows[0].actual_payment_id
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('Evidence recorded')
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('No Case was created and no Case was marked Paid')
  await page.getByRole('button', { name: 'Upload another file', exact: true }).click()
  const repeated = await upload('renamed-identical-payroll.csv')
  expect(repeated.rows[0].status).toBe('repeat')
  expect(repeated.rows[0].match_payment_id).toBe(canonical)
  await expect(page.getByRole('region', { name: 'Payment preview' })).toContainText('already recorded')
  await page.getByRole('button', { name: 'Start again', exact: true }).click()
  const distinctCsv = csv.replace(`TX-${identity}`, '')
  const ambiguous = await upload('equal-legitimate-payment.csv', distinctCsv)
  expect(ambiguous.rows[0].status).toBe('possible_duplicate')
  const panel = page.getByRole('region', { name: 'Payment preview', exact: true })
  await panel.getByRole('checkbox').first().check()
  await expect(panel.getByText(/similar payment/).first()).toBeVisible()
  await panel.getByRole('checkbox', { name: /Keep separate from the similar payment/ }).check()
  const decision = page.waitForResponse(r => /\/api\/payment-intake\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: 'Record selected evidence', exact: true }).click()
  const distinct = await (await decision).json()
  expect(distinct.rows[0].actual_payment_id).not.toBe(canonical)
  await expect(panel).toContainText('Evidence recorded')
  await page.getByRole('button', { name: 'Upload another file', exact: true }).click()
  const sameUnidentified = await upload('renamed-unidentified-payment.csv', distinctCsv)
  expect(sameUnidentified.rows[0].status).toBe('repeat')
  expect(sameUnidentified.rows[0].match_payment_id).toBe(distinct.rows[0].actual_payment_id)
  await page.getByRole('button', { name: 'Start again', exact: true }).click()
  const secondIdentifiedCsv = csv.replace(`TX-${identity}`, `TX-${identity}-second`)
  const identified = await upload('equal-payment-distinct-transaction.csv', secondIdentifiedCsv)
  expect(identified.rows[0].status).toBe('new')
  const secondConfirmation = page.waitForResponse(r => /\/api\/payment-intake\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: 'Record selected evidence', exact: true }).click()
  const secondIdentified = await (await secondConfirmation).json()
  expect(secondIdentified.rows[0].actual_payment_id).not.toBe(canonical)
  await expect(panel).toContainText('Evidence recorded')
  await page.getByRole('button', { name: 'Upload another file', exact: true }).click()
  const reorderedCsv = csv.split('\n')[0] + '\n' + secondIdentifiedCsv.split('\n')[1] + '\n' + csv.split('\n')[1] + '\n'
  const reordered = await upload('renamed-reordered-equal-payments.csv', reorderedCsv)
  expect(reordered.rows.every((row: { status: string }) => row.status === 'repeat')).toBe(true)
  expect(new Set(reordered.rows.map((row: { match_payment_id: string }) => row.match_payment_id)).size).toBe(2)
  await expectFits(page)
  await info.attach('real-payment-preview' , { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})

test('A01/A03 real email extraction retains provenance before explicit request confirmation', async ({ page }, info) => {
  await signIn(page)
  await page.goto('/?view=imports&source=email')
  const extractionResponse = page.waitForResponse(r => /\/api\/email-intake\/[^/]+\/extraction$/.test(r.url()) && r.request().method() === 'GET')
  await page.getByRole('button', { name: 'Send sample email', exact: true }).click()
  const response = await extractionResponse
  expect(response.status()).toBe(200)
  const extracted = await response.json()
  expect(extracted.status).toBe('review_required')
  const candidateData = extracted.candidates.find((value: { classification: string }) => value.classification === 'expected_request')
  expect(candidateData).toBeTruthy()
  const candidate = page.getByLabel(`Candidate ${candidateData.id}`, { exact: true })
  await expect(candidate.getByRole('heading', { name: 'Expected payment request', exact: true })).toBeVisible()
  await candidate.getByText('Extracted fields and their source', { exact: true }).click()
  await expect(candidate).toContainText('Payment Reference')
  await candidate.getByRole('checkbox', { name: 'This is an expected payment request', exact: true }).check()
  await fillNote(candidate, 'Classification and correction note', 'Synthetic acceptance: checked original request and extraction provenance')
  const previewResponse = page.waitForResponse(r => r.url().endsWith('/candidate-previews') && r.request().method() === 'POST')
  await candidate.getByRole('button', { name: 'Preview as Case import', exact: true }).click()
  const preview = await previewResponse
  expect(preview.status()).toBe(201)
  await expect(page.getByRole('group', { name: 'What will happen' })).toBeVisible()
  // The UI navigates after POST; read retained preview rather than racing the unloaded response body.
  const batchId = new URL(page.url()).searchParams.get('batch')
  expect(batchId).toBeTruthy()
  const retained = await page.request.get(`/api/case-imports/${batchId}`)
  expect(retained.status()).toBe(200)
  const batch = await retained.json()
  expect(batch.rows.every((row: { case_id: number | null }) => !row.case_id)).toBe(true)
  await expectFits(page)
  await info.attach('real-extraction-provenance', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
})
