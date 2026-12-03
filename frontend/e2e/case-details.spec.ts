import { editCaseDetails, openCasePanel, openWorkspaceFilters, emptyAttentionPage, fillCaseDetailField, fillNote, expectNote } from './case-ui.ts'
import { test, expect, chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { CaseRecord, HistoryEvent } from '../src/api/caseDetails.ts'
import type { Calculation } from '../src/api/calculations.ts'
import { lifecycleStages } from '../src/cases/lifecycle.ts'

const layoutCalculation: Calculation = {
  id: 1, case_id: 12, calculation_version: 1, case_version: 1,
  inputs: { approved_hours: '10.00', agreed_rate: '60.00', work_start_date: '2026-10-01', work_end_date: '2026-10-02' },
  rule: { id: 1, version: 'EA-DEMO-SYNTHETIC-2026', ea_rate: '45.00', effective_from: '2026-01-01', effective_to: '2026-12-31', business_validation_status: 'demonstrator' },
  amounts: { agreed_amount: '600.00', base_ea: '450.00', above_ea: '150.00' },
  formula: { version: 'v1', expression: 'approved_hours * (agreed_rate - ea_rate)' }, rounding: { mode: 'ROUND_HALF_UP', scale: 2 },
  steps: [{ name: 'agreed_amount', expression: 'hours * rate', operands: { approved_hours: '10.00', agreed_rate: '60.00' }, unrounded_result: '600.0000', rounded_result: '600.00' }],
  validation: { status: 'review_required', issues: [{ code: 'DEMO_RULE', message: 'This demonstration rule has not been confirmed for business use. Review saved inputs before using this result.', field: null, severity: 'warning' }] },
  calculated_by_user_id: 'test-user', calculated_at: '2026-10-14T00:00:00Z',
}

test('the journey route marks every saved stage and checks off completed ones', async ({ page }) => {
  const state = await backend(page)
  for (const [index, stage] of lifecycleStages.entries()) {
    state.record.stage = stage
    state.record.allowed_next_stages = lifecycleStages[index + 1] ? [lifecycleStages[index + 1]] : []
    await page.goto('/cases/12')
    const route = page.getByRole('complementary', { name: 'Requested to Reconciled journey', exact: true })
    await expect(route.locator('button[aria-current="step"]')).toContainText(stage)
    await expect(route.locator('li.is-done')).toHaveCount(stage === 'Reconciled' ? lifecycleStages.length : index)
    await expect(page.locator('.journey-saved-stage')).toHaveText(stage)
  }
})

test('preview, Result and shared stage styles remain usable at narrow widths and actual 200% browser zoom', async ({ baseURL }, testInfo) => {
  const extension = fileURLToPath(new URL('../dev/zoom-fixture', import.meta.url))
  const context = await chromium.launchPersistentContext(testInfo.outputPath('zoom-profile'), {
    channel: 'chromium', headless: true, viewport: null, baseURL,
    args: ['--window-size=1280,900', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const page = context.pages()[0]
    await calculationBackend(page)
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const normalWidth = await page.evaluate(() => innerWidth)
    const zoom = await worker.evaluate(`(async () => {
      const tabs = await chrome.tabs.query({url: '*://127.0.0.1/*'});
      await chrome.tabs.setZoom(tabs[0].id, 2);
      return await chrome.tabs.getZoom(tabs[0].id);
    })()`)
    expect(zoom).toBe(2)
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(normalWidth * .6)
    await editCaseDetails(page, { references: false })
    const hours = page.getByRole('textbox', { name: 'Hours', exact: true })
    await expect(hours).toBeFocused()
    await hours.fill('99999999.99')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('textbox', { name: 'Rate', exact: true })).toBeFocused()
    // Keyboard editing replaces the saved value rather than appending to it.
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.type('9999999999.99')
    await expect(page.getByRole('region', { name: 'Draft contract amount' }).locator('output')).toHaveText('$999,999,999,899,000,000.00')
    await openCasePanel(page, 'case-calculations')
    await page.getByText('How this was calculated', { exact: true }).click()
    await page.getByText('Recorded inputs and rule', { exact: true }).click()
    const assertFits = async () => {
      // Zoom and viewport changes can resolve before Chromium has finished layout.
      // Retry the same fit requirements; persistent clipping must still fail.
      await expect.poll(() => page.evaluate(() => ({
        overflowingPanels: [...document.querySelectorAll('.draft-contract,.calculation-result,.calculation-sidebar,.case-status,.stage-actions')]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
      })), { message: 'Case panels and document fit after browser layout settles' }).toEqual({ overflowingPanels: [], pageFits: true })
    }
    await assertFits()
    // Chromium's screenshot clip uses device-independent pixels at browser zoom;
    // Playwright's CSS-sized fullPage clip otherwise crops the zoomed right edge.
    const cdp = await context.newCDPSession(page)
    const metrics = await cdp.send('Page.getLayoutMetrics')
    const capture = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { ...metrics.contentSize, scale: 1 } })
    await writeFile(testInfo.outputPath('actual-200-percent.png'), Buffer.from(capture.data, 'base64'))
    await writeFile(testInfo.outputPath('zoom-metrics.json'), JSON.stringify({ zoom, normalWidth, metrics }, null, 2))
    await openCasePanel(page, 'case-details')
    await assertFits()
    const previewBox = await page.locator('.draft-contract').evaluate(el => {
      const box = el.getBoundingClientRect()
      return { x: (box.x + scrollX) * devicePixelRatio, y: (box.y + scrollY) * devicePixelRatio, width: box.width * devicePixelRatio, height: box.height * devicePixelRatio, scale: 1 }
    })
    const previewCapture = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: previewBox })
    await writeFile(testInfo.outputPath('preview-200-percent.png'), Buffer.from(previewCapture.data, 'base64'))
    await worker.evaluate(`(async () => { const tabs = await chrome.tabs.query({url: '*://127.0.0.1/*'}); await chrome.tabs.setZoom(tabs[0].id, 1); })()`)
    await page.setViewportSize({ width: 320, height: 900 })
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(320)
    await assertFits()
    await page.screenshot({ path: testInfo.outputPath('narrow-320.png'), fullPage: true })
    await expect(page.getByRole('complementary', { name: 'Requested to Reconciled journey', exact: true }).locator('button[aria-current="step"]')).toContainText('Requested')
    await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
    await page.route('**/api/cases/attention?**', route => route.fulfill({ json: { ...emptyAttentionPage, items: [{ case_id: seed.id, subject: seed.subject, payment_id: seed.payment_id, stage: seed.stage, owner: seed.owner_display_name, owner_active: true, updated_at: seed.updated_at, reasons: [], next_action: null }], total: 1, matching_cases: 1 } }))
    await page.route('**/api/cases/owners', route => route.fulfill({ json: [] }))
    await page.route('**/api/cases/summary?**', route => route.fulfill({ json: { total: 1, stage_counts: { Requested: 1 }, blocked_count: 0 } }))
    await page.goto('/?view=workspace')
    await expect(page.locator('.wl-sub')).toContainText('Requested')
    await openWorkspaceFilters(page)
    await page.getByRole('button', { name: /^Filters/ }).click()
    await expect(page.getByRole('dialog', { name: 'Filters', exact: true }).getByRole('button', { name: /^Requested\s*1$/ })).toBeVisible()
    await page.keyboard.press('Escape')
  } finally { await context.close() }
})

