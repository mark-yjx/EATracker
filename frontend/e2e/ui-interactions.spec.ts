import { openCasePanel, openWorkspaceFilters, editCaseDetails } from './case-ui.ts'
import { expect, test, type Page } from '@playwright/test'

async function login(page: Page, username = 'ci-e2e-ops') {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}
async function createFixture(page: Page) {
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const response = await page.request.post('/api/cases', { headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf, 'Idempotency-Key': `ui-${Date.now()}` }, data: {
    subject: 'Interaction review — a long payment case title that must remain readable on a narrow screen', description: 'Synthetic visual and keyboard regression.',
    business_reference: 'LONG-REFERENCE-'.repeat(6), chartfield: 'CHARTFIELD'.repeat(10), approved_hours: '10', agreed_rate: '60', work_start_date: '2026-10-01', work_end_date: '2026-10-02',
  } })
  expect(response.status(), await response.text()).toBe(201)
  return response.json()
}
async function noPageOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth, viewport: window.innerWidth,
    overflowing: [...document.querySelectorAll<HTMLElement>('body *')].filter(element => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.right > window.innerWidth + 1
    }).slice(0, 12).map(element => ({ tag: element.tagName, className: element.className, right: Math.round(element.getBoundingClientRect().right), text: element.textContent?.slice(0, 80) })),
  }))
  expect(widths.page, JSON.stringify(widths)).toBeLessThanOrEqual(widths.viewport + 1)
}

test('keyboard navigation preserves a detail draft and workspace search on return', async ({ page }) => {
  await login(page)
  const record = await createFixture(page)
  await page.reload()
  // A newly requested Case has no actionable exception in the default attention view.
  await page.getByRole('group', { name: 'Attention filter' }).getByRole('button', { name: /^All\b/ }).click()
  const search = page.getByRole('searchbox', { name: 'Search cases' })
  await expect(search).toBeVisible()
  await page.keyboard.press('Control+/')
  await expect(search).toBeFocused()
  await search.fill(record.payment_id)
  await expect(page).toHaveURL(new RegExp(`q=${record.payment_id}`))
  await page.getByRole('link', { name: record.subject, exact: true }).click()
  // Secondary corrections remain keyboard operable from More; records preserve the draft.
  const more = page.getByRole('button', { name: 'More Case actions', exact: true })
  await more.focus()
  await page.keyboard.press('Enter')
  await page.locator('#journey-more-menu').getByRole('button', { name: 'Record an outcome', exact: true }).press('Enter')
  await expect(page.getByRole('region', { name: 'Stage corrections' })).toBeVisible()
  await editCaseDetails(page)
  await page.getByLabel('Reference', { exact: true }).fill('UNSAVED-KEYBOARD-DRAFT')
  await openCasePanel(page, 'case-calculations')
  const calculation = page.getByRole('region', { name: 'Above EA calculation' })
  await expect(calculation.getByRole('button', { name: 'Calculate from saved case' })).toBeDisabled()
  // A paused action says why and offers the way back.
  await calculation.getByRole('button', { name: 'Go to details', exact: true }).click()
  await expect(page.getByLabel('Reference', { exact: true })).toHaveValue('UNSAVED-KEYBOARD-DRAFT')
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
  await page.getByRole('link', { name: 'Back to workspace' }).click()
  await expect(search).toHaveValue(record.payment_id)
  await expect(page).toHaveURL(/show=all/)
  await expect(page.getByRole('link', { name: record.subject, exact: true })).toBeVisible()
})

