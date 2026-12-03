import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { fillNote, expectNote } from '../e2e/case-ui.ts'

for (const [scenario, heading, actual, variance] of [
  ['under', 'Below expected', '$390.00', '−$10.00'],
  ['equal', 'Amounts match', '$400.00', '$0.00'],
  ['over', 'Above expected', '$410.00', '+$10.00'],
  ['missing', 'No payment in complete coverage', '$0.00', '−$400.00'],
  ['unknown', 'Comparison not available', 'Not available', 'Not available'],
  ['basis', 'Comparison not available', '$390.00', 'Not available'],
  ['partial', 'Awaiting complete coverage', '$200.00', 'Not available'],
  ['ambiguous', 'Match needs review', 'Not available', 'Not available'],
]) {
  test(`comparison makes the ${scenario} finding and its limits explicit`, async ({ page }) => {
    const requests: string[] = []
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()) })
    await page.goto(`/review/reconciliation?scenario=${scenario}`)
    const panel = page.getByRole('region', { name: 'Expected, actual & variance' })
    await expect(panel.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await expect(panel.locator('.reconciliation-amounts>div').nth(1).locator('dd')).toHaveText(actual)
    await expect(panel.locator('.reconciliation-variance dd')).toHaveText(variance)
    await expect(page.getByText('This preview uses synthetic data.', { exact: false })).toBeVisible()
    await expect(panel.getByRole('button', { name: /confirm|resolve|save/i })).toHaveCount(0)
    expect(requests).toEqual([])
  })
}