test('real API saves inputs before explicit formal calculation, preserving versions and saved Above EA', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }
  const created = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': `preview-${Date.now()}` }, data: { subject: 'Synthetic contract preview verification', description: 'No customer data', approved_hours: '10.00', agreed_rate: '60.00', work_start_date: '2026-10-01', work_end_date: '2026-10-02' } })
  expect(created.status()).toBe(201)
  const record = await created.json()
  const calculated = await page.request.post(`/api/cases/${record.id}/calculations`, { headers, data: { expected_version: record.version } })
  expect(calculated.status()).toBe(201)
  const original = await calculated.json()
  await page.goto(`/cases/${record.id}`)
  await openCasePanel(page, 'case-calculations')
  await expect(page.locator('.calculation-result')).toBeVisible()
  await editCaseDetails(page)
  await page.getByRole('textbox', { name: 'Hours', exact: true }).fill('0.10')
  await page.getByRole('textbox', { name: 'Rate', exact: true }).fill('0.05')
  await expect(page.getByRole('region', { name: 'Draft contract amount' }).locator('output')).toHaveText('$0.01')
  await expect(page.locator('.result-stale')).toContainText('Inputs changed — recalculate')
  await fillNote(page, 'Reason for changing hours / rate', 'Verify exact decimal preview')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  // Changed inputs make the saved calculation the current step again.
  await expect(page.getByRole('region', { name: 'Current guided step', exact: true })).toHaveAttribute('data-journey-task', 'calculation')
  await openCasePanel(page, 'case-details')
  await page.getByRole('button', { name: 'About this draft amount', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'About this draft amount', exact: true })).toContainText('Preview from saved inputs')
  await page.getByRole('button', { name: 'Close help', exact: true }).click()
  await openCasePanel(page, 'case-calculations')
  const beforeRun = await (await page.request.get(`/api/cases/${record.id}/calculations`)).json()
  expect(beforeRun).toHaveLength(1)
  expect(beforeRun[0].amounts.above_ea).toBe(original.amounts.above_ea)
  await expect(page.locator('.result-stale')).toBeVisible()
  const response = page.waitForResponse(r => r.url().endsWith(`/cases/${record.id}/calculations`) && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Calculate from saved case', exact: true }).click()
  const updated = await (await response).json()
  expect(updated.calculation_version).toBe(original.calculation_version + 1)
  expect(updated.case_version).toBeGreaterThan(original.case_version)
  expect(updated.amounts.agreed_amount).toBe('0.01')
  expect(updated.inputs.approved_hours).toBe('0.10')
  expect(updated.rule.version).toBeTruthy()
  await expect(page.locator('.result-stale')).toHaveCount(0)
  await expect(page.locator('.calculation-amounts')).toContainText('$0.01')
})

