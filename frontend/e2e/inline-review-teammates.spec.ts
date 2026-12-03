import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

// EA-46 evidence on the real backend. Three synthetic accounts: two teammates in one operations team,
// and one account in a different team. Accounts and passwords come from the CI seed (backend/scripts/seed_e2e.py).

const PASSWORD = 'synthetic-ci-e2e-only'

async function signedIn(browser: Browser, baseURL: string, username: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL })
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  return { context, page }
}

async function writeHeaders(context: BrowserContext, origin: string, extra: Record<string, string> = {}) {
  const csrf = (await context.cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  return { Origin: origin, 'X-CSRF-Token': csrf, ...extra }
}

async function addBlocker(context: BrowserContext, origin: string, caseId: number, description: string) {
  const current = await (await context.request.get(`/api/cases/${caseId}`)).json()
  const response = await context.request.post(`/api/cases/${caseId}/blockers`, {
    headers: await writeHeaders(context, origin),
    data: { expected_version: current.version, description, kind: 'ordinary' },
  })
  expect(response.status(), await response.text()).toBe(201)
}

test('a teammate sees the same case and its reasons, the change is stored after a reload, and another team cannot see it', async ({ browser }, testInfo) => {
  // Three sign-ins and several list loads: give the journey more time than the default 30 seconds.
  test.setTimeout(120_000)
  const baseURL = testInfo.project.use.baseURL!
  const origin = new URL(baseURL).origin
  const run = Date.now().toString(36)
  const subject = `Teammate review ${run}`

  const ops = await signedIn(browser, baseURL, 'ci-e2e-ops')
  const target = await signedIn(browser, baseURL, 'ci-e2e-target')
  const foreign = await signedIn(browser, baseURL, 'ci-e2e-foreign')

  const created = await ops.context.request.post('/api/cases', {
    headers: await writeHeaders(ops.context, origin, { 'Idempotency-Key': `teammate-${run}` }),
    data: { subject, description: 'Synthetic two-teammate review fixture.' },
  })
  expect(created.status(), await created.text()).toBe(201)
  const caseId: number = (await created.json()).id
  await addBlocker(ops.context, origin, caseId, 'Waiting for the synthetic SOW')

  // The first teammate opens the row and reads the reason.
  await ops.page.getByRole('searchbox', { name: 'Search cases' }).fill(subject)
  await ops.page.getByRole('button', { name: `Review ${subject}` }).click()
  const opsReview = ops.page.getByRole('region', { name: `Review of ${subject}` })
  await expect(opsReview).toContainText('Waiting for the synthetic SOW')

  // The teammate in the same team finds the same Case and sees the same reason.
  const found = target.page.waitForResponse(response => response.url().includes('/api/cases') && response.request().method() === 'GET' && response.ok())
  await target.page.getByRole('searchbox', { name: 'Search cases' }).fill(subject)
  await found
  await target.page.getByRole('button', { name: `Review ${subject}` }).click()
  await expect(target.page.getByRole('region', { name: `Review of ${subject}` })).toContainText('Waiting for the synthetic SOW')

  // The teammate changes the Case while the first teammate's row is still open in the page.
  await addBlocker(target.context, origin, caseId, 'Rate confirmed by client, pending sign-off')

  // The change is stored: the Case now has two open blockers.
  const blockers = await (await ops.context.request.get(`/api/cases/${caseId}/blockers`)).json()
  expect(blockers.filter((blocker: { is_resolved: boolean }) => !blocker.is_resolved)).toHaveLength(2)

  // The expanded row keeps the attention reasons from the last list load, so the list is searched again before reopening.
  await ops.page.getByRole('button', { name: `Hide ${subject}` }).click()
  const reloaded = ops.page.waitForResponse(response => response.url().includes('/api/cases') && response.request().method() === 'GET' && response.ok())
  await ops.page.getByRole('searchbox', { name: 'Search cases' }).fill('')
  await ops.page.getByRole('searchbox', { name: 'Search cases' }).fill(subject)
  await reloaded
  await ops.page.getByRole('button', { name: `Review ${subject}` }).click()
  await expect(ops.page.getByRole('region', { name: `Review of ${subject}` })).toContainText('Waiting for the synthetic SOW')

  // Another team's account gets no row for this Case, and the API refuses the Case directly.
  const seen = foreign.page.waitForResponse(response => response.url().includes('/api/cases') && response.request().method() === 'GET' && response.ok())
  await foreign.page.getByRole('searchbox', { name: 'Search cases' }).fill(subject)
  await seen
  await expect(foreign.page.getByRole('button', { name: `Review ${subject}` })).toHaveCount(0)
  const direct = await foreign.context.request.get(`/api/cases/${caseId}`)
  expect(direct.ok(), 'a case from another team must not be readable').toBe(false)
  expect(await direct.text()).not.toContain(subject)

  await ops.context.close()
  await target.context.close()
  await foreign.context.close()
})
