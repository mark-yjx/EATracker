import { fillNote } from './case-ui'
import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { signInSynthetic } from './phase3-auth.ts'
import { ok, setupCalculatedCase, uploadFinalPayment, writeHeaders } from './phase3-release-helpers.ts'

/** WCAG 2.2 AA checks for the guided Case journey (synthetic, disposable Cases only). */

const current = (page: Page) => page.getByRole('region', { name: 'Current guided step', exact: true })
const stepHeading = (page: Page) => current(page).locator('.journey-step-heading h2')

async function requestedCase(page: Page) {
  page.setDefaultTimeout(12_000)
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  const headers = await writeHeaders(page)
  const record = await ok(await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: {
    subject: 'Synthetic guided accessibility', description: 'Disposable accessibility verification', business_reference: `SYN-A11Y-${randomUUID().slice(0, 8)}`,
  } }))
  await page.goto(`/cases/${record.id}`)
  await expect(current(page)).toHaveAttribute('data-journey-task', 'details')
  return record as { id: number }
}

async function allocationCase(page: Page) {
  page.setDefaultTimeout(12_000)
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  const record = await setupCalculatedCase(page, randomUUID())
  const headers = await writeHeaders(page)
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers, data: { expected_version: record.version, ps_code: 'SYN-PS' } }))
  const payment = await uploadFinalPayment(page, record, randomUUID())
  await page.goto(`/cases/${record.id}?payment_source=${payment.paymentId}`)
  await expect(current(page)).toHaveAttribute('data-journey-task', 'allocate')
  await expect(current(page).getByLabel('Allocation amount 1 (AUD)', { exact: true })).toBeVisible()
}

const focusedIsStepHeading = (page: Page) => stepHeading(page).evaluate(el => document.activeElement === el)

/** 2.5.8: every visible target is at least 24 × 24 CSS px (labels count for their own input). */
const smallTargets = (page: Page) => page.locator('.journey-page').evaluate(root => {
  const targets = root.querySelectorAll<HTMLElement>('button, a[href], summary, select, input, textarea, [tabindex="0"]')
  return [...targets].flatMap(el => {
    if (!el.checkVisibility() || el.closest('[hidden], .sr-only') || el.getAttribute('aria-hidden') === 'true' && el.tabIndex < 0) return []
    const label = el.closest('label')
    const box = (label && el instanceof HTMLInputElement ? label : el).getBoundingClientRect()
    if (box.width === 0 || box.height === 0) return []
    return box.width >= 23.5 && box.height >= 23.5 ? [] : [`${el.tagName.toLowerCase()} “${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}” ${Math.round(box.width)}×${Math.round(box.height)}`]
  })
})

/** 1.4.3: visible text in the journey frame reaches 4.5:1 (3:1 when large). */
const lowContrastText = (page: Page) => page.locator('.journey-page').evaluate(root => {
  const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number)
  const lum = ([r, g, b]: number[]) => [r, g, b].map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)
  const background = (el: Element | null): number[] => {
    for (; el; el = el.parentElement) { const color = rgb(getComputedStyle(el).backgroundColor); if (color.length === 3 || color[3] > 0.9) return color.slice(0, 3) }
    return [255, 255, 255]
  }
  const frame = root.querySelectorAll<HTMLElement>('.journey-header, .journey-route, .journey-step-heading, .journey-next, .journey-tools')
  const failures: string[] = []
  for (const area of frame) for (const el of area.querySelectorAll<HTMLElement>('*')) {
    if (!el.checkVisibility() || ![...el.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim())) continue
    const style = getComputedStyle(el)
    const [a, b] = [lum(rgb(style.color)), lum(background(el))].sort((x, y) => y - x)
    const ratio = (a + 0.05) / (b + 0.05)
    const large = parseFloat(style.fontSize) >= 24 || parseFloat(style.fontSize) >= 18.66 && Number(style.fontWeight) >= 700
    if (ratio < (large ? 3 : 4.5)) failures.push(`“${el.textContent!.trim().slice(0, 30)}” ${ratio.toFixed(2)}:1`)
  }
  return failures
})

/** 1.4.10 / 1.4.4: content can be scrolled into view, is not clipped away, and never needs horizontal scrolling. */
async function reachable(page: Page, selectors: string[]) {
  const result: Record<string, boolean> = {}
  for (const selector of selectors) {
    const target = current(page).locator(selector).first()
    await target.evaluate(el => el.scrollIntoView({ block: 'center' }))
    result[selector] = await target.evaluate(el => {
      const r = el.getBoundingClientRect()
      const style = getComputedStyle(el)
      const top = document.elementFromPoint(r.left + Math.min(r.width / 2, 20), r.top + Math.min(r.height / 2, 8))
      return r.width > 2 && r.height > 2 && style.clipPath === 'none' && r.top >= 0 && r.top < innerHeight && !!top && (el.contains(top) || top.contains(el))
    })
  }
  result.noHorizontalScroll = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
  return result
}

