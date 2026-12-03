import { openCasePanel, openWorkspaceFilters } from './case-ui.ts'
import { expect, test, type Page } from '@playwright/test'
import { expectFits } from './page-ready.ts'

// Sprint 2 / EA-46: review a Case inline in the workspace. Credentials default to the CI account;
// set E2E_USER / E2E_PASSWORD to run it against another environment, such as the development mock.
const USER = process.env.E2E_USER ?? 'ci-e2e-ops'
const PASSWORD = process.env.E2E_PASSWORD ?? 'synthetic-ci-e2e-only'

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(USER)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
}

type Made = { id: number; subject: string }
async function api(page: Page, baseURL: string) {
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = (extra: Record<string, string> = {}) => ({ Origin: new URL(baseURL).origin, 'X-CSRF-Token': csrf, ...extra })
  const run = Date.now().toString(36)
  let n = 0
  return {
    prefix: `Review ${run}`,
    async make(subject: string, body: Record<string, string> = {}): Promise<Made> {
      const response = await page.request.post('/api/cases', {
        headers: headers({ 'Idempotency-Key': `review-${run}-${n++}` }),
        data: { subject, description: `Description of ${subject}.`, ...body },
      })
      expect(response.status(), await response.text()).toBe(201)
      return { id: (await response.json()).id, subject }
    },
    async block(id: number, description: string) {
      const response = await page.request.post(`/api/cases/${id}/blockers`, { headers: headers(), data: { expected_version: 1, description } })
      expect(response.status(), await response.text()).toBe(201)
    },
  }
}

const COMPLETE = { approved_hours: '10', agreed_rate: '50', work_start_date: '2026-09-01', work_end_date: '2026-09-30', expected_pay_cycle: 'Oct 2026' }
const rows = (page: Page) => page.locator('.wl-rows > .wl-row')
const showAllCases = (page: Page) => page.getByRole('group', { name: 'Attention filter' }).getByRole('button', { name: /^All\b/ }).click()

test('opens and closes a Case in place, explains why it needs attention, and keeps the view', async ({ page }, testInfo) => {
  await signIn(page)
  const baseURL = testInfo.project.use.baseURL!
  const { prefix, make, block } = await api(page, baseURL)
  const clear = await make(`${prefix} clear`, COMPLETE)
  const blocked = await make(`${prefix} blocked`, COMPLETE)
  await block(blocked.id, 'Waiting for the signed SOW')
  const missing = await make(`${prefix} missing`, { agreed_rate: '55' })
  await block(missing.id, 'Waiting for missing request details')

  const search = page.getByRole('searchbox', { name: 'Search cases' })
  await search.fill(prefix)
  await expect(rows(page)).toHaveCount(2)
  await showAllCases(page)
  await expect(rows(page)).toHaveCount(3)
  // The row leads with its most serious reason; the other reasons are counted.
  await expect(rows(page).filter({ hasText: 'missing' })).toContainText('Waiting for missing request details')
  await expect(rows(page).filter({ hasText: 'missing' })).not.toContainText('Verify payment evidence')
  await expect(rows(page).filter({ hasText: 'missing' }).getByLabel('1 more reason')).toBeVisible()
  await expect(rows(page).filter({ hasText: clear.subject })).toContainText('On track')

  const toggle = (subject: string) => page.getByRole('button', { name: new RegExp(`^(Review|Hide) ${subject}$`) })
  const button = toggle(blocked.subject)
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await button.focus()
  await page.keyboard.press('Enter')
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await expect(button).toBeFocused()
  const review = page.getByRole('region', { name: `Review of ${blocked.subject}` })
  await expect(rows(page).filter({ hasText: blocked.subject })).toContainText('Waiting for the signed SOW')
  await expect(review).toContainText(`Description of ${blocked.subject}.`)
  await expect(review.getByRole('link', { name: 'Open case' })).toHaveAttribute('href', `/cases/${blocked.id}`)

  // The view stays as it was: search text, result list and the other rows are untouched.
  await expect(search).toHaveValue(prefix)
  await expect(rows(page)).toHaveCount(3)
  await toggle(missing.subject).click()
  await expect(rows(page).filter({ hasText: missing.subject })).toContainText('Missing calculation inputs: hours, work start, work end')
  await expect(review).toHaveCount(0)

  // Escape inside the review closes it and returns focus to its button.
  await page.getByRole('region', { name: `Review of ${missing.subject}` }).getByRole('link', { name: 'Open case' }).focus()
  await page.keyboard.press('Escape')
  await expect(toggle(missing.subject)).toBeFocused()
  await expect(toggle(missing.subject)).toHaveAttribute('aria-expanded', 'false')
  await expect(review).toHaveCount(0)

  await toggle(clear.subject).click()
  await expect(page.getByRole('region', { name: `Review of ${clear.subject}` })).toContainText('No saved comparison is available')

  await page.getByRole('region', { name: `Review of ${clear.subject}` }).getByRole('link', { name: 'Open case' }).click()
  await expect(page).toHaveURL(new RegExp(`/cases/${clear.id}$`))
})