test('draft contract amount updates without writes; cancellation restores saved preview and result freshness', async ({ page }) => {
  await calculationBackend(page)
  let writes = 0
  page.on('request', request => { if (['POST', 'PATCH'].includes(request.method())) writes++ })
  await editCaseDetails(page)
  const hours = page.getByRole('textbox', { name: 'Hours', exact: true })
  await hours.fill('0.10')
  await page.getByRole('textbox', { name: 'Rate', exact: true }).fill('0.05')
  const preview = page.getByRole('region', { name: 'Draft contract amount' })
  await expect(preview.locator('output')).toHaveText('$0.01')
  await expect(page.locator('.result-stale')).toContainText('Inputs changed — recalculate')
  await expect(page.locator('.calculation-amounts')).toContainText('$600.00')
  await hours.fill('')
  await expect(preview).toContainText('Hours is missing')
  await expect(preview.locator('output')).toHaveText('Unavailable')
  await hours.fill('0')
  await expect(preview).toContainText('Hours is 0')
  await hours.fill('1.')
  await expect(preview).toContainText('Finish the decimal')
  await hours.fill('1.001')
  await expect(preview).toContainText('at most two decimal places')
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(preview.locator('output')).toHaveText('$600.00')
  await expect(page.locator('.result-stale')).toHaveCount(0)
  expect(writes).toBe(0)
})

test('draft preview survives a conflicting save; cancel uses the latest saved state and keeps stale result', async ({ page }) => {
  await calculationBackend(page)
  await page.route('**/api/cases/12', route => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 409, json: { error: { code: 'CASE_VERSION_CONFLICT', message: 'A colleague saved changes.', current: { ...seed, ...layoutCalculation.inputs, approved_hours: '20.00', version: 2 } } } })
    : route.fulfill({ json: { ...seed, ...layoutCalculation.inputs } }))
  await editCaseDetails(page)
  await page.getByRole('textbox', { name: 'Hours', exact: true }).fill('3')
  await fillNote(page, 'Reason for changing hours / rate', 'Review contract hours')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  const preview = page.getByRole('region', { name: 'Draft contract amount' })
  await expect(page.getByRole('region', { name: 'Version comparison' })).toBeVisible()
  await expect(preview.locator('output')).toHaveText('$180.00')
  await page.getByRole('button', { name: 'About this draft amount', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'About this draft amount', exact: true })).toContainText('Unsaved preview only')
  await page.getByRole('button', { name: 'Close help', exact: true }).click()
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(preview.locator('output')).toHaveText('$1,200.00')
  await expect(page.locator('.result-stale')).toContainText('Inputs changed — recalculate')
  await expect(page.locator('.calculation-amounts')).toContainText('$600.00')
})

test('draft preview survives an uncertain save and can recover before retry', async ({ page }) => {
  const state = await backend(page, { ...seed, ...layoutCalculation.inputs })
  state.nextFailure = { status: 503, error: { code: 'SERVICE_UNAVAILABLE', message: 'Try again later.' } }
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByRole('textbox', { name: 'Hours', exact: true }).fill('2')
  await fillNote(page, 'Reason for changing hours / rate', 'Correct contract hours')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByText("Couldn't confirm whether your changes were saved.", { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Draft contract amount' }).locator('output')).toHaveText('$120.00')
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Check latest', exact: true }).click()
  await page.getByRole('button', { name: 'Keep my edits', exact: true }).click()
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await openCasePanel(page, 'case-details')
  await page.getByRole('button', { name: 'About this draft amount', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'About this draft amount', exact: true })).toContainText('Preview from saved inputs')
  await page.getByRole('button', { name: 'Close help', exact: true }).click()
  expect(state.record.approved_hours).toBe('2.00')
})

async function calculationBackend(page: Page, initial = layoutCalculation) {
  await backend(page, { ...seed, ...initial.inputs })
  let history = [initial]
  await page.route('**/api/calculation-rules', route => route.fulfill({ json: [initial.rule] }))
  await page.route('**/api/cases/12/calculations', async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ expected_version: 1 })
      const saved = { ...initial, id: 2, calculation_version: 2 }
      history = [saved, ...history]
      await route.fulfill({ json: saved })
    } else await route.fulfill({ json: history })
  })
  await page.goto('/cases/12')
  await openCasePanel(page, 'case-calculations')
  await openCasePanel(page, 'case-calculations')
  await expect(page.locator('.calculation-result')).toBeVisible()
}

