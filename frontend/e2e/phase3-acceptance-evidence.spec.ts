import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { openCasePanel, openPaymentTask, expectPaymentCompletionBlocked } from './case-ui.ts'
import { signIn, writeHeaders, ok, setupCalculatedCase, allocate, compareCase, capture } from './phase3-release-helpers.ts'

// Original RFC822 receipt and real extraction service, with wholly synthetic fixtures.
test('A01/A02/A03 mixed email retains body PDF spreadsheet and scan provenance under the replaceable recipient', async ({ page }, info) => {
  await signIn(page)
  const suffix = randomUUID()
  await page.goto('/?view=imports&source=email')
  await expect(page.getByText('Dedicated recipient: phase3-replacement@synthetic.example', { exact: true })).toBeVisible()
  const attachments = JSON.parse(readFileSync(new URL('./fixtures/phase3-attachments.json', import.meta.url), 'utf8'))
  const boundary = `synthetic-${suffix}`
  const parts = [`Content-Type: text/plain; charset=utf-8\r\n\r\nRecord type: payment request\r\nPayment Reference: Email-${suffix}\r\nTitle: Synthetic mixed review\r\nDescription: Request only\r\nWork Start Date: 03/04/2026\r\n`]
  for (const [filename, content] of Object.entries(attachments)) parts.push(`Content-Type: ${filename.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}\r\nContent-Disposition: attachment; filename="${filename}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${content}\r\n`)
  parts.push('Content-Type: text/csv\r\nContent-Disposition: attachment; filename="request.csv"\r\n\r\nPayment Reference,Title,Description\r\nCSV-synthetic,Synthetic CSV,Request only\r\n')
  const raw = `From: Synthetic <sender@synthetic.example>\r\nTo: phase3-replacement@synthetic.example\r\nSubject: Mixed review ${suffix}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n${parts.map(part => `--${boundary}\r\n${part}`).join('')}--${boundary}--\r\n`
  const headers = { Authorization: 'Bearer synthetic-phase3-receiver-credential-only', 'X-Envelope-To': 'phase3-replacement@synthetic.example', 'X-Delivery-Id': suffix, 'Content-Type': 'message/rfc822' }
  expect((await page.request.post('/api/email-intake/receive', { headers: { ...headers, 'X-Envelope-To': 'old@synthetic.example' }, data: raw })).status()).toBe(422)
  const receipt = await ok(await page.request.post('/api/email-intake/receive', { headers, data: raw }))
  const extracted = await ok(await page.request.get(`/api/email-intake/${receipt.message_id}/extraction`))
  const retained = await ok(await page.request.get(`/api/email-intake/${receipt.message_id}`))
  expect(retained.previews).toHaveLength(0)
  expect(await (await page.request.get(`/api/email-intake/${receipt.message_id}/original`)).text()).toBe(raw)
  const scan = retained.parts.find((part: { filename: string }) => part.filename === 'scan.pdf')
  expect(scan.review_kind).toBe('manual_review')
  expect(extracted.candidates.find((candidate: { part_id: string }) => candidate.part_id === scan.id).fields).toEqual({})
  // Linux executes the restricted PDF extractor. Other platforms visibly retain manual review.
  const digital = retained.parts.find((part: { filename: string }) => part.filename === 'digital.pdf')
  if (process.platform === 'linux') expect(digital.review_kind).not.toBe('manual_review')
  await page.goto(`/?view=imports&source=email&email=${receipt.message_id}`)
  const candidates = page.getByRole('region', { name: 'Extracted candidates', exact: true })
  await expect(candidates.getByRole('heading', { name: 'Actual payment evidence', exact: true }).first()).toBeVisible()
  for (const filename of ['scan.pdf', 'digital.pdf', 'payments.xlsx', 'request.csv']) {
    await page.getByRole('region', { name: 'Original email', exact: true }).getByText(new RegExp(`^${filename.replace('.', '\\.')} ·`)).click()
  }
  await expect(page.getByRole('region', { name: 'Original email', exact: true })).toContainText(/manual|text|OCR/i)
  const sheet = extracted.candidates.find((candidate: { fields: Record<string, unknown> }) => candidate.fields.actual_amount)
  const sheetUI = page.getByLabel(`Candidate ${sheet.id}`, { exact: true })
  await sheetUI.getByText('Extracted fields and their source', { exact: true }).click()
  await expect(sheetUI).toContainText('Payment evidence!C2')
  await expect(sheetUI).toContainText('0.1')
  const body = extracted.candidates.find((candidate: { fields: Record<string, unknown> }) => candidate.fields.work_start_date)
  const bodyUI = page.getByLabel(`Candidate ${body.id}`, { exact: true })
  await bodyUI.getByText('Extracted fields and their source', { exact: true }).click()
  await expect(bodyUI).toContainText('2026-04-03')
  await expect(bodyUI).toContainText('2026-03-04')
  await expect(bodyUI).toContainText('line')
  await capture(page, info, 'mixed-original-evidence-and-explicit-review')
  const shared = []
  for (const project of ['A', 'B']) {
    const record = await setupCalculatedCase(page, `${suffix}-${project}`)
    const current = await ok(await page.request.get(`/api/cases/${record.id}`))
    await ok(await page.request.patch(`/api/cases/${record.id}`, { headers: await writeHeaders(page), data: { expected_version: current.version, business_reference: `Shared-${suffix}`, chartfield: `CF-${project}` } }))
    shared.push(record.id)
  }
  const rawShared = `From: sender@synthetic.example\r\nSubject: Shared ticket ${suffix}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nSOW Reference: Shared-${suffix}\r\nWork Start Date: 2026-02-01\r\nWork End Date: 2026-02-28\r\n`
  const ambiguous = await ok(await page.request.post('/api/email-intake/receive', { headers: { ...headers, 'X-Delivery-Id': `${suffix}-shared` }, data: rawShared }))
  const sharedCandidates = await ok(await page.request.get(`/api/email-intake/${ambiguous.message_id}/extraction`))
  const match = sharedCandidates.candidates.find((candidate: { match_status: string }) => candidate.match_status === 'candidates')
  expect(match.matches.map((item: { case_id: number }) => item.case_id)).toEqual(expect.arrayContaining(shared))
  await page.goto(`/?view=imports&source=email&email=${ambiguous.message_id}`)
  const sharedUI = page.getByLabel(`Candidate ${match.id}`, { exact: true })
  await expect(sharedUI).toContainText('More than one existing Case could match')
  expect(await sharedUI.getByRole('link').count()).toBeGreaterThanOrEqual(2)
  await expect(sharedUI.getByRole('button', { name: 'Preview as Case import', exact: true })).toHaveCount(0)
  await capture(page, info, 'shared-ticket-remains-ambiguous-across-projects')
})