test('source disclosure distinguishes included, candidate and excluded rows without silently allocating', async ({ page }) => {
  await page.goto('/review/reconciliation?scenario=under')
  await page.getByText('Inspect source payment rows', { exact: false }).click()
  const sources = page.locator('.reconciliation-sources')
  await expect(sources.getByText('Included in actual', { exact: true })).toHaveCount(2)
  await expect(sources.getByText('Excluded — not counted', { exact: true })).toHaveCount(1)
  await expect(sources).toContainText('Synthetic October supplement sample.csv · row 11')
  await expect(sources.getByRole('checkbox')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Scenario', exact: true }).selectOption('ambiguous')
  await expect(sources.getByText('Candidate — not counted', { exact: true })).toBeVisible()
  await expect(page.locator('.reconciliation-variance dd')).toHaveText('Not available')
})

test('loading, load failure, unavailable and stale views never claim a successful current comparison', async ({ page }) => {
  await page.goto('/review/reconciliation?scenario=loading')
  await expect(page.getByRole('status')).toHaveText('Loading payment comparison…')
  await expect(page.getByRole('button', { name: 'Refresh comparison' })).toBeDisabled()
  await page.getByRole('combobox', { name: 'Scenario', exact: true }).selectOption('error')
  await expect(page.getByRole('alert')).toContainText('Could not load the comparison')
  await page.getByRole('button', { name: 'Refresh comparison' }).click()
  await expect(page.getByRole('heading', { name: 'Below expected', exact: true })).toBeVisible()
  await page.getByRole('combobox', { name: 'Scenario', exact: true }).selectOption('unavailable')
  await expect(page.getByRole('heading', { name: 'Comparison not available', exact: true })).toBeVisible()
  await expect(page.locator('.reconciliation-amounts')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Scenario', exact: true }).selectOption('stale')
  await expect(page.getByRole('alert')).toContainText('Earlier result')
  await expect(page.getByRole('heading', { name: 'Earlier finding: Below expected' })).toBeVisible()
})

test('the comparison and evidence fit small screens and a narrow workspace column', async ({ page }, testInfo) => {
  await page.goto('/review/reconciliation?scenario=long')
  await page.getByText('Inspect source payment rows', { exact: false }).click()
  await page.getByText('Comparison basis & recorded run', { exact: true }).click()
  for (const width of [1440, 1100, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(page.locator('.reconciliation-amounts>div').first().locator('dd')).toHaveText('$999,999,980,000.00')
    const overflow = await page.locator('.reconciliation-review-panel').evaluate(panel =>
      [...panel.querySelectorAll<HTMLElement>('dd,p,summary,h2,h3,h4,strong,small,.reconciliation-tag')]
        .filter(element => element.scrollWidth > element.clientWidth + 1)
        .map(element => ({ text: element.textContent, width: element.clientWidth, scroll: element.scrollWidth })))
    expect(overflow, `Viewport ${width}`).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.locator('.reconciliation-review-panel').screenshot({ path: testInfo.outputPath(`comparison-${width}.png`) })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('combobox', { name: 'Panel width', exact: true }).selectOption('520')
  const cards = await page.locator('.reconciliation-amounts>div').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().top))
  expect(cards[1]).toBeGreaterThan(cards[0])
  expect(cards[2]).toBeGreaterThan(cards[1])
})

test('evidence disclosures work from the keyboard with visible focus', async ({ page }) => {
  await page.goto('/review/reconciliation?scenario=under')
  const summary = page.locator('.reconciliation-sources summary')
  await summary.focus()
  await expect(summary).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.reconciliation-sources').getByText('SYN-ROW-003', { exact: true })).toBeVisible()
  expect(await summary.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe('none')
  await page.keyboard.press('Enter')
  await expect(page.locator('.reconciliation-sources ul')).not.toBeVisible()
})

async function followUp(page: Page, mode = 'normal') {
  await page.goto('/review/reconciliation?scenario=under')
  await page.getByRole('combobox', { name: 'Preview save outcome' }).selectOption(mode)
  await page.getByRole('combobox', { name: 'Follow-up status', exact: true }).selectOption('awaiting_payment')
  await fillNote(page, 'Investigation note', 'Finance confirmed a supplementary payment is being arranged. Follow up next week.')
  await page.getByLabel('Finance contact or team', { exact: true }).fill('Synthetic finance operations')
  await page.getByLabel('Evidence reference', { exact: true }).fill('SYN-CORR-001; source rows 3 and 8')
}

for (const outcome of ['normal', 'lost', 'denied']) {
  test(`rich editor preserves typing, middle edits and formatting during ${outcome} save`, async ({ page }) => {
    const requests: string[] = []
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()) })
    await page.goto('/review/reconciliation?scenario=under')
    await page.getByRole('combobox', { name: 'Preview save outcome' }).selectOption(outcome)
    await page.getByRole('button', { name: 'Add Investigation note', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Investigation note', exact: true })
    const note = editor.getByRole('textbox', { name: 'Investigation note', exact: true })
    await note.pressSequentially('Asked payroll to check the short payment')
    await expect(note).toHaveValue('Asked payroll to check the short payment')
    for (const _ of 'to check the short payment') await note.press('ArrowLeft')
    await note.pressSequentially('today ')
    const expected = 'Asked payroll today to check the short payment'
    await expectNote(page, 'Investigation note', expected)
    await note.press('ControlOrMeta+a')
    await page.getByRole('button', { name: 'Bold', exact: true }).click()
    await expect(note).toHaveValue(`**${expected}**`)
    await editor.getByRole('tab', { name: 'Preview', exact: true }).click()
    await expect(editor.locator('.editor-preview strong')).toHaveText(expected)
    await editor.getByRole('button', { name: 'Done', exact: true }).click()
    await page.getByLabel('Evidence reference', { exact: true }).fill('Synthetic correspondence 42')
    await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
    if (outcome === 'denied') {
      await expect(page.getByRole('status')).toContainText('Your access changed')
      await expectNote(page, 'Investigation note', `**${expected}**`)
      await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
    } else {
      if (outcome === 'lost') {
        await expect(page.getByRole('status')).toContainText('save outcome is not confirmed')
        await expectNote(page, 'Investigation note', `**${expected}**`)
        await page.getByRole('button', { name: 'Check latest investigation' }).click()
      }
      await expect(page.getByRole('status')).toContainText('Investigation recorded')
      await expectNote(page, 'Investigation note', '')
      await expect(page.locator('.reconciliation-investigation-history .note-content strong')).toHaveText(expected)
      await expect(page.locator('.reconciliation-investigation-history>li')).toHaveCount(1)
    }
    expect(requests).toEqual([])
  })
}

test('recording finance follow-up retains the discrepancy and the original findings', async ({ page }) => {
  await followUp(page)
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Investigation recorded')
  await expect(page.locator('.reconciliation-investigation-history li')).toHaveCount(1)
  await expect(page.locator('.reconciliation-investigation-history')).toContainText('SYN-CORR-001')
  await expect(page.locator('.reconciliation-investigation-history')).toContainText('Synthetic Operations reviewer')
  await expect(page.locator('.reconciliation-investigation-history')).toContainText('SYNTHETIC-RUN-07 · version 2')
  await expect(page.locator('.reconciliation-variance dd')).toHaveText('−$10.00')
  await expect(page.getByRole('heading', { name: 'Below expected', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: /reconcile|resolve|approve/i })).toHaveCount(0)
})

test('finance follow-up validation focuses the missing note and requires a contact and evidence', async ({ page }) => {
  await page.goto('/review/reconciliation?scenario=under')
  await page.getByRole('combobox', { name: 'Follow-up status', exact: true }).selectOption('awaiting_finance')
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  const noteTrigger = page.getByRole('button', { name: 'Add Investigation note', exact: true })
  await expect(noteTrigger).toBeFocused()
  await expect(noteTrigger).toHaveAttribute('aria-invalid', 'true')
  await expect(page.getByText('Name the finance contact or team responsible for the follow-up.')).toBeVisible()
  await expect(page.getByText('Add a source row, correspondence reference or other evidence.')).toBeVisible()
  await expect(page.locator('.reconciliation-investigation-history li')).toHaveCount(0)
  await noteTrigger.click()
  await expect(page.getByRole('dialog', { name: 'Investigation note', exact: true })).toBeVisible()
})

test('a concurrent update preserves the draft and requires a review before resubmission', async ({ page }) => {
  await followUp(page, 'conflict')
  const note = page.locator('[data-note-label="Investigation note"] .note-field-validity')
  const draft = await note.inputValue()
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('changed while you were editing')
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Check latest investigation' }).click()
  await expectNote(page, 'Investigation note', draft)
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'I have reviewed the latest history' }).click()
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.locator('.reconciliation-investigation-history li')).toHaveCount(1)
  await expectNote(page, 'Investigation note', '')
})