test('responsive Result has no overlapping sidebar content or clipped details', async ({ page }, testInfo) => {
  await calculationBackend(page)
  await page.getByText('How this was calculated', { exact: true }).click()
  await page.getByText('Recorded inputs and rule', { exact: true }).click()
  const failures: unknown[] = []
  for (const width of [1440, 1100, 1000, 951, 950, 900, 850, 768, 701, 700, 390, 320, 901]) {
    await page.setViewportSize({ width, height: 900 })
    // Isolate available panel width from viewport width, as with a constrained
    // host column. This is not a claim about the original Demo browser zoom.
    await page.locator('.calculation-layout').evaluate((el, constrained) => { el.style.maxWidth = constrained ? '520px' : '' }, width === 901)
    await page.locator('.calculation-panel').screenshot({ path: testInfo.outputPath(`result-${width}.png`) })
    if (width === 701 || width === 901) await page.locator('.calculation-sidebar').screenshot({ path: testInfo.outputPath(`sidebar-${width}.png`) })
    const issues = await page.locator('.calculation-panel').evaluate(panel => {
      const selectors = '.calculation-main,.calculation-result,.calculation-amounts>div,.calculation-steps>li,.calculation-sidebar,.calculation-sidebar>section,.sidebar-heading,.calculation-inputs>div,.rule-rate,.rule-note,.heading-actions,.technical-list>div'
      return [...panel.querySelectorAll<HTMLElement>(selectors)].flatMap(el => {
        const box = el.getBoundingClientRect()
        const overflow = el.scrollWidth > el.clientWidth + 1
        const escaped = [...el.children].some(child => {
          const rect = child.getBoundingClientRect()
          return rect.width > 0 && (rect.left < box.left - 1 || rect.right > box.right + 1)
        })
        return overflow || escaped ? [{ element: el.className || el.tagName, width: el.clientWidth, content: el.scrollWidth, escaped }] : []
      })
    })
    if (issues.length) failures.push({ width, issues })
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) {
      const escaped = await page.locator('body').evaluate(body => [...body.querySelectorAll<HTMLElement>('*')].flatMap(el => {
        const box = el.getBoundingClientRect()
        return box.width > 0 && (box.left < -1 || box.right > innerWidth + 1)
          ? [{ element: el.className || el.tagName, left: box.left, right: box.right, text: el.innerText?.slice(0, 80) }] : []
      }))
      await page.screenshot({ path: testInfo.outputPath(`overflow-${width}.png`), fullPage: true })
      failures.push({ width, issue: 'page overflow', escaped })
    }
  }
  expect(failures).toEqual([])
})

test('responsive Result preserves long amounts, saving, history and disclosures', async ({ page }) => {
  const large = { ...layoutCalculation, amounts: { agreed_amount: '999999980000.00', base_ea: '123456778765.43', above_ea: '876543201234.57' },
    steps: [{ ...layoutCalculation.steps[0], operands: { approved_hours: '999999.99', agreed_rate: '999999.99' }, unrounded_result: '999999980000.0001', rounded_result: '999999980000.00' }] }
  await page.setViewportSize({ width: 768, height: 900 })
  await calculationBackend(page, large)
  await page.getByRole('button', { name: 'Calculate from saved case', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Calculation saved.' })).toBeVisible()
  await page.getByLabel('Calculation version').selectOption('1')
  await expect(page.locator('.result-meta')).toContainText('result 1 of 2')
  await page.getByText('How this was calculated', { exact: true }).click()
  await page.getByText('Recorded inputs and rule', { exact: true }).click()
  await expect(page.locator('.step-answer')).toHaveText('$999,999,980,000.00')
  for (const width of [1100, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.locator('.calculation-panel').evaluate(panel =>
      [...panel.querySelectorAll<HTMLElement>('.calculation-amounts dd,.step-answer,.step-expression,.step-rounding')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className))).toEqual([])
  }
  await page.getByText('How this was calculated', { exact: true }).click()
  await expect(page.locator('.calculation-steps')).not.toBeVisible()
  await page.getByRole('button', { name: 'Refresh calculations', exact: true }).click()
  await expect(page.getByLabel('Calculation version')).toHaveValue('1')
})

for (const [timezoneId, localDateTime, localTime] of [
  ['UTC', '4 Oct 2026, 13:00:00', '13:00:00'],
  ['America/Los_Angeles', '4 Oct 2026, 06:00:00', '06:00:00'],
  ['Australia/Sydney', '5 Oct 2026, 00:00:00', '00:00:00'],
] as const) {
  test.describe(`Viewer timezone display from ${timezoneId}`, () => {
    test.use({ timezoneId })
    test('timestamps use viewer timezone while work and rule dates stay unchanged', async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-10-04T13:30:00Z'))
      const timestamp = '2026-10-04T13:00:00Z'
      const state = await backend(page, { ...seed, updated_at: timestamp, work_start_date: '2026-10-04', work_end_date: '2026-10-04' })
      state.history.push({ id: 'sydney-event', event_type: 'case.created', actor_user_id: 'test-user', actor_display_name: 'Test editor', occurred_at: timestamp, case_version: 1, changes: {}, reason: null, details: {} })
      await page.route('**/api/cases/12/calculations', route => route.fulfill({ json: [{
        id: 1, calculation_version: 1, case_version: 1, calculated_at: timestamp, calculated_by_user_id: 'test-user',
        inputs: { approved_hours: '1', agreed_rate: '50', work_start_date: '2026-10-04', work_end_date: '2026-10-04' },
        rule: { version: 'test-rule', ea_rate: '30', effective_from: '2026-10-04', effective_to: '2026-10-04', business_validation_status: 'confirmed' },
        amounts: { agreed_amount: '50.00', base_ea: '30.00', above_ea: '20.00' }, validation: { status: 'valid', issues: [] },
        steps: [], rounding: { mode: 'ROUND_HALF_UP', scale: 2 }, formula: { version: 'v1', expression: 'hours * (agreed_rate - ea_rate)' },
      }] }))
      await page.goto('/cases/12')
      await expect(page.locator('.journey-case-facts')).toContainText(localDateTime)
      await expect(page.locator('.journey-case-facts')).toContainText(/UTC[+-]\d{2}:\d{2}/)
      await expect(page.locator('.journey-case-facts')).toContainText(timezoneId === 'America/Los_Angeles' ? 'Los Angeles' : timezoneId === 'Australia/Sydney' ? 'Sydney' : 'UTC')
      await expect(page.locator('.time-zone-notice:visible')).toHaveCount(1)
      await expect(page.locator('.time-zone-notice:visible')).toHaveAttribute('title', timezoneId)
      await openCasePanel(page, 'case-calculations')
      await expect(page.locator('.result-meta')).toContainText(localDateTime)
      // With one saved result the journey shows its time in the result header only (no version picker).
      await page.getByText('Recorded inputs and rule', { exact: true }).click()
      await expect(page.locator('.recorded-inputs')).toContainText('4 Oct 2026')
      await expect(page.locator('.recorded-inputs')).not.toContainText('5 Oct 2026')
      await openCasePanel(page, 'case-history')
      await expect(page.locator('.history-day')).toHaveText('Today')
      await expect(page.locator('.history-time')).toHaveText(localTime)
    })
  })
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/cases/attention?*', route => route.fulfill({ json: emptyAttentionPage }))
  await page.route('**/api/calculation-rules', route => route.fulfill({ json: [] }))
  await page.route('**/api/cases?*', route => route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } }))
})

