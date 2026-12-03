import { expect, test, type Page } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { ok, signIn, writeHeaders } from './phase3-release-helpers.ts'

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/file-comparison/${name}`, import.meta.url))
test.beforeEach(() => { process.env.PHASE3_USER ??= 'ci-e2e-ops'; process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only' })
async function open(page: Page) { await signIn(page); await page.goto('/?view=imports&source=compare') }
async function review(page: Page, side: 'Expected' | 'Actual') {
  const panel = page.getByRole('region', { name: `${side} file`, exact: true })
  if (side === 'Actual') await panel.getByLabel('Amounts in this file').selectOption('payment')
  await panel.getByRole('checkbox', { name: /I checked all pages/ }).check()
}

for (const viewport of [{ width: 2560, height: 1440 }, { width: 1707, height: 960 }, { width: 390, height: 844 }]) {
  test(`Excel and PDF compare, manual instalments and export at ${viewport.width}`, async ({ page }, info) => {
    test.setTimeout(90_000); await page.setViewportSize(viewport); await open(page)
    const before = await ok(await page.request.get('/api/payment-batch'))
    await page.getByLabel('Choose expected file', { exact: true }).setInputFiles(fixture('expected-payments.xlsx'))
    await page.getByLabel('Choose actual file', { exact: true }).setInputFiles(fixture('actual-payments.pdf'))
    await expect(page.getByRole('region', { name: 'Actual file', exact: true })).toContainText('5 extracted / entered rows')
    await review(page, 'Expected'); await review(page, 'Actual')
    const pending = page.waitForResponse(r => r.url().endsWith('/api/file-comparison/compare'))
    await page.getByRole('button', { name: 'Compare reviewed files', exact: true }).click()
    const response = await ok(await pending)
    expect(response.summary).toEqual({ difference: 1, ambiguous: 3, missing_actual: 1, unexpected_actual: 1, needs_review: 0, matched: 1 })
    await expect(page.getByText('Actual is 5.00 AUD less than expected.', { exact: true })).toBeVisible()
    await expect(page.getByText('PS Code differs: expected 00125; actual 99999.', { exact: true })).toBeVisible()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export CSV report', exact: true }).click()
    await (await downloadPromise).saveAs(info.outputPath('comparison.csv'))
    await page.getByText('Pair rows manually / compare a group', { exact: true }).click()
    await page.getByRole('listbox', { name: 'Expected rows', exact: true }).selectOption('f0:sheet-0-5')
    await page.getByRole('listbox', { name: 'Actual rows', exact: true }).selectOption(['f0:pdf-1-4', 'f0:pdf-1-5'])
    await page.getByLabel('Why these rows belong together', { exact: true }).fill('Two synthetic instalments for the same obligation, checked against both sources.')
    const regrouped = page.waitForResponse(r => r.url().endsWith('/api/file-comparison/compare'))
    await page.getByRole('button', { name: 'Apply group and compare', exact: true }).click()
    const grouped = await ok(await regrouped)
    expect(grouped.summary.needs_review).toBe(1)
    expect(grouped.summary.ambiguous).toBe(0)
    const group = grouped.rows.find((row: { method: string }) => row.method === 'manual')
    expect(group.difference).toBe('0.00'); expect(group.actual_amount).toBe('300.00')
    await expect(page.getByText('Grouped totals only; confirm instalments or the split between individual obligations.', { exact: true })).toBeVisible()
    await page.getByText('Pair rows manually / compare a group', { exact: true }).click()
    await page.getByRole('heading', { name: '3. Match and compare', exact: true }).scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.screenshot({ path: info.outputPath('comparison-results.png'), fullPage: true })
    await page.locator('.file-results').screenshot({ path: info.outputPath('comparison-detail.png') })
    const after = await ok(await page.request.get('/api/payment-batch'))
    expect(after.payments).toEqual(before.payments)
    expect(after.cases_without_payment).toEqual(before.cases_without_payment)
  })
}

test('500 rows compare together and source edits require fresh review', async ({ page }, info) => {
  test.setTimeout(90_000); await open(page)
  const csv = 'Payment ID,Amount,Currency,Amount Basis,PS Code,Chartfield\n' + Array.from({ length: 500 }, (_, i) => `P-${i},0.10,AUD,above_ea,00125,FUND-A`).join('\n')
  for (const side of ['expected', 'actual'] as const) await page.getByLabel(`Choose ${side} file`, { exact: true }).setInputFiles({ name: `${side}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await review(page, 'Expected'); await review(page, 'Actual')
  const compared = page.waitForResponse(r => r.url().endsWith('/api/file-comparison/compare'))
  await page.getByRole('button', { name: 'Compare reviewed files', exact: true }).click()
  expect((await ok(await compared)).summary.matched).toBe(500)
  await expect(page.getByRole('status')).toContainText('Compared 500 expected rows and 500 actual rows.')
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('matched')
  await expect(page.locator('.file-result-list > li')).toHaveCount(25)
  await page.screenshot({ path: info.outputPath('500-row-results.png'), fullPage: true })
  await page.getByRole('region', { name: 'Expected file', exact: true }).getByText(/^Reviewed ·/).click()
  await page.getByLabel('Expected CSV Amount column', { exact: true }).selectOption('')
  await expect(page.getByRole('button', { name: 'Compare reviewed files', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Export CSV report', exact: true })).toHaveCount(0)
})

test('scan-only PDF is explicit and can be transcribed without invented values', async ({ page }) => {
  await open(page)
  await page.getByLabel('Choose actual file', { exact: true }).setInputFiles(fixture('scan-without-text.pdf'))
  const actual = page.getByRole('region', { name: 'Actual file', exact: true })
  await expect(actual).toContainText('Page 1 has no embedded text.')
  await expect(actual.getByRole('checkbox', { name: /I checked all pages/ })).toBeDisabled()
  await actual.getByRole('button', { name: 'Add a row from the source', exact: true }).click()
  await expect(actual).toContainText('1 extracted / entered rows')
  const forbidden = await page.request.post('/api/file-comparison/compare', { headers: await writeHeaders(page), data: { expected: { reviewed: false } } })
  expect(forbidden.status()).toBe(422)
})

test('a shared ticket and equal summary total cannot establish an individual payment', async ({ page }) => {
  await open(page)
  const header = 'Ticket,Value,Currency,Amount Basis,PS Code,Chartfield\n'
  for (const side of ['Expected', 'Actual'] as const) {
    const panel = page.getByRole('region', { name: `${side} file`, exact: true })
    await panel.getByLabel(`Choose ${side.toLowerCase()} file`).setInputFiles({
      name: `${side}.csv`, mimeType: 'text/csv', buffer: Buffer.from(header + 'REF-1,400.00,AUD,above_ea,00125,FUND-A'),
    })
    await panel.getByLabel(`${side} CSV Payment reference column`).selectOption('0')
    await panel.getByLabel(`${side} CSV Amount column`).selectOption('1')
    if (side === 'Actual') await panel.getByLabel('Amounts in this file').selectOption('summary')
    await panel.getByRole('checkbox', { name: /I checked all pages/ }).check()
  }
  const match = page.getByRole('region', { name: 'File comparison', exact: true })
  await match.getByText('Matching options', { exact: true }).click()
  await match.getByRole('checkbox', { name: 'Payment ID', exact: true }).uncheck()
  await match.getByRole('checkbox', { name: 'Payment reference', exact: true }).check()
  await match.getByRole('button', { name: 'Compare reviewed files' }).click()
  await expect(match.getByText(/The actual source includes a summary total/)).toBeVisible()
  await expect(match.getByText(/Not comparable/)).toBeVisible()
  const report = page.waitForEvent('download')
  await match.getByRole('button', { name: 'Export CSV report' }).click()
  expect((await report).suggestedFilename()).toBe('payment-file-comparison.csv')
})

test('one upload batch pairs ID-only and reference-only rows and keeps the one-cent variance', async ({ page }) => {
  await open(page)
  for (const side of ['Expected', 'Actual'] as const) {
    const panel = page.getByRole('region', { name: `${side} file`, exact: true })
    const amount = side === 'Actual' ? '399.99' : '400.00'
    const csv = `Payment ID,Payment Reference,Amount,Currency,Amount Basis,PS Code,Chartfield\nP-A,,400.00,AUD,above_ea,PS-A,FUND-A\n,REF-B,${amount},AUD,above_ea,PS-B,FUND-B`
    await panel.getByLabel(`Choose ${side.toLowerCase()} file`).setInputFiles({ name: `${side}.csv`, mimeType: 'text/csv', buffer: Buffer.from(csv) })
    if (side === 'Actual') await panel.getByLabel('Amounts in this file').selectOption('payment')
    await panel.getByRole('checkbox', { name: /I checked all pages/ }).check()
  }
  await page.getByRole('button', { name: 'Compare reviewed files' }).click()
  const result = page.getByRole('region', { name: 'File comparison' })
  await expect(result.getByRole('status')).toContainText('1 matched; 1 result needs attention')
  await expect(result.locator('.file-result')).toHaveCount(1)
  await expect(result.locator('.file-result')).toContainText('REF-B')
  await expect(result.locator('.file-result')).toContainText('-0.01 AUD')
  await result.getByRole('combobox', { name: 'Show', exact: true }).selectOption('all')
  await expect(result.locator('.file-result')).toHaveCount(2)
})
