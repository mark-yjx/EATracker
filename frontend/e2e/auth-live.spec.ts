import { fillNote } from './case-ui.ts'
import { test, expect, type Page } from '@playwright/test'

// Only the disposable real-backend harness in dev/run-auth-verification.py.
test.skip(process.env.S2_AUTH_LIVE !== '1', 'Requires the isolated S2-02 verification backend, never shared Demo.')
const password = 'Synthetic-Auth-Verification-38!'
async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}
// Left navigation order from the approved redesign: working areas first, then Accounts and Settings & Policies.
const navOrder = ['Workspace', 'Reconciliation', 'Imports', 'Payroll', 'Insights', 'Accounts', 'Settings & Policies']
const navLabels: Record<string, string> = { Workspace: 'Cases & follow-ups', Reconciliation: 'Reconcile payments', Imports: 'Upload & compare', Payroll: 'Payroll calendar', Insights: 'Reports' }
for (const [username, label, areas] of [
  ['s2-demo-ops-a', 'Operations', ['Workspace', 'Reconciliation', 'Payroll', 'Insights', 'Imports', 'Settings & Policies']],
  ['s2-demo-admin-only', 'Account administration', ['Accounts', 'Settings & Policies']],
  ['s2-demo-ops-admin', 'Operations · Account administration', ['Workspace', 'Reconciliation', 'Payroll', 'Insights', 'Imports', 'Accounts', 'Settings & Policies']],
] as const) {
  test(`real API capability matrix: ${username}`, async ({ page }) => {
    await signIn(page, username)
    await expect(page.getByRole('navigation', { name: 'Main', exact: true }).locator('.rd-lbl > strong')).toHaveText(navOrder.filter(area => (areas as readonly string[]).includes(area)).map(area => navLabels[area] ?? area))
    const me = await (await page.request.get('/api/me')).json()
    await expect(page.getByRole('button', { name: `Account: ${me.user.display_name}, ${label}`, exact: true })).toBeVisible()
    const permitted = new Set<string>(areas)
    expect((await page.request.get('/api/cases')).status()).toBe(permitted.has('Workspace') ? 200 : 403)
    expect((await page.request.get('/api/accounts')).status()).toBe(permitted.has('Accounts') ? 200 : 403)
  })
}

test('real independent sessions: Ops Case actions and admin deactivate/re-enable', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000)
  const first = await browser.newContext({ baseURL: testInfo.project.use.baseURL }), second = await browser.newContext({ baseURL: testInfo.project.use.baseURL }), colleague = await browser.newContext({ baseURL: testInfo.project.use.baseURL })
  try {
    const targetA = await first.newPage(), targetB = await second.newPage(), ops = await colleague.newPage()
    await signIn(page, 's2-demo-admin-only')
    await signIn(targetA, 's2-demo-ops-target')
    await signIn(targetB, 's2-demo-ops-target')
    await signIn(ops, 's2-demo-ops-a')
    const sessionA = (await first.cookies()).find(cookie => cookie.name === 'donut-dev-session')?.value
    const sessionB = (await second.cookies()).find(cookie => cookie.name === 'donut-dev-session')?.value
    expect(sessionA).toBeTruthy(); expect(sessionB).toBeTruthy(); expect(sessionA === sessionB).toBe(false)
    const subject = `S2-38 independent-session Case ${Date.now()}`
    await targetA.getByRole('button', { name: 'New case', exact: true }).click()
    await targetA.getByLabel('Subject', { exact: false }).fill(subject)
    await targetA.getByLabel('Description', { exact: false }).fill('Synthetic S2-38 browser verification only.')
    const saved = targetA.waitForResponse(response => response.url().endsWith('/api/cases') && response.request().method() === 'POST')
    await targetA.getByRole('button', { name: 'Create case', exact: true }).click()
    expect((await saved).status()).toBe(201)
    const record = await (await saved).json()
    await targetA.getByRole('button', { name: 'Open case', exact: true }).click()
    await expect(targetA.getByRole('heading', { name: subject, exact: true })).toBeVisible()
    const row = page.getByRole('row').filter({ hasText: 's2-demo-ops-target' })
    await row.getByRole('button', { name: /^Deactivate / }).click()
    await fillNote(page, 'Reason', 'Synthetic S2-38 independent-session verification')
    await page.getByRole('button', { name: 'Confirm deactivation', exact: true }).click()
    await expect(row.getByRole('button', { name: /^Re-enable / })).toBeVisible()
    await targetA.getByRole('button', { name: /^Account:/ }).click()
    await targetA.getByRole('menuitem', { name: 'Check my access', exact: true }).click()
    await targetB.getByRole('button', { name: 'Refresh workspace', exact: true }).click()
    await expect(targetA.getByRole('heading', { name: 'Your session ended' })).toBeVisible()
    await expect(targetB.getByRole('heading', { name: 'Your session ended' })).toBeVisible()
    await ops.getByRole('searchbox', { name: 'Search cases', exact: true }).fill(record.payment_id)
    await expect(ops.getByRole('link', { name: record.subject, exact: true })).toBeVisible()
    await row.getByRole('button', { name: /^Re-enable / }).click()
    await fillNote(page, 'Reason', 'End synthetic verification')
    await page.getByRole('button', { name: 'Confirm re-enable', exact: true }).click()
    await expect(row.getByRole('button', { name: /^Deactivate / })).toBeVisible()
    expect((await targetB.request.get('/api/me')).status()).toBe(401)
    await signIn(targetA, 's2-demo-ops-target')
    await expect(targetA.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
    expect((await targetB.request.get('/api/me')).status()).toBe(401)
    await page.screenshot({ path: testInfo.outputPath('accounts-after-reenable.png'), fullPage: true })
  } finally { await Promise.all([first.close(), second.close(), colleague.close()]) }
})