const seed: CaseRecord = {
  id: 12, payment_id: 'AEA-2026-000012', subject: 'Minimal payment case', description: 'Synthetic test record',
  business_reference: null, work_start_date: null, work_end_date: null, approved_hours: null,
  agreed_rate: null, expected_pay_cycle: null, ps_code: null, chartfield: null,
  stage: 'Requested', allowed_next_stages: ['Approved'], owner_user_id: 'owner-a',
  owner_display_name: 'Test owner', owner_active: true, is_blocked: false, open_blockers: [],
  source: 'manual_entry', created_by_user_id: 'owner-a', created_at: '2026-10-10T00:00:00Z',
  updated_at: '2026-10-10T00:00:00Z', version: 1,
}

test('legacy preview links and resumed pages stay in the live workspace', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: {
    user: { id: 'isolation-user', display_name: 'Operations reviewer', roles: ['operations'] },
    capabilities: ['operations'],
  } }))
  await page.route('**/api/cases/summary*', route => route.fulfill({ json: {
    total: 0, stage_counts: {}, blocked_count: 0,
  } }))
  await page.route('**/api/cases/owners', route => route.fulfill({ json: [] }))
  await page.route('**/api/payment-batch', route => route.fulfill({ json: {
    evaluated_at: '2026-11-14T00:00:00Z', payments: [], cases_without_payment: [], cases_without_payment_expected: '0.00', investigate_count: 0,
    summary: Object.fromEntries(['unmatched', 'needs_review', 'source_issue', 'difference', 'ready', 'unverified', 'matched', 'reconciled'].map(status => [status, { count: 0, amount: '0.00' }])),
  } }))
  await page.addInitScript(() => {
    sessionStorage.setItem('donut.resume.v1', JSON.stringify({ userId: 'isolation-user', page: new URLSearchParams(location.search).get('view') }))
  })
  // Reconciliation is now a live workspace; legacy-only pages still fall back to Cases.
  for (const legacy of ['Reconciliation', 'Rules', 'Management summary']) {
    await page.goto(`/?view=${encodeURIComponent(legacy)}`)
    await expect(page.getByRole('heading', { name: legacy === 'Reconciliation' ? 'Reconcile payments' : 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
    if (legacy !== 'Reconciliation') await expect(page.getByRole('button', { name: 'New case', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Prototype controls' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Reminders', exact: true })).toHaveCount(0)
    await expect(page.getByText('PAY-DEMO-014', { exact: true })).toHaveCount(0)
  }
})

test('direct case URL requires sign-in and resumes the numeric route after authentication', async ({ page }) => {
  await payrollReadFixture(page)
  let reads = 0
  await page.route('**/api/me', route => route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } } }))
  await page.route('**/api/auth/login', route => route.fulfill({ json: {
    user: { id: 'route-user', username: 'test', display_name: 'Test editor', active: true },
    operations_team_id: 'team-a', capabilities: ['operations'],
  } }))
  await page.route('**/api/cases/**', route => {
    reads++
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/comments')) return route.fulfill({ json: { items: [], total: 0, limit: 25, offset: 0 } })
    return route.fulfill({ json: /\/(history|calculations|documents|actions)$/.test(path) ? [] : seed })
  })
  await page.goto('/cases/12')
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  expect(reads).toBe(0)
  await page.getByLabel('Username', { exact: true }).fill('test')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-test-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: seed.subject, exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/cases\/12$/)
})

