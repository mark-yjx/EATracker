import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openAppArea } from './app-navigation.ts'
import { openCasePanel, openPaymentTask } from './case-ui.ts'
import { ok, setupCalculatedCase, signIn, uploadFinalPayment } from './phase3-release-helpers.ts'

test.beforeEach(async ({ page }) => {
  if (process.env.BROWSER_COVERAGE_DIR) await page.coverage.startJSCoverage({ resetOnNavigation: false })
})
test.afterEach(async ({ page }, info) => {
  const directory = process.env.BROWSER_COVERAGE_DIR
  if (!directory) return
  mkdirSync(directory, { recursive: true })
  const entries = await page.coverage.stopJSCoverage()
  const retained = entries.filter(entry => entry.url.includes('/assets/') && entry.source).map(entry => {
    const { source, ...counts } = entry
    const sourceId = createHash('sha256').update(source!).digest('hex')
    writeFileSync(join(directory, `${sourceId}.js`), source!)
    return { ...counts, sourceId }
  })
  const id = createHash('sha256').update(`${info.project.name}:${info.titlePath.join('/')}:${info.retry}`).digest('hex')
  writeFileSync(join(directory, `${id}.json`), JSON.stringify({ project: info.project.name, test: info.title, status: info.status, entries: retained }))
})

/** Inspect loaded content and internal controls, not just the document's outer width. */
async function capture(page: Page, info: TestInfo, name: string, region?: Locator) {
  await page.evaluate(() => document.fonts.ready)
  const root = region ?? page.locator('#main-content')
  await expect(root).toBeVisible()
  const metrics = await root.evaluate(element => {
    const visible = (node: HTMLElement) => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    const controls = [...element.querySelectorAll<HTMLElement>('button, select, textarea, input:not([type=hidden])')].filter(visible)
    const clipped = controls.filter(node => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)) return false // Their own editable content may scroll.
      return node.scrollWidth > node.clientWidth + 2 && getComputedStyle(node).textOverflow !== 'ellipsis'
    }).map(node => ({ tag: node.tagName, text: node.textContent?.trim().slice(0, 100), width: node.clientWidth, contentWidth: node.scrollWidth }))
    const bounds = element.getBoundingClientRect()
    return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
      pageWidth: document.documentElement.scrollWidth, clipped,
      root: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
      modal: element.matches('dialog[open]') }
  })
  await info.attach(`${name}-geometry`, { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' })
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: false, scale: 'css', animations: 'disabled' })
  expect.soft(metrics.pageWidth, `${name}: page width`).toBeLessThanOrEqual(metrics.width + 1)
  expect.soft(metrics.clipped, `${name}: clipped controls`).toEqual([])
  if (metrics.modal) {
    expect.soft(metrics.root.left, `${name}: dialog left`).toBeGreaterThanOrEqual(-1)
    expect.soft(metrics.root.right, `${name}: dialog right`).toBeLessThanOrEqual(metrics.width + 1)
    expect.soft(metrics.root.top, `${name}: dialog top`).toBeGreaterThanOrEqual(-1)
    expect.soft(metrics.root.bottom, `${name}: dialog bottom`).toBeLessThanOrEqual(metrics.height + 1)
  }
}

async function reachable(control: Locator) {
  await expect(control).toBeVisible()
  await control.scrollIntoViewIfNeeded()
  await expect.poll(() => control.evaluate(element => {
    const box = element.getBoundingClientRect()
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
    return box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1
      && !!top && (element.contains(top) || top.contains(element))
  })).toBe(true)
}

test('navigation, loaded workspaces and creation dialog fit the viewport', async ({ page }, info) => {
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  await page.goto(`/?view=workspace&show=all&q=${encodeURIComponent(record.subject)}`)
  await expect(page.getByRole('link', { name: record.subject, exact: true })).toBeVisible()
  await capture(page, info, 'workspace')
  await page.getByRole('button', { name: 'New case', exact: true }).click()
  const create = page.getByRole('dialog', { name: 'New payment case', exact: true })
  await capture(page, info, 'create-case', create)
  await reachable(create.getByRole('button', { name: 'Close', exact: true }))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'New case', exact: true })).toBeFocused()
  for (const [area, heading] of [
    ['Reconcile payments', 'Reconcile payments'], ['Upload & compare', 'Create payment requests'],
    ['Payroll calendar', 'Payroll calendar'], ['Reports', 'Reports'], ['Settings & Policies', 'Settings & Policies'],
  ]) {
    await openAppArea(page, area)
    await expect(page.locator('#main-content')).toContainText(heading)
    await expect(page.locator('#main-content .loading-line, #main-content .state-panel .spinner')).toHaveCount(0)
    await capture(page, info, area.toLowerCase().replaceAll(/[^a-z]+/g, '-'))
  }
  await page.getByRole('button', { name: /^Account:/ }).click()
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeVisible()
  await reachable(page.getByRole('menuitem', { name: 'Sign out', exact: true }))
  await capture(page, info, 'account-menu', page.getByRole('menu'))
})