/** 2.4.11: Tab through the current form; no focused control is hidden behind the action bar. */
async function obscuredFocus(page: Page) {
  const hidden: string[] = []
  await stepHeading(page).focus()
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const state = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      const body = el?.closest('.journey-work-body')
      if (!el || !body) return { done: true, hidden: '' }
      if (el.closest('.journey-submit, .case-form-actions, .heading-actions, .allocation-case-options')) return { done: false, hidden: '' }
      const bars = [...body.closest('.journey-current')!.querySelectorAll<HTMLElement>('.journey-submit, .case-form-actions, .heading-actions')].filter(bar => bar.checkVisibility())
      const bar = bars.at(-1)?.getBoundingClientRect()
      const r = el.getBoundingClientRect(), visible = body.getBoundingClientRect()
      const limit = Math.min(bar?.top ?? Infinity, visible.bottom)
      const fits = r.height < limit - visible.top
      const clear = fits ? r.bottom <= limit + 1 : r.top < limit
      return { done: false, hidden: clear ? '' : `${el.tagName.toLowerCase()} “${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}”` }
    })
    if (state.done) break
    if (state.hidden) hidden.push(state.hidden)
  }
  return hidden
}

test('saving a step and opening a supporting record move keyboard focus to the new heading', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await requestedCase(page)
  const details = current(page)
  await details.getByLabel('Hours', { exact: true }).fill('10')
  await details.getByLabel('Rate', { exact: true }).fill('85')
  await details.getByLabel('Start date (DD/MM/YYYY)', { exact: true }).fill('01/02/2026')
  await details.getByLabel('End date (DD/MM/YYYY)', { exact: true }).fill('28/02/2026')
  await fillNote(details, 'Reason for changing hours / rate', 'Verified the agreed teaching hours and rate')
  await details.getByRole('button', { name: 'Save details & continue', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('data-journey-task', 'calculation')
  await expect(stepHeading(page)).toHaveText('Calculate the Above EA amount')
  await expect.poll(() => focusedIsStepHeading(page), { message: 'Focus follows the saved step to its heading' }).toBe(true)

  // A coordination tool opens beside the step: focus moves to its heading, and Escape returns it to the opener.
  const strip = page.getByRole('navigation', { name: 'Case status and tools', exact: true })
  const history = strip.getByRole('button', { name: 'History', exact: true })
  await history.press('Enter')
  const side = page.getByRole('complementary', { name: 'History', exact: true })
  await expect(side).toBeVisible()
  await expect(side.getByRole('heading', { name: 'History', exact: true })).toBeFocused()
  await expect(stepHeading(page)).toHaveText('Calculate the Above EA amount')
  await page.keyboard.press('Escape')
  await expect(side).toHaveCount(0)
  await expect(history).toBeFocused()

  const more = strip.getByRole('button', { name: 'More Case actions', exact: true })
  await more.press('Enter')
  await expect(page.locator('#journey-more-menu')).toBeVisible()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  await expect(page.locator('#journey-more-menu')).toHaveCount(0)
  await expect(more).toBeFocused()
})

test('the current step meets contrast, target-size, reflow and focus-visibility minimums', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await requestedCase(page)
  const report: Record<string, unknown> = {}
  for (const [width, height] of [[1440, 900], [360, 640]]) {
    await page.setViewportSize({ width, height })
    report[`details ${width}×${height} small targets`] = await smallTargets(page)
    report[`details ${width}×${height} low contrast`] = await lowContrastText(page)
  }
  // 400 % zoom of a 1280 × 1024 screen, and 200 % zoom of a 1280 × 720 laptop.
  for (const [width, height] of [[320, 256], [640, 360]]) {
    await page.setViewportSize({ width, height })
    report[`details ${width}×${height} reflow`] = await reachable(page, ['h2', 'input[data-field="approved_hours"]', 'button[type=submit]'])
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await current(page).getByText('References & request context', { exact: true }).click()
  report['details 1280×720 obscured focus'] = await obscuredFocus(page)
  expect(report).toEqual({
    'details 1440×900 small targets': [], 'details 1440×900 low contrast': [],
    'details 360×640 small targets': [], 'details 360×640 low contrast': [],
    'details 320×256 reflow': { h2: true, 'input[data-field="approved_hours"]': true, 'button[type=submit]': true, noHorizontalScroll: true },
    'details 640×360 reflow': { h2: true, 'input[data-field="approved_hours"]': true, 'button[type=submit]': true, noHorizontalScroll: true },
    'details 1280×720 obscured focus': [],
  })
})

test('payment allocation keeps amounts visible and its controls usable at small sizes', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1280, height: 720 })
  await allocationCase(page)
  const report: Record<string, unknown> = {}
  for (const [width, height] of [[1280, 720], [360, 640], [320, 568]]) {
    await page.setViewportSize({ width, height })
    // The expected amount stays in view: in the payment strip, or in the route rail beside it.
    report[`allocate ${width}×${height} amounts`] = await page.evaluate(() => ['.journey-payment-amounts', '.journey-saved-facts'].some(selector => { const el = document.querySelector<HTMLElement>(selector); return !!el && el.checkVisibility() && el.textContent!.includes('$400.00') }))
    report[`allocate ${width}×${height} small targets`] = await smallTargets(page)
    report[`allocate ${width}×${height} obscured focus`] = await obscuredFocus(page)
  }
  const path = current(page).getByRole('group', { name: 'Payment steps', exact: true })
  report['payment steps group'] = await path.count()
  expect(report).toEqual({
    'allocate 1280×720 amounts': true, 'allocate 1280×720 small targets': [], 'allocate 1280×720 obscured focus': [],
    'allocate 360×640 amounts': true, 'allocate 360×640 small targets': [], 'allocate 360×640 obscured focus': [],
    'allocate 320×568 amounts': true, 'allocate 320×568 small targets': [], 'allocate 320×568 obscured focus': [],
    'payment steps group': 1,
  })
})