async function backend(page: Page, initial: CaseRecord = seed) {
  await payrollReadFixture(page)
  await page.route('**/api/me', route => route.fulfill({ json: { user: { id: 'test-user', display_name: 'Test editor', roles: ['operations'] }, capabilities: ['operations'] } }))
  const state = {
    record: structuredClone(initial), patches: [] as Record<string, unknown>[], history: [] as HistoryEvent[],
    nextFailure: null as null | { status: number; error: Record<string, unknown> },
    commitThenFail: false,
  }
  await page.route('**/api/cases/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/calculations') || path.endsWith('/owners') || path.endsWith('/actions')) { await route.fulfill({ json: [] }); return }
    if (path.endsWith('/attention')) { await route.fulfill({ json: emptyAttentionPage }); return }
    if (path.endsWith('/summary')) { await route.fulfill({ json: { total: 0, stage_counts: {}, blocked_count: 0 } }); return }
    // Every section shares the page, so comments load with the case.
    if (path.endsWith('/comments')) { await route.fulfill({ json: { items: [], total: 0, limit: 25, offset: 0 } }); return }
    if (path.endsWith('/documents')) { await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } }); return }
    if (route.request().url().endsWith('/history')) {
      await route.fulfill({ json: state.history }); return
    }
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: state.record }); return
    }
    const body = route.request().postDataJSON() as Record<string, unknown>
    state.patches.push(body)
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic-proof')
    if (state.nextFailure) {
      const failure = state.nextFailure; state.nextFailure = null
      await route.fulfill({ status: failure.status, json: { error: failure.error } }); return
    }
    const { expected_version, reason, ...changes } = body
    if (expected_version !== state.record.version) {
      await route.fulfill({ status: 409, json: { error: { code: 'CASE_VERSION_CONFLICT', message: 'Review latest.', current: state.record } } }); return
    }
    const old = state.record
    state.record = { ...old, ...changes, version: old.version + 1, updated_at: '2026-10-10T01:00:00Z' }
    state.history.unshift({
      id: `event-${state.record.version}`, event_type: 'case.updated', actor_user_id: 'test-user',
      actor_display_name: 'Test editor', occurred_at: state.record.updated_at, case_version: state.record.version,
      changes: Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, { old: old[key as keyof CaseRecord], new: value }])),
      reason: typeof reason === 'string' ? reason : null, details: {},
    })
    if (state.commitThenFail) {
      state.commitThenFail = false
      await route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Acknowledgement lost.' } } }); return
    }
    await route.fulfill({ json: state.record })
  })
  await page.context().addCookies([{ name: 'donut-dev-csrf', value: 'synthetic-proof', url: test.info().project.use.baseURL as string }])
  return state
}

test('a comment deep link stays selected while asynchronous sections finish loading', async ({ page }) => {
  await backend(page)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/cases/12/calculations', async route => {
    await pending
    await route.fulfill({ json: [] })
  })
  await page.goto('/cases/12#case-comments')
  const comments = page.getByRole('region', { name: 'Case comments' })
  await expect(comments).toBeInViewport()
  await expect(page.locator('#case-calculations')).toContainText('Loading calculations…')
  release()
  await expect(page.locator('#case-calculations')).toContainText('No calculation yet')
  await expect(page.getByRole('complementary', { name: 'Comments', exact: true })).toBeVisible()
  await expect(comments).toBeInViewport()
  // Once the user chooses another section, later content must not pull them back.
  await openCasePanel(page, 'case-details')
  await expect(page.locator('#case-details')).toBeInViewport()
})

async function signInAgain(page: Page, userId = 'test-user') {
  const identity = {
    user: { id: userId, username: userId, display_name: 'Test editor', active: true },
    operations_team_id: 'team-a', capabilities: ['operations'],
  }
  await page.route('**/api/auth/login', route => route.fulfill({ json: identity }))
  if (userId !== 'test-user') await page.route('**/api/me', route => route.fulfill({ json: identity }))
  await page.getByLabel('Username', { exact: true }).fill(userId)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-test-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (userId !== 'test-user') {
    // B starts in their own workspace. Reopening a Case is a new, explicit action.
    await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
    await expect(page).toHaveURL(new URL('/?view=workspace', test.info().project.use.baseURL ?? page.url()).href)
    await page.goto('/cases/12')
  }
  await expect(page.getByRole('heading', { name: seed.subject, exact: true })).toBeVisible()
}

