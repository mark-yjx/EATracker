import { fillNote, expectNote } from './case-ui.ts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { allocatePaymentToCase } from './payment-allocation.ts'
import { ok, setupCalculatedCase, signIn, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'

async function selectLine(panel: Locator, line: number) {
  const select = panel.getByRole('combobox', { name: 'Allocation line to edit', exact: true })
  if (await select.isVisible()) await select.selectOption(String(line - 1))
  else {
    const button = panel.getByRole('button', { name: `Edit allocation line ${line}`, exact: true })
    await button.click()
    await expect(button).toHaveAttribute('aria-current', 'true')
    await expect.poll(() => button.evaluate(node => { const item = node.getBoundingClientRect(), list = node.parentElement!.getBoundingClientRect(); return item.top >= list.top - 1 && item.bottom <= list.bottom + 1 })).toBe(true)
  }
}

async function expectEditorFits(page: Page, panel: Locator, line: number, count: number) {
  // Below 600 px high the amounts stay visible, so the work area scrolls; each control must still be reachable.
  await expect(panel.locator('.workflow-line')).toHaveCount(1)
  const controls = [
    panel.getByRole('button', { name: new RegExp(`^Case ${line} `) }),
    panel.getByLabel(`Allocation amount ${line} (AUD)`, { exact: true }),
    panel.getByLabel(`Attribution basis ${line}`, { exact: true }),
    panel.locator(`[data-note-label="Attribution evidence ${line}"] button`),
    panel.locator('[data-note-label="Whole-group reason"] button'),
    panel.getByRole('button', { name: `Check all ${count} lines`, exact: true }),
    panel.getByRole('button', { name: 'Add allocation line', exact: true }),
  ]
  for (const control of controls) {
    // Focus as a keyboard user would, then let the page keep the field clear of the action bar (next frame).
    await control.evaluate(node => new Promise(done => { if (!node.closest('.case-form-actions')) (node as HTMLElement).focus(); requestAnimationFrame(() => requestAnimationFrame(done)) }))
    await expect(control).toBeVisible()
    const box = await control.evaluate(node => {
      const r = node.getBoundingClientRect(), footer = node.closest('.journey-current')!.querySelector('.case-form-actions')!.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return { inside: r.top >= 0 && r.bottom <= (node.closest('.case-form-actions') ? innerHeight : footer.top) + 1 && r.left >= 0 && r.right <= innerWidth + 1, reachable: node === hit || node.contains(hit) }
    })
    expect(box, await control.getAttribute('aria-label')).toEqual({ inside: true, reachable: true })
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
}

test('twelve allocations keep one complete editor in view, retain edits and confirm the whole group', async ({ page }, info) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(12_000)
  process.env.PHASE3_USER ??= 'ci-e2e-ops'
  process.env.PHASE3_PASSWORD ??= 'synthetic-ci-e2e-only'
  await signIn(page)
  const records = []
  for (let index = 0; index < 13; index++) records.push(await setupCalculatedCase(page, randomUUID()))
  const source = await uploadFinalPayment(page, records[0], randomUUID(), '1600.00')
  const headers = await writeHeaders(page)
  await allocatePaymentToCase(page.request, headers, source.paymentId, records[0].id, '400.00')
  const snapshot = await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))
  const draft = randomUUID()
  const lines = records.slice(0, 12).map((record, index) => ({ case_id: record.id, amount: '100.00', attribution: `Synthetic ledger line ${index + 1} identifies this Case.` }))
  await ok(await page.request.put(`/api/actual-payments/${source.paymentId}/allocation-drafts/${draft}`, { headers, data: {
    expected_version: 0, operation_id: randomUUID(), fields: { source_token: snapshot.source_token, allocation_version: snapshot.version, currency: 'AUD', lines, reason: 'Split the retained payment across twelve evidenced Cases.' },
  } }))
  let writes = 0
  page.on('request', request => { if (/\/workflow\/confirm$/.test(new URL(request.url()).pathname) && request.method() !== 'GET') writes++ })
  const url = `/cases/${records[0].id}?payment_source=${source.paymentId}`
  const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
  for (const [width, height] of [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844], [360, 640], [320, 568]]) {
    await page.setViewportSize({ width, height })
    await page.goto(url)
    await page.getByRole('button', { name: 'Check payment', exact: true }).click()
    await expect(panel.getByRole('button', { name: 'Check all 12 lines', exact: true })).toBeEnabled()
    for (const line of [1, 6, 12]) {
      await selectLine(panel, line)
      await expectEditorFits(page, panel, line, 12)
    }
    await panel.getByLabel('Allocation amount 12 (AUD)', { exact: true }).fill('100.01')
    await selectLine(panel, 1)
    await selectLine(panel, 12)
    await expect(panel.getByLabel('Allocation amount 12 (AUD)', { exact: true })).toHaveValue('100.01')
    await panel.getByLabel('Allocation amount 12 (AUD)', { exact: true }).fill('100.00')
    await page.screenshot({ path: info.outputPath(`twelve-lines-${width}x${height}.png`) })

    await panel.getByRole('button', { name: 'Add allocation line', exact: true }).click()
    await expectEditorFits(page, panel, 13, 13)
    await page.screenshot({ path: info.outputPath(`new-line-${width}x${height}.png`) })
    await panel.getByRole('button', { name: /^Case 13 / }).click()
    const picker = panel.getByRole('dialog', { name: 'Choose Case 13', exact: true })
    await expect(picker.getByRole('searchbox', { name: 'Search cases', exact: true })).toBeFocused()
    const bounds = await picker.evaluate(node => { const r = node.getBoundingClientRect(); const footer = node.closest('.journey-current')!.querySelector('.case-form-actions')!.getBoundingClientRect(); return r.top >= 0 && r.bottom <= footer.top && r.left >= 0 && r.right <= innerWidth })
    expect(bounds).toBe(true)
    await picker.getByRole('button', { name: 'Close case picker', exact: true }).focus()
    await page.keyboard.press('Tab')
    await expect(picker.getByRole('searchbox')).toBeFocused()
    await picker.getByRole('searchbox').fill(`#${records[12].id}`)
    await picker.getByRole('button', { name: new RegExp(`^#${records[12].id} ·`) }).click()
    await panel.getByLabel('Allocation amount 13 (AUD)', { exact: true }).fill('20.00')
    await fillNote(panel, 'Attribution evidence 13', 'Synthetic additional ledger item.')
    await expectEditorFits(page, panel, 13, 13)
    await selectLine(panel, 1)
    await selectLine(panel, 13)
    await expectNote(page, 'Attribution evidence 13', 'Synthetic additional ledger item.')
    await panel.getByRole('button', { name: 'Remove line 13', exact: true }).click()
    await expectEditorFits(page, panel, 12, 12)

    await selectLine(panel, 6)
    await panel.getByLabel('Allocation amount 6 (AUD)', { exact: true }).fill('')
    await selectLine(panel, 1)
    await panel.getByRole('button', { name: 'Check all 12 lines', exact: true }).click()
    await expect(panel.getByLabel('Allocation amount 6 (AUD)', { exact: true })).toBeFocused()
    await expectEditorFits(page, panel, 6, 12)
    await expect(panel.getByRole('alert')).toContainText('Enter a positive amount')
    await panel.getByLabel('Allocation amount 6 (AUD)', { exact: true }).fill('100.00')
    expect(writes).toBe(0)
    expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('400.00')
    await page.getByRole('button', { name: 'Record payment', exact: true }).first().click()
    await page.getByRole('button', { name: 'Check payment', exact: true }).click()
    await expect(panel.getByLabel('Allocation amount 6 (AUD)', { exact: true })).toHaveValue('100.00')
  }
  const saveRequest = page.waitForRequest(request => request.method() === 'PUT' && request.url().includes('/workflow/'))
  await panel.getByRole('button', { name: 'Check all 12 lines', exact: true }).click()
  const payload = (await saveRequest).postDataJSON()
  expect(payload.lines).toHaveLength(12)
  expect(payload.lines.map((line: { case_id: number }) => line.case_id)).toEqual(records.slice(0, 12).map(record => record.id))
  const confirmation = page.getByRole('dialog', { name: 'Check allocation', exact: true })
  await expect(confirmation).toBeVisible()
  const commit = confirmation.getByRole('button', { name: 'Confirm allocation', exact: true })
  await expect(commit).toBeDisabled()
  expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('400.00')
  await confirmation.getByLabel('I reviewed the full source balance and every affected Case.', { exact: true }).check()
  await commit.click()
  await expect(confirmation).toHaveCount(0)
  const result = await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))
  expect(result.allocated).toBe('1200.00')
  expect(result.lines).toHaveLength(12)
  await info.attach('multi-allocation-result', { body: JSON.stringify({ case_ids: records.map(record => record.id), source: source.paymentId, allocated: result.allocated, lines: result.lines.length }), contentType: 'application/json' })
})