test('a lost save acknowledgement is recovered by reading history without recording twice', async ({ page }) => {
  await followUp(page, 'lost')
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('save outcome is not confirmed')
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Check latest investigation' }).click()
  await expect(page.getByRole('status')).toContainText('Investigation recorded')
  await expect(page.locator('.reconciliation-investigation-history li')).toHaveCount(1)
  await expectNote(page, 'Investigation note', '')
})

test('revoked write access and stale comparisons prevent follow-up writes', async ({ page }) => {
  await followUp(page, 'denied')
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Your access changed')
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await expect(page.locator('.reconciliation-investigation-history li')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Scenario', exact: true }).selectOption('stale')
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
})

test('a new comparison run does not silently attach an existing draft to different evidence', async ({ page }) => {
  await followUp(page)
  const note = page.locator('[data-note-label="Investigation note"] .note-field-validity')
  const draft = await note.inputValue()
  await page.getByRole('button', { name: 'Simulate new comparison' }).click()
  await expect(page.getByRole('status')).toContainText('comparison run changed')
  await expectNote(page, 'Investigation note', draft)
  await expect(page.getByRole('button', { name: 'Record investigation', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Check latest investigation' }).click()
  await page.getByRole('button', { name: 'I have reviewed the latest history' }).click()
  await page.getByRole('button', { name: 'Record investigation', exact: true }).click()
  await expect(page.locator('.reconciliation-investigation-history')).toContainText('SYNTHETIC-RUN-07 · version 3')
})