test('payment dialogs, large monetary values and Paid actions remain usable', async ({ page }, info) => {
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  const source = await uploadFinalPayment(page, record, randomUUID(), '123456.78')
  await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'allocate')
  const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
  await panel.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('123456.78')
  await capture(page, info, 'payment-draft')
  await reachable(panel.getByRole('button', { name: 'Check allocation', exact: true }))
  await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
  const check = page.getByRole('dialog', { name: 'Check allocation', exact: true })
  await expect(check.locator('.workflow-impact')).toBeVisible()
  await capture(page, info, 'allocation-check-large', check)
  const cells = await check.locator('.workflow-impact tbody td[data-label]').evaluateAll(nodes => nodes
    .filter(node => /^[−+–-]?\$[\d,.]+$/.test(node.textContent?.trim() ?? '')).map(node => {
      const range = document.createRange(); range.selectNodeContents(node)
      return { text: node.textContent, lines: new Set([...range.getClientRects()].map(box => Math.round(box.top))).size }
    }))
  expect(cells).toHaveLength(4)
  for (const cell of cells) expect.soft(cell.lines, `${cell.text} splits across lines`).toBe(1)
  await page.keyboard.press('Escape')
  await expect(panel.getByRole('button', { name: 'Check allocation', exact: true })).toBeFocused()
  expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('0.00')
  await panel.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('400.00')
  await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
  await check.getByRole('checkbox').check()
  const confirm = check.getByRole('button', { name: 'Confirm allocation', exact: true })
  await reachable(confirm); await confirm.click()
  await expect(check).toHaveCount(0)
  await openPaymentTask(page, 'complete')
  const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await capture(page, info, 'record-payment', completion)
  await completion.getByRole('checkbox').first().check()
  const recordPayment = completion.getByRole('button', { name: 'Record payment', exact: true })
  await reachable(recordPayment); await recordPayment.click()
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
  await capture(page, info, 'paid-actions', completion)
  await reachable(completion.getByRole('button', { name: 'Mark as reconciled', exact: true }))
  await openPaymentTask(page, 'allocate')
  await panel.getByRole('button', { name: 'Allocation options', exact: true }).click()
  const options = page.getByRole('dialog', { name: 'Allocation options', exact: true })
  await capture(page, info, 'allocation-options', options)
  await options.getByRole('button', { name: 'Payment source', exact: true }).click()
  const sourceDialog = page.getByRole('dialog', { name: 'Payment source', exact: true })
  await capture(page, info, 'payment-source', sourceDialog)
  await reachable(sourceDialog.getByRole('button', { name: 'Done', exact: true }))
})

test('Excel and PDF differences, manual pairing and export fit the viewport', async ({ page }, info) => {
  await signIn(page)
  await page.goto('/?view=imports&source=compare')
  const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/file-comparison/${name}`, import.meta.url))
  await page.getByLabel('Choose expected file', { exact: true }).setInputFiles(fixture('expected-payments.xlsx'))
  await page.getByLabel('Choose actual file', { exact: true }).setInputFiles(fixture('actual-payments.pdf'))
  const actual = page.getByRole('region', { name: 'Actual file', exact: true })
  await expect(actual).toContainText('5 extracted / entered rows')
  await page.getByLabel('Amounts in this file').selectOption('payment')
  for (const side of ['Expected', 'Actual']) await page.getByRole('region', { name: `${side} file`, exact: true }).getByRole('checkbox', { name: /I checked all pages/ }).check()
  await capture(page, info, 'compare-reviewed-files')
  await page.getByRole('button', { name: 'Compare reviewed files', exact: true }).click()
  await expect(page.getByText('Actual is 5.00 AUD less than expected.', { exact: true })).toBeVisible()
  await expect(page.getByText('PS Code differs: expected 00125; actual 99999.', { exact: true })).toBeVisible()
  await page.locator('.file-results').scrollIntoViewIfNeeded()
  await capture(page, info, 'all-file-differences')
  const exportReport = page.getByRole('button', { name: 'Export CSV report', exact: true })
  await reachable(exportReport)
  const download = page.waitForEvent('download'); await exportReport.click()
  await (await download).saveAs(info.outputPath('comparison.csv'))
  await page.getByText('Pair rows manually / compare a group', { exact: true }).click()
  await page.getByRole('listbox', { name: 'Expected rows', exact: true }).selectOption('f0:sheet-0-5')
  await page.getByRole('listbox', { name: 'Actual rows', exact: true }).selectOption(['f0:pdf-1-4', 'f0:pdf-1-5'])
  await page.getByLabel('Why these rows belong together', { exact: true }).fill('Two reviewed synthetic instalments for one obligation.')
  await capture(page, info, 'manual-pairing')
  await reachable(page.getByRole('button', { name: 'Apply group and compare', exact: true }))
  await page.getByRole('button', { name: 'Apply group and compare', exact: true }).click()
  await expect(page.getByText('Grouped totals only; confirm instalments or the split between individual obligations.', { exact: true })).toBeVisible()
})
