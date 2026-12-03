import { fillNote } from './case-ui'
import { test, expect, type Page } from '@playwright/test'
import { expectFits } from './page-ready.ts'

async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}

test('mock email is reviewed, explicitly confirmed, linked back to source and duplicate-safe', async ({ page }) => {
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=imports')
  await page.getByRole('link', { name: 'Review incoming emails', exact: true }).click()
  await page.getByRole('button', { name: 'Send sample email' }).click()
  const original = page.getByRole('region', { name: 'Original email', exact: true })
  await expect(original).toContainText('Awaiting review · no Cases created')
  const sourceUrl = page.url()
  const emailId = new URL(sourceUrl).searchParams.get('email')!
  const before = await (await page.request.get(`/api/email-intake/${emailId}`)).json()
  expect(before.previews).toHaveLength(0)
  await page.getByRole('button', { name: 'Preview email import', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Review synthetic-payment.csv' })).toBeVisible()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('1to create')
  const previewed = await (await page.request.get(`/api/email-intake/${emailId}`)).json()
  expect(previewed.previews[0].case_ids).toHaveLength(0)
  await page.getByRole('button', { name: 'Review and confirm' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create 1 case', exact: true }).click()
  await expect(page.getByRole('heading', { name: '1 case created' })).toBeVisible()
  await page.getByRole('link', { name: 'Review incoming emails', exact: true }).click()
  await expect(page).toHaveURL(sourceUrl)
  await expect(original).toContainText('Linked import confirmed')
  await expect(page.getByRole('region', { name: 'Email import history' })).toContainText('Linked Cases:')
  await page.getByRole('button', { name: 'Preview email import', exact: true }).click()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('0to create')
  await page.goto(sourceUrl)
  await page.getByLabel('Review method').selectOption('fields')
  await page.getByRole('region', { name: 'Review email fields', exact: true }).getByLabel('Payment Reference', { exact: true }).fill(`REVIEWED-${crypto.randomUUID()}`)
  await page.getByRole('region', { name: 'Review email fields', exact: true }).getByLabel('Title', { exact: true }).fill('Reviewed synthetic fields')
  await page.getByRole('region', { name: 'Review email fields', exact: true }).getByLabel('Description', { exact: true }).fill('Corrected after comparing the original email')
  await fillNote(page, 'Review and correction note', 'Synthetic manual correction for acceptance')
  await page.getByRole('button', { name: 'Preview email import', exact: true }).click()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('1to create')
  await page.goto(sourceUrl)
  await expect(page.getByRole('region', { name: 'Email import history' })).toContainText('Synthetic manual correction for acceptance')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectFits(page)
})

test('Supervisor filters completed history and returns from a Case with the same filters', async ({ page, browser }) => {
  await signIn(page, 'ci-e2e-case-supervisor')
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }
  const subject = `Synthetic history ${crypto.randomUUID()}`
  const created = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { subject, description: 'History acceptance' } })
  expect(created.status()).toBe(201)
  let record = await created.json()
  for (const stage of ['Approved', 'Submitted to HR', 'Payroll Processing']) {
    const response = await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, stage, outcome: { source: 'E2E confirmation', reference: `E2E-${stage}` } } })
    expect(response.status()).toBe(200)
    record = await response.json()
  }
  // Real API setup for this history-navigation test: Paid requires retained final
  // payment evidence and an effective allocation, never an ordinary stage PATCH.
  const paidOn = '2026-02-28'
  const csv = `Transaction ID,Internal Payment ID,Amount,Currency,Payment Date,Payment Completion\nHISTORY-${crypto.randomUUID()},${record.payment_id},400.00,AUD,${paidOn},final\n`
  const prepared = await page.request.post('/api/payment-intake/previews', { headers, data: { source_name: subject, source_context: 'Synthetic completed-history setup', source_kind: 'synthetic', amount_basis: 'above_ea_supplement', currency: 'AUD', coverage_status: 'partial', file_name: 'synthetic-history.csv', file_format: 'csv', content_base64: Buffer.from(csv).toString('base64') } })
  expect(prepared.status(), await prepared.text()).toBe(201)
  const preview = await prepared.json()
  const confirmed = await page.request.post(`/api/payment-intake/${preview.id}/confirm`, { headers, data: { selected_row_ids: [preview.rows[0].row_id], keep_separate_row_ids: [] } })
  expect(confirmed.ok(), await confirmed.text()).toBe(true)
  const payment = (await confirmed.json()).rows[0].actual_payment_id
  const path = `/api/actual-payments/${payment}/workflow`
  const workspace = await (await page.request.get(`${path}/workspace`)).json()
  const saved = await page.request.put(`${path}/draft`, { headers, data: { operation_id: crypto.randomUUID(), expected_draft_version: 0, draft_id: null, source_version: workspace.source_version, allocation_version: workspace.allocation_version, lines: [{ case_id: record.id, amount: '400.00', attribution: 'Verified explicit internal Payment ID' }], reason: 'Synthetic history fixture allocation' } })
  expect(saved.ok(), await saved.text()).toBe(true)
  const draft = await saved.json()
  const inspected = await page.request.post(`${path}/preview`, { headers, data: { draft_id: draft.id, expected_draft_version: draft.version } })
  expect(inspected.ok(), await inspected.text()).toBe(true)
  const impact = await inspected.json()
  const allocated = await page.request.post(`${path}/confirm`, { headers, data: { operation_id: crypto.randomUUID(), draft_id: draft.id, expected_draft_version: draft.version, preview_id: impact.id } })
  expect(allocated.ok(), await allocated.text()).toBe(true)
  record = await (await page.request.get(`/api/cases/${record.id}`)).json()
  const paid = await page.request.post(`/api/cases/${record.id}/payment-completion`, { headers, data: { operation_id: crypto.randomUUID(), expected_version: record.version, evidence_ids: [payment], reason: 'Synthetic final execution evidence verified for history setup' } })
  expect(paid.ok(), await paid.text()).toBe(true)
  record = await (await page.request.get(`/api/cases/${record.id}`)).json()
  expect(record.stage).toBe('Paid')
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(record.paid_at))
  await page.goto('/?view=workspace')
  await page.getByRole('link', { name: 'Completed history', exact: true }).click()
  await page.getByLabel('Search retained cases').fill(subject)
  await page.getByLabel('Paid from', { exact: true }).fill(date)
  await page.getByLabel('Paid to', { exact: true }).fill(date)
  await page.getByRole('button', { name: 'Apply history filters' }).click()
  await expect(page.getByRole('link', { name: subject, exact: true })).toBeVisible()
  await page.getByRole('link', { name: subject, exact: true }).click()
  await page.getByRole('link', { name: 'Back to workspace', exact: true }).click()
  await expect(page.getByLabel('Paid from', { exact: true })).toHaveValue(date)
  await expect(page.getByLabel('Search retained cases')).toHaveValue(subject)
  await page.getByLabel('Paid from', { exact: true }).fill('2099-12-31')
  await page.getByRole('button', { name: 'Apply history filters' }).click()
  await expect(page.getByRole('alert')).toContainText('End date must be on or after start date')
  await expect(page.getByRole('link', { name: subject, exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expectFits(page)
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const ordinary = await context.newPage(); await signIn(ordinary, 'ci-e2e-ops')
    await ordinary.goto('/?view=workspace&history=completed')
    // The views nav is shown to everyone, but the retained lists are Supervisor-only.
    await expect(ordinary.getByRole('link', { name: 'Payment sources', exact: true })).toBeVisible()
    await expect(ordinary.getByRole('link', { name: 'Completed history', exact: true })).toHaveCount(0)
    await expect(ordinary.getByRole('link', { name: 'Archived', exact: true })).toHaveCount(0)
    await expect(ordinary.getByRole('region', { name: 'Completed Case history' })).toHaveCount(0)
  } finally { await context.close() }
})