test('keeps the page and filters while rows open, and drops rows that leave the page', async ({ page }, testInfo) => {
  await signIn(page)
  const { prefix, make } = await api(page, testInfo.project.use.baseURL!)
  for (let index = 0; index < 21; index++) await make(`${prefix} ${String(index).padStart(2, '0')}`, COMPLETE)
  await showAllCases(page)
  await openWorkspaceFilters(page)
  await page.getByRole('searchbox', { name: 'Search cases' }).fill(prefix)
  // The search applies after a short pause; wait for its count so the page change is not undone by it.
  await expect(page.getByRole('navigation', { name: 'Case pages' })).toContainText('of 21')
  await expect(rows(page)).toHaveCount(20)
  await page.getByRole('button', { name: 'Next page' }).click()
  await expect(rows(page)).toHaveCount(1)
  const nav = page.getByRole('navigation', { name: 'Case pages' })
  await expect(nav).toContainText(/21[–-]21 of 21/)
  await rows(page).first().getByRole('button', { name: /^Review / }).click()
  await expect(page.getByRole('region', { name: /^Review of / })).toBeVisible()
  await expect(nav).toContainText(/21[–-]21 of 21/)
  await page.getByRole('button', { name: 'Previous page' }).click()
  await expect(rows(page)).toHaveCount(20)
  await expect(page.getByRole('region', { name: /^Review of / })).toHaveCount(0)
})

test('shows a loading and failure state per row and retries; a late reply never lands under another row', async ({ page }, testInfo) => {
  await signIn(page)
  const { prefix, make } = await api(page, testInfo.project.use.baseURL!)
  const first = await make(`${prefix} first`, COMPLETE)
  const second = await make(`${prefix} second`, COMPLETE)
  await showAllCases(page)
  await openWorkspaceFilters(page)
  await page.getByRole('searchbox', { name: 'Search cases' }).fill(prefix)
  await expect(rows(page)).toHaveCount(2)

  // Every read fails until `outage` is switched off, so a repeated effect run (React dev mode) cannot use the failure up.
  let outage = true
  await page.route(`**/api/cases/${first.id}`, async route => {
    if (route.request().method() !== 'GET') return route.continue()
    if (outage) return route.fulfill({ status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Synthetic row outage.' } } })
    await new Promise(resolve => setTimeout(resolve, 1200))
    return route.continue()
  })
  await page.getByRole('button', { name: `Review ${first.subject}` }).click()
  const failed = page.getByRole('region', { name: `Review of ${first.subject}` })
  await expect(failed.getByRole('alert')).toContainText('Synthetic row outage.')
  await expect(failed.getByRole('link', { name: 'Open case' })).toBeVisible()
  // The other row is not affected by this row's failure.
  await page.getByRole('button', { name: `Review ${second.subject}` }).click()
  await expect(page.getByRole('region', { name: `Review of ${second.subject}` })).toContainText(`Description of ${second.subject}.`)

  // Retry is slow; close the row before the reply arrives. The reply must not appear anywhere.
  await page.getByRole('button', { name: `Review ${first.subject}` }).click()
  await expect(failed.getByRole('alert')).toContainText('Synthetic row outage.')
  outage = false
  await failed.getByRole('button', { name: 'Retry' }).click()
  await expect(failed.getByRole('status')).toContainText('Loading case')
  await page.getByRole('button', { name: `Review ${second.subject}` }).click()
  await page.waitForTimeout(1600)
  await expect(page.getByText(`Description of ${first.subject}.`)).toHaveCount(0)
  await expect(page.getByRole('region', { name: `Review of ${second.subject}` })).toContainText(`Description of ${second.subject}.`)
})

test('an open row fits a phone screen', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 800 })
  await signIn(page)
  const { prefix, make, block } = await api(page, testInfo.project.use.baseURL!)
  const made = await make(`${prefix} narrow ${'long words '.repeat(12)}`.trim(), { agreed_rate: '55' })
  await block(made.id, 'A long blocker reason '.repeat(8).trim())
  await openWorkspaceFilters(page)
  await page.getByRole('searchbox', { name: 'Search cases' }).fill(prefix)
  await expect(rows(page)).toHaveCount(1)
  await rows(page).first().getByRole('button', { name: /^Review / }).click()
  await expect(rows(page).first()).toContainText('A long blocker reason')
  await expectFits(page)
})
