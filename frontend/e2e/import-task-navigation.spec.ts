import { expect, test } from '@playwright/test'
import { signIn } from './phase3-release-helpers.ts'
import { expectFits } from './page-ready.ts'

test.beforeEach(() => { process.env.PHASE3_USER ??= 'ci-e2e-ops'; process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only' })

for (const width of [1707, 390, 320]) test(`import tasks have readable descriptions and reachable destinations at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 960 })
  await signIn(page)
  await page.goto('/?view=imports')
  const nav = page.getByRole('navigation', { name: 'Import sources' })
  await expect(nav.getByRole('link')).toHaveCount(4)
  for (const [label, source] of [['Create payment requests', ''], ['Review incoming emails', 'email'], ['Record actual payments', 'payments'], ['Compare source files', 'compare']]) {
    await nav.getByRole('link', { name: label, exact: true }).click()
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page')
    expect(new URL(page.url()).searchParams.get('source') ?? '').toBe(source)
    await expectFits(page)
  }
  const contrast = await nav.locator('.import-task-copy strong, .import-task-copy>span').evaluateAll(elements => elements.map(element => {
    const rgb = (value: string) => value.match(/[\d.]+/g)!.map(Number)
    const luminance = (color: number[]) => color.slice(0, 3).map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0)
    let parent: Element | null = element, background = [255, 255, 255]
    while (parent) { const color = rgb(getComputedStyle(parent).backgroundColor); if (color.length === 3 || color[3] === 1) { background = color; break }; parent = parent.parentElement }
    const style = getComputedStyle(element), fg = luminance(rgb(style.color)), bg = luminance(background)
    return { text: element.textContent, ratio: (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05), font: parseFloat(style.fontSize), clipped: (element as HTMLElement).scrollWidth > element.clientWidth + 1 }
  }))
  await info.attach('task-text-contrast', { body: JSON.stringify(contrast, null, 2), contentType: 'application/json' })
  for (const item of contrast) { expect(item.ratio, item.text ?? '').toBeGreaterThanOrEqual(4.5); expect(item.font).toBeGreaterThanOrEqual(13); expect(item.clipped).toBe(false) }
  const first = nav.getByRole('link', { name: 'Create payment requests', exact: true })
  await first.focus(); await page.keyboard.press('Tab')
  await expect(nav.getByRole('link', { name: 'Review incoming emails', exact: true })).toBeFocused()
  await page.screenshot({ path: info.outputPath('import-task-navigation.png'), fullPage: true })
})

for (const width of [1707, 390]) test(`multiple source files preserve provenance and expose cross-file duplicates at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 960 }); await signIn(page); await page.goto('/?view=imports&source=compare')
  const header = 'Payment ID,Amount,Currency,Amount basis,PS Code,Chartfield\n'
  const csv = (rows: string[]) => header + rows.map(row => `${row},AUD,above_ea,00125,FUND-A`).join('\n')
  const sources = [
    { side: 'expected', number: 1, name: 'cview.csv', body: csv(['P-1,100.00', 'P-DUP,200.00']) },
    { side: 'expected', number: 2, name: 'tracker.csv', body: csv(['P-2,300.00', 'P-DUP,200.00', 'P-MISSING,50.00']) },
    { side: 'actual', number: 1, name: 'payroll-a.csv', body: csv(['P-2,295.00', 'P-DUP,200.00']) },
    { side: 'actual', number: 2, name: 'payroll-b.csv', body: csv(['P-1,100.00']) },
  ]
  for (const source of sources) {
    if (source.number > 1) await page.getByRole('button', { name: `Add another ${source.side} file` }).click()
    const label = source.side === 'expected' ? 'Expected' : 'Actual'
    const panel = page.getByRole('region', { name: `${label} file${source.number > 1 ? ' ' + source.number : ''}`, exact: true })
    await panel.getByLabel(`Choose ${source.side} file`, { exact: true }).setInputFiles({ name: source.name, mimeType: 'text/csv', buffer: Buffer.from(source.body) })
    if (source.side === 'actual') await panel.getByLabel('Amounts in this file').selectOption('payment')
    await panel.getByRole('checkbox', { name: /I checked all pages/ }).check()
  }
  const response = page.waitForResponse(response => response.url().endsWith('/api/file-comparison/compare'))
  await page.getByRole('button', { name: 'Compare reviewed files' }).click()
  const body = await (await response).json()
  expect(body.summary).toMatchObject({ matched: 1, difference: 1, ambiguous: 3, missing_actual: 1 })
  expect(body.expected_count).toBe(5); expect(body.actual_count).toBe(3)
  const difference = page.locator('.file-result.is-difference')
  await expect(difference).toContainText('tracker.csv'); await expect(difference).toContainText('payroll-a.csv')
  await expect(difference).toContainText('-5.00')
  await expect(page.locator('.file-result.is-ambiguous')).toHaveCount(3)
  await expectFits(page)
  await page.locator('.file-results').screenshot({ path: info.outputPath('multiple-file-results.png') })
  const download = page.waitForEvent('download'); await page.getByRole('button', { name: 'Export CSV report' }).click()
  const file = await download; await file.saveAs(info.outputPath('multiple-file-report.csv'))
  await page.getByRole('button', { name: 'Remove expected file 2' }).click()
  await expect(page.getByRole('button', { name: 'Export CSV report' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Expected file 2', exact: true })).toHaveCount(0)
})