for (const example of [
  { name: 'unknown amount', amount: null, currency: null, basis: 'unknown', coverage: 'partial' },
  { name: 'different currency', amount: '400.00', currency: 'USD', basis: 'above_ea_supplement', coverage: 'complete' },
  { name: 'different basis', amount: '400.00', currency: 'AUD', basis: 'total_pay', coverage: 'complete' },
  { name: 'partial coverage', amount: '400.00', currency: 'AUD', basis: 'above_ea_supplement', coverage: 'partial' },
]) {
  test(`A05/A19/A26/A28 ${example.name} stays uncertain and blocks completion without fabricating zero`, async ({ page }, info) => {
    await signIn(page)
    const suffix = randomUUID()
    const record = await setupCalculatedCase(page, suffix)
    const batch = await ok(await page.request.post('/api/actual-payment-imports', {
      headers: { ...await writeHeaders(page), 'Idempotency-Key': suffix }, data: {
        source_name: `Synthetic incomparable ${suffix}`, source_reference: 'February reviewed source', source_kind: 'synthetic', amount_basis: example.basis, currency: example.currency,
        period_start: '2026-02-01', period_end: '2026-02-28', cutoff_at: '2026-03-01T00:00:00Z', coverage_status: example.coverage,
        rows: [{ external_row_id: suffix, payment_reference: record.payment_id, payment_reference_type: 'internal_payment_id', amount: example.amount, currency: example.currency, paid_at: '2026-02-28T00:00:00Z' }],
      },
    }))
    const paymentId = batch.rows[0].actual_payment.id
    if (example.basis === 'above_ea_supplement' && example.currency === 'AUD') await allocate(page, paymentId, [{ case_id: record.id, amount: '400.00' }])
    await compareCase(page, record.id, paymentId, { openCompletion: false })
    const state = await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))
    expect(state.snapshot.comparison.variance?.amount ?? null).toBeNull()
    await expectPaymentCompletionBlocked(page)
    expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Payroll Processing')
    await openPaymentTask(page, 'evidence')
    await expect(page.getByRole('region', { name: 'Money', exact: true })).toContainText(/Unknown|Not comparable|Incomplete|Not available|Missing or uncertain/i)
    await capture(page, info, `uncertain-${example.name.replaceAll(' ', '-')}`)
  })
}

test('A05/A19 complete empty coverage shows evidenced zero but stale calculation never becomes a current conclusion', async ({ page }, info) => {
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  const headers = await writeHeaders(page)
  // This legacy complete-export endpoint can explicitly attest an empty period.
  const source = await ok(await page.request.post('/api/actual-payment-imports', { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: {
    source_name: `Synthetic empty ${randomUUID()}`, source_reference: 'Verified empty February export', source_kind: 'synthetic', amount_basis: 'above_ea_supplement', currency: 'AUD',
    period_start: '2026-02-01', period_end: '2026-02-28', cutoff_at: '2026-03-01T00:00:00Z', coverage_status: 'complete', rows: [],
  } }))
  const calculations = await ok(await page.request.get(`/api/cases/${record.id}/calculations`))
  let current = await ok(await page.request.get(`/api/cases/${record.id}`))
  const run = await ok(await page.request.post(`/api/cases/${record.id}/reconciliation/runs`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: {
    expected_case_version: current.version, calculation_result_id: calculations[0].id, expected_currency: 'AUD', source_import_id: source.id,
  } }))
  expect(run.actual_amount).toBe('0')
  expect(run.variance).toBe('-400.00')
  await page.goto(`/cases/${record.id}#case-payment-review`)
  await openCasePanel(page, 'case-payment-review')
  await expect(page.getByRole('region', { name: 'Money', exact: true })).toContainText('0.00')
  current = await ok(await page.request.get(`/api/cases/${record.id}`))
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: current.version, approved_hours: '11', reason: 'Verified corrected synthetic timesheet' } }))
  await page.reload()
  await openCasePanel(page, 'case-payment-review')
  const result = await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))
  expect(result.snapshot.stale).toBe(true)
  await expectPaymentCompletionBlocked(page)
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Requested')
  // Retain !100's scoped warning assertion with !93's current business label.
  await expect(page.getByRole('region', { name: 'Payment review', exact: true }).getByText(/stale|changed|current calculation/i).first()).toBeVisible()
  await capture(page, info, 'complete-coverage-zero-and-stale-calculation')
})
