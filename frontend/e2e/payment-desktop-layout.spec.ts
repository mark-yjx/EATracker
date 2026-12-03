import { expect, test, type Locator } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, openPaymentTask } from './case-ui.ts'
import { ok, setupCalculatedCase, signIn, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'
import { allocatePaymentToCase } from './payment-allocation.ts'

/** Check the content inside the dialog; page scrollWidth alone misses squeezed cells. */
async function tableMetrics(table: Locator) {
  return table.evaluate(element => {
    const wrap = element.closest('.workflow-table-wrap') as HTMLElement
    const header = element.querySelector('thead')!
    const headerHidden = getComputedStyle(header).position === 'absolute'
    const brokenWords: string[] = []
    if (!headerHidden) for (const cell of element.querySelectorAll('thead th')) {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const node = walker.currentNode
        for (const word of (node.textContent ?? '').matchAll(/[A-Za-z]{3,}/g)) {
          const range = document.createRange()
          range.setStart(node, word.index!)
          range.setEnd(node, word.index! + word[0].length)
          const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))
          if (lines.size > 1) brokenWords.push(word[0])
        }
      }
    }
    const money = [...element.querySelectorAll<HTMLElement>('tbody td[data-label]')]
      .filter(cell => /^[−+–-]?\$[\d,.]+$/.test(cell.textContent?.trim() ?? ''))
      .map(cell => {
        const range = document.createRange()
        range.selectNodeContents(cell)
        return { text: cell.textContent, width: cell.getBoundingClientRect().width,
          lines: new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size }
      })
    return { viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      container: wrap.clientWidth, scrollWidth: wrap.scrollWidth,
      rowDisplay: getComputedStyle(element.querySelector('tbody tr')!).display,
      headerHidden, brokenWords, money }
  })
}

// CSS viewport sizes equivalent to a 2560 × 1440 desktop at common display scales.
// This models available layout space; it does not change OS scaling or browser zoom.
for (const desktop of [
  { name: '2k-100', viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 },
  { name: '2k-125', viewport: { width: 2048, height: 1152 }, deviceScaleFactor: 1.25 },
  { name: '2k-150', viewport: { width: 1707, height: 960 }, deviceScaleFactor: 1.5 },
]) test.describe(desktop.name, () => {
  test.use({ viewport: desktop.viewport, deviceScaleFactor: desktop.deviceScaleFactor })

  test('desktop payment dialog keeps headings and monetary columns readable', async ({ page }, info) => {
    test.setTimeout(90_000)
    process.env.PHASE3_USER ??= 'ci-e2e-ops'
    process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
    await signIn(page)
    const record = await setupCalculatedCase(page, randomUUID())
    const source = await uploadFinalPayment(page, record, randomUUID(), '123456.78')
    await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
    await openCasePanel(page, 'case-payment-review')
    await openPaymentTask(page, 'allocate')
    const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
    await panel.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('123456.78')
    await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Check allocation', exact: true })
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.workflow-impact')).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const metrics = await tableMetrics(dialog.locator('.workflow-impact'))
    await info.attach('table-layout', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' })
    await page.screenshot({ path: info.outputPath('desktop-dialog.png') })
    await dialog.screenshot({ path: info.outputPath('dialog-detail.png') })
    expect.soft(metrics.scrollWidth, 'the table must fit inside the dialog').toBeLessThanOrEqual(metrics.container + 1)
    expect.soft(metrics.brokenWords, 'column headings must not break inside words').toEqual([])
    expect(metrics.money).toHaveLength(4)
    for (const value of metrics.money) expect.soft(value.lines, `${value.text} must stay on one line`).toBe(1)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(panel.getByRole('button', { name: 'Check allocation', exact: true })).toBeFocused()
    expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('0.00')
  })

  test('desktop payment-adjacent dialogs and Paid step stay readable', async ({ page }, info) => {
    test.setTimeout(90_000)
    process.env.PHASE3_USER ??= 'ci-e2e-ops'
    process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
    await signIn(page)
    const record = await setupCalculatedCase(page, randomUUID())
    const source = await uploadFinalPayment(page, record, randomUUID())
    const capture = async (name: string, region: Locator) => {
      await expect(region).toBeVisible()
      await page.evaluate(() => document.fonts.ready)
      await region.screenshot({ path: info.outputPath(`${name}.png`) })
      const overflow = await region.evaluate(root => [...root.querySelectorAll<HTMLElement>('input,select,button,table,.workflow-line,.workflow-summary')]
        .filter(element => element.checkVisibility() && element.scrollWidth > element.clientWidth + 2)
        .map(element => ({ element: element.tagName, text: element.textContent?.slice(0, 100), width: element.clientWidth, scrollWidth: element.scrollWidth })))
      await info.attach(name, { body: JSON.stringify(overflow, null, 2), contentType: 'application/json' })
      expect.soft(overflow, `${name} has clipped controls or content`).toEqual([])
    }
    await page.goto(`/?view=workspace&queue=sources&source_view=all&payment_id=${source.paymentId}`)
    const workspace = page.getByRole('dialog', { name: 'Allocation workspace', exact: true })
    await expect(workspace.getByRole('button', { name: 'Allocation options', exact: true })).toBeVisible()
    await capture('allocation-workspace', workspace)
    await workspace.getByRole('button', { name: 'Allocation options', exact: true }).click()
    const options = page.getByRole('dialog', { name: 'Allocation options', exact: true })
    await capture('allocation-options', options)
    await options.getByRole('button', { name: 'Payment source', exact: true }).click()
    await capture('payment-source', page.getByRole('dialog', { name: 'Payment source', exact: true }))
    await page.getByRole('dialog', { name: 'Payment source', exact: true }).getByRole('button', { name: 'Done', exact: true }).click()
    await page.keyboard.press('Escape')
    await expect(workspace).toHaveCount(0)
    await allocatePaymentToCase(page.request, await writeHeaders(page), source.paymentId, record.id, '400.00')
    await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
    await openCasePanel(page, 'case-payment-review')
    await openPaymentTask(page, 'complete')
    const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
    await expect(completion.getByRole('checkbox').first()).toBeVisible()
    await capture('record-payment', completion)
    await completion.getByRole('checkbox').first().check()
    await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
    await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Paid')
    await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeVisible()
    await capture('paid-reconcile', completion)
    await openPaymentTask(page, 'allocate')
    await page.getByRole('region', { name: 'Source allocation', exact: true }).getByRole('button', { name: 'Allocation options', exact: true }).click()
    await page.getByRole('dialog', { name: 'Allocation options', exact: true }).getByRole('button', { name: 'Recheck evidence', exact: true }).click()
    await capture('recheck-evidence', page.getByRole('dialog', { name: 'Recheck evidence', exact: true }))
  })
})