test('expired session restores same-user draft, reason and original version; review and save remain explicit', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('Reference', { exact: true }).fill('UNSAVED-REFERENCE')
  await page.getByLabel('Hours', { exact: true }).fill('0')
  await fillNote(page, 'Reason for changing hours / rate', 'First fill after evidence review')
  state.nextFailure = { status: 401, error: { code: 'UNAUTHENTICATED', message: 'Session expired.' } }
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your session ended', exact: true })).toBeVisible()
  state.record = { ...state.record, chartfield: 'COLLEAGUE-CHARTFIELD', version: 2 }
  await signInAgain(page)
  await expect(page).toHaveURL(/\/cases\/12$/)
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('UNSAVED-REFERENCE')
  await expect(page.getByLabel('Hours', { exact: true })).toHaveValue('0')
  await expectNote(page, 'Reason for changing hours / rate', 'First fill after evidence review')
  await expect(page.getByRole('region', { name: 'Version comparison' })).toContainText('Originally loaded version: 1')
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  expect(state.patches).toHaveLength(1)
  await page.getByRole('button', { name: 'Keep my edits', exact: true }).click()
  await expect(page.getByLabel('Chartfield', { exact: true })).toHaveValue('COLLEAGUE-CHARTFIELD')
  expect(state.patches).toHaveLength(1)
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toBeVisible()
  expect(state.patches[1]).toEqual({ expected_version: 2, business_reference: 'UNSAVED-REFERENCE', approved_hours: '0.00', reason: 'First fill after evidence review' })
  await page.reload()
  await editCaseDetails(page)
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('UNSAVED-REFERENCE')
  await expect(page.getByRole('region', { name: 'Version comparison' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
})

test('reauthentication as another user clears the previous detail draft', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('Reference', { exact: true }).fill('PRIVATE-OLD-USER-DRAFT')
  state.nextFailure = { status: 401, error: { code: 'UNAUTHENTICATED', message: 'Session expired.' } }
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Your session ended', exact: true })).toBeVisible()
  await signInAgain(page, 'another-user')
  await editCaseDetails(page)
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  const retained = await page.evaluate(() => sessionStorage.getItem('donut.case-detail-drafts.v1'))
  // Nothing is stored for B until B edits; A's draft must be gone either way.
  expect(retained ?? '').not.toContain('PRIVATE-OLD-USER-DRAFT')
})

test('deliberate sign-out clears the detail draft before the same user signs back in', async ({ page }) => {
  await backend(page)
  await page.route('**/api/auth/logout', route => route.fulfill({ status: 204 }))
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('Reference', { exact: true }).fill('DISCARD-ON-SIGNOUT')
  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
  expect(await page.evaluate(() => sessionStorage.getItem('donut.case-detail-drafts.v1'))).toBeNull()
  // Return to the same case address; a valid identity check may authenticate immediately.
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('')
})

test('save-success assertion stays unique while history is loading', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await openCasePanel(page, 'case-history')
  await page.locator('#case-history').scrollIntoViewIfNeeded()
  await expect(page.getByText('No history recorded.', { exact: true })).toBeVisible()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/cases/12/history', async route => { await gate; await route.fulfill({ json: state.history }) })
  try {
    await editCaseDetails(page)
    await page.getByLabel('Reference', { exact: true }).fill('SAVED-DURING-HISTORY-LOAD')
    await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
    await openCasePanel(page, 'case-history')
    await page.locator('#case-history').scrollIntoViewIfNeeded()
    await expect(page.getByRole('status').filter({ hasText: 'Loading history' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toBeVisible()
  } finally { release() }
})

test('date edit shortcut focuses the Australian input and saves the ISO calendar date', async ({ page }) => {
  const state = await backend(page, { ...seed, ...layoutCalculation.inputs, work_start_date: '2026-10-01' })
  await page.goto('/cases/12')
  await openCasePanel(page, 'case-details')
  await page.getByRole('button', { name: 'Edit Start date', exact: true }).click()
  const date = page.getByLabel('Start date (DD/MM/YYYY)', { exact: true })
  await expect(date).toBeFocused()
  await expect(date).toHaveValue('01/10/2026')
  await date.fill('03/04/2026')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toBeVisible()
  expect(state.record.work_start_date).toBe('2026-04-03')
})

test('minimal detail → complete all optional fields → reload the same case → clear fields', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await expect(page.getByRole('heading', { name: seed.subject, exact: true })).toBeVisible()
  const values = { Reference: 'SOW-12', 'Start date': '2026-10-01', 'End date': '2026-10-31', Hours: '0', Rate: '30', 'Pay cycle': 'October', 'PS code': 'PS12', Chartfield: 'CH12' }
  const fieldLabel = (label: string) => label === 'Start date' || label === 'End date' ? `${label} (DD/MM/YYYY)` : label
  await editCaseDetails(page)
  for (const label of Object.keys(values)) await expect(page.getByLabel(fieldLabel(label), { exact: true })).toHaveValue('')
  for (const [label, value] of Object.entries(values)) await fillCaseDetailField(page, label, value)
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByText('Explain the change to hours or rate.')).toBeVisible()
  expect(state.patches).toHaveLength(0)
  await fillNote(page, 'Reason for changing hours / rate', 'Signed SOW received')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toContainText('Details saved')
  expect(state.record.id).toBe(seed.id)
  expect(state.record.payment_id).toBe(seed.payment_id)
  expect(state.record.owner_user_id).toBe(seed.owner_user_id)
  expect(state.record.stage).toBe(seed.stage)
  expect(state.record.is_blocked).toBe(false)
  expect(state.record.approved_hours).toBe('0.00')
  expect(state.record.work_start_date).toBe('2026-10-01')
  expect(state.record.work_end_date).toBe('2026-10-31')
  await page.reload()
  await openCasePanel(page, 'case-details')
  await expect(page.getByRole('region', { name: 'Case details' })).toContainText('0.00')
  await expect(page.getByRole('region', { name: 'Case details' })).toContainText('SOW-12')
  await openCasePanel(page, 'case-history')
  await page.locator('#case-history').scrollIntoViewIfNeeded()
  const hoursChange = page.locator('#case-history .change-row').filter({ has: page.getByText('Hours', { exact: true }) })
  await expect(hoursChange.locator('.change-before')).toContainText('Not supplied')
  await expect(hoursChange.locator('.change-after')).toContainText('0.00 hrs')
  await editCaseDetails(page)
  for (const label of Object.keys(values)) await fillCaseDetailField(page, label, '')
  await fillNote(page, 'Reason for changing hours / rate', 'Clear incorrect details')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toContainText('Details saved')
  expect(Object.values(state.patches[1]).filter(value => value === null)).toHaveLength(8)
  await page.reload()
  await editCaseDetails(page)
  for (const label of Object.keys(values)) await expect(page.getByLabel(fieldLabel(label), { exact: true })).toHaveValue('')
  expect(page.url()).toMatch(/\/cases\/12(?:#case-details)?$/)
})

test('non-financial edits need no reason; 422 preserves the draft and displays field feedback', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('Reference', { exact: true }).fill('SOW-LOCAL')
  await expect(page.getByLabel('Reason for changing hours / rate')).toHaveCount(0)
  state.nextFailure = { status: 422, error: { code: 'VALIDATION_ERROR', message: 'Check request fields.', fields: { 'body.business_reference': 'Reference needs review.' } } }
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByText('Reference needs review.')).toBeVisible()
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('SOW-LOCAL')
  expect(state.record.business_reference).toBeNull()
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toContainText('Details saved')
  expect(state.patches[1]).toEqual({ expected_version: 1, business_reference: 'SOW-LOCAL' })
})

test('409 displays latest values, keeps draft, and requires explicit review before resubmission', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('PS code', { exact: true }).fill('MY-PS')
  state.record = { ...state.record, business_reference: 'COLLEAGUE-SOW', ps_code: 'THEIR-PS', version: 2 }
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Review latest version 2' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Version comparison' })).toContainText('THEIR-PS')
  await expect(page.getByLabel('PS code', { exact: true })).toHaveValue('MY-PS')
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  expect(state.patches).toHaveLength(1)
  await page.getByRole('button', { name: 'Keep my edits', exact: true }).click()
  expect(state.patches).toHaveLength(1)
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('COLLEAGUE-SOW')
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Details saved.' })).toContainText('Details saved')
  expect(state.patches[1]).toEqual({ expected_version: 2, ps_code: 'MY-PS' })
  expect(state.record.business_reference).toBe('COLLEAGUE-SOW')
})