test('create dialog traps focus, restores its trigger and cannot close during submission', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page)
  await page.getByRole('button', { name: 'New case', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New payment case' })
  await expect(dialog.getByLabel('Subject', { exact: false })).toBeFocused()
  await dialog.getByRole('button', { name: 'Close', exact: true }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(dialog.getByRole('button', { name: 'Discard draft', exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused()
  await page.getByLabel('Subject', { exact: false }).fill('Keyboard modal draft')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New case', exact: true })).toBeFocused()
  await page.getByRole('button', { name: 'New case', exact: true }).click()
  await expect(page.getByLabel('Subject', { exact: false })).toHaveValue('Keyboard modal draft')
  await page.getByLabel('Description', { exact: false }).fill('Synthetic focus test.')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/cases', async route => { if (route.request().method() === 'POST') await gate; await route.continue() })
  try {
    await page.getByRole('button', { name: 'Create case', exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Creating…', exact: true })).toBeDisabled()
    await expect(page.getByLabel('Subject', { exact: false })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeDisabled()
    await noPageOverflow(page)
  } finally { release() }
  await expect(page.getByRole('heading', { name: 'Payment case created' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open case', exact: true })).toBeFocused()
})

test('all case panels remain readable at phone, tablet and desktop widths', async ({ page }) => {
  await login(page)
  const record = await createFixture(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`/cases/${record.id}#case-calculations`)
  await page.getByRole('button', { name: 'Calculate from saved case' }).click()
  await openCasePanel(page, 'case-calculations')
  await expect(page.getByRole('article', { name: 'Saved calculation result' })).toContainText('$150.00')
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    for (const id of ['case-details', 'case-calculations', 'case-workflow', 'case-comments']) {
      const panel = await openCasePanel(page, id)
      await expect(panel).toBeInViewport()
      await noPageOverflow(page)
    }
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `test-results/ui-case-${width}.png`, fullPage: true })
    // Update history is a persistent column beside the sections on wide screens and below them on narrow ones.
    await openCasePanel(page, 'case-history')
    const history = page.locator('#case-history')
    await history.scrollIntoViewIfNeeded()
    await expect(history).toBeVisible()
    await noPageOverflow(page)
    await page.getByRole('link', { name: 'Back to workspace' }).click()
    await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
    await noPageOverflow(page)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `test-results/ui-workspace-${width}.png`, fullPage: true })
    await page.goto(`/cases/${record.id}`)
  }
  expect(errors).toEqual([])
})

test('account search and status confirmation are usable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login(page, 'ci-e2e-admin')
  await page.getByRole('searchbox', { name: 'Search accounts' }).fill('ci-e2e-target')
  const accounts = page.getByRole('table', { name: 'Accounts and their assigned access, status and available actions' })
  await expect(accounts.locator('tbody tr')).toHaveCount(1)
  await noPageOverflow(page)
  await page.getByRole('button', { name: /^Deactivate / }).click()
  const dialog = page.getByRole('dialog', { name: 'Deactivate account', exact: true })
  await expect(dialog.getByRole('button', { name: 'Close Deactivate account', exact: true })).toBeFocused()
  await dialog.locator('[data-note-label="Reason"] button').focus()
  await expect(dialog.getByRole('button', { name: 'Confirm deactivation' })).toBeDisabled()
  await noPageOverflow(page)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.screenshot({ path: 'test-results/ui-account-dialog-390.png', fullPage: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Deactivate / })).toBeFocused()
  await expect(accounts).toContainText('Active')
})

// Each width exercises the complete flow with its own normal test timeout.
// Eight independent viewport journeys must not share a single 30-second budget.
for (const width of [320, 375, 390, 768, 1024, 1100, 1280, 1440]) {
  test(`task sections retain comments and keep controls reachable at ${width}px`, async ({ page }) => {
    await login(page)
    const record = await createFixture(page)
    await page.goto(`/cases/${record.id}#case-calculations`)
    await page.getByRole('button', { name: 'Calculate from saved case' }).click()
    // The address opened Calculation as a record; the approval is the current step.
    await page.getByRole('button', { name: 'Back to current step', exact: true }).click()
    await expect(page.getByRole('form', { name: 'Was this request approved?' })).toBeVisible()
    await page.setViewportSize({ width, height: 844 })
    await openCasePanel(page, 'case-comments')
    const composer = page.getByRole('textbox', { name: 'Comment', exact: true })
    await composer.focus()
    await composer.scrollIntoViewIfNeeded()
    await expect(composer).toBeFocused()
    await composer.fill(`Draft retained at ${width}`)
    await openCasePanel(page, 'case-payment-review')
    await openCasePanel(page, 'case-comments')
    await expect(composer).toHaveValue(`Draft retained at ${width}`)
    await composer.fill('')
    await expect(page.getByRole('region', { name: 'Current step', exact: true })).toHaveCount(0)
    await noPageOverflow(page)
    await openCasePanel(page, 'case-history')
    await expect(page.locator('#case-history')).toBeInViewport()
    await page.getByRole('button', { name: 'Close History', exact: true }).click()
    await openCasePanel(page, 'case-calculations')
    const refresh = page.getByRole('button', { name: 'Refresh calculations', exact: true })
    const refreshed = page.waitForResponse(response => response.url().endsWith(`/cases/${record.id}/calculations`) && response.request().method() === 'GET')
    await refresh.click()
    await refreshed
    await expect(refresh).toBeEnabled()
    await refresh.focus()
    await refresh.scrollIntoViewIfNeeded()
    expect(await refresh.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    })).toBe(true)
    await noPageOverflow(page)
    await page.screenshot({ path: `test-results/ui-scrolled-${width}.png` })
    const skip = page.getByRole('link', { name: 'Skip to content', exact: true })
    await skip.focus()
    await skip.press('Enter')
    await expect(page.locator('#main-content')).toBeFocused()
    await expect(page.getByRole('article', { name: 'Saved calculation result' })).toContainText('$150.00')
  })
}