test('uncertain save reads latest before retry and does not duplicate an acknowledged-late write', async ({ page }) => {
  const state = await backend(page)
  await page.goto('/cases/12')
  await editCaseDetails(page)
  await page.getByLabel('PS code', { exact: true }).fill('PS12')
  state.commitThenFail = true
  await page.getByRole('button', { name: 'Save details & continue', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Check latest', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Review latest version 2' })).toBeVisible()
  await page.getByRole('button', { name: 'Keep my edits', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Save details & continue', exact: true })).toBeDisabled()
  expect(state.patches).toHaveLength(1)
})

test('history failure does not prevent detail access; history can be retried', async ({ page }) => {
  await backend(page)
  let fail = true
  await page.route('**/api/cases/12/history', async route => {
    if (fail) await route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'History unavailable.' } } })
    else await route.fulfill({ json: [] })
  })
  await page.goto('/cases/12')
  await expect(page.getByRole('heading', { name: seed.subject, exact: true })).toBeVisible()
  await openCasePanel(page, 'case-history')
  await page.locator('#case-history').scrollIntoViewIfNeeded()
  await expect(page.getByText('History unavailable.')).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Retry history' }).click()
  await expect(page.getByText('No history recorded.')).toBeVisible()
})

test('invalid route never fetches a case; unavailable cases show a retryable error', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({ json: {
    user: { id: 'test-user', username: 'test', display_name: 'Test editor', active: true },
    operations_team_id: 'team-a', capabilities: ['operations'],
  } }))
  const requests: string[] = []
  await page.route('**/api/cases/**', async route => {
    requests.push(route.request().url())
    await route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found.' } } })
  })
  await page.goto('/cases/AEA-2026-000012')
  await expect(page.getByRole('heading', { name: 'Invalid case address' })).toBeVisible()
  expect(requests).toHaveLength(0)
  await page.goto('/cases/12')
  await expect(page.getByText('Case not found or unavailable to your team.')).toBeVisible()
  const beforeRetry = requests.length
  await page.getByRole('button', { name: 'Retry case' }).click()
  await expect.poll(() => requests.length).toBe(beforeRetry + 1)
})

// Keep this presentation fixture independent of authenticated live payroll APIs.
// Real configuration and acceptance are exercised in client-feedback.spec.ts.
async function payrollReadFixture(page: Page) {
  const settings = { version: 0, warning_days: null, special_deadline: null, special_label: null, special_source: null, timezone: 'Australia/Sydney', day_basis: 'calendar_days' }
  await page.route('**/api/payroll/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/cycles')) return route.fulfill({ json: [] })
    if (path.endsWith('/settings')) return route.fulfill({ json: settings })
    return route.fulfill({ json: { case_id: Number(path.split('/').at(-1)), case_version: 1, cycle: null, settings, state: 'not_configured', explanation: 'No sourced cycle or reminder policy is configured.', evaluated_on: '2026-10-21', reasons: [] } })
  })
}
