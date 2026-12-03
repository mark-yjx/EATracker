import { fillNote, emptyAttentionPage } from './case-ui.ts'
import { test, expect, type Page } from '@playwright/test'
import type { Identity } from '../src/api/auth.ts'
import { emptyCaseForm } from '../src/validation.ts'

const identity = (name: string, capabilities: string[]): Identity => ({ user: { id: name, username: name, display_name: name, active: true }, capabilities, operations_team_id: capabilities.includes('operations') ? 'team' : null })
const ops = identity('Demo Ops A', ['operations'])
const admin = identity('Demo Account Admin', ['account_admin'])
const combined = identity('Demo Operations and Account Admin', ['operations', 'account_admin'])
const target = { id: 'target', username: 's2-demo-ops-target', display_name: 'Demo target', capabilities: ['operations'], active: true, version: 1, operations_team_id: 'team' }

async function server(page: Page, initial: Identity) {
  const state = { current: initial as Identity | null, denyStatus: false, patches: 0, reads: [] as string[] }
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/api/')) return route.fallback()
    state.reads.push(path)
    let json: unknown = []
    if (path === '/api/auth/login') {
      state.current = route.request().postDataJSON().username === 'B' ? identity('B', ['operations']) : initial
      return route.fulfill({ json: state.current })
    }
    if (path === '/api/auth/logout') { state.current = null; return route.fulfill({ status: 204 }) }
    if (!state.current) return route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: 'Session ended.' } } })
    if (path === '/api/me') return route.fulfill({ json: state.current })
    if (path.startsWith('/api/accounts') && route.request().method() === 'PATCH') {
      state.patches++
      if (state.denyStatus) {
        state.current = { ...state.current, capabilities: ['operations'] }
        return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Account administration required.' } } })
      }
    }
    if (path.startsWith('/api/cases') && !state.current.capabilities.includes('operations')) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Operations required.' } } })
    if (path.startsWith('/api/accounts') && !state.current.capabilities.includes('account_admin')) return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'Account administration required.' } } })
    if (path === '/api/accounts') json = [target]
    if (path === '/api/cases') json = { items: [], total: 0, limit: 20, offset: 0 }
    if (path === '/api/cases/attention') json = emptyAttentionPage
    if (path === '/api/cases/summary') json = { total: 0, stage_counts: {}, blocked_count: 0 }
    return route.fulfill({ json })
  })
  return state
}
const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main', exact: true })
async function signInB(page: Page) {
  await page.getByLabel('Username', { exact: true }).fill('B')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ui-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
}

for (const [account, label, areas] of [
  [ops, 'Operations', ['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Settings & Policies']], [admin, 'Account administration', ['Accounts', 'Settings & Policies']],
  [combined, 'Operations · Account administration', ['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Accounts', 'Settings & Policies']],

] as const) {
  test(`capability display and entries: ${label}`, async ({ page }, testInfo) => {
    await server(page, account)
    await page.goto('/')
    await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText([...areas])
    await page.getByRole('button', { name: `Account: ${account.user.display_name}, ${label}`, exact: true }).click()
    await expect(page.locator('.account-access-description')).toContainText(account.capabilities.includes('operations') ? 'your team’s payment cases' : 'activate or deactivate')
    if (account.capabilities.includes('operations') && account.capabilities.includes('account_admin')) {
      await expect(page.locator('.account-access-description')).toContainText('activate or deactivate')
      await page.screenshot({ path: testInfo.outputPath('combined-desktop.png'), fullPage: true })
      await page.setViewportSize({ width: 390, height: 844 })
      const mobileOverflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        elements: [...document.querySelectorAll<HTMLElement>('body *')].filter(element => {
          const rect = element.getBoundingClientRect()
          return rect.width > 0 && (rect.right > window.innerWidth + 1 || rect.left < -1 || element.scrollWidth > element.clientWidth + 1)
        }).slice(0, 8).map(element => ({ tag: element.tagName, className: element.className, right: Math.round(element.getBoundingClientRect().right), left: Math.round(element.getBoundingClientRect().left), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth })),
      }))
      expect(mobileOverflow.documentWidth, JSON.stringify(mobileOverflow)).toBeLessThanOrEqual(mobileOverflow.viewportWidth + 1)
      await page.screenshot({ path: testInfo.outputPath('combined-mobile.png'), fullPage: true })
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.keyboard.press('Escape')
      await mainNav(page).getByRole('link', { name: 'Accounts', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible()
      await mainNav(page).getByRole('link', { name: 'Cases & follow-ups', exact: true }).click()
      await expect(page.getByRole('button', { name: 'New case', exact: true })).toBeVisible()
    }
  })
}

test('direct Accounts URL is denied to Ops without fetching accounts', async ({ page }) => {
  const state = await server(page, ops)
  await page.goto('/?view=accounts')
  await expect(page.getByRole('heading', { name: 'Accounts access required' })).toBeVisible()
  expect(state.reads.some(path => path.startsWith('/api/accounts'))).toBe(false)
  await page.getByRole('link', { name: 'Go to Workspace', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
})
test('direct Case URL is denied to an admin without fetching any Case data', async ({ page }) => {
  const state = await server(page, admin)
  await page.goto('/cases/12')
  await expect(page.getByRole('heading', { name: 'Operations Case access required' })).toBeVisible()
  expect(state.reads.some(path => path.startsWith('/api/cases'))).toBe(false)
  await page.getByRole('link', { name: 'Go to Accounts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible()
})
test('an account with no supported capabilities gets no usable privileged action', async ({ page }) => {
  const account = identity('Unassigned', [])
  await server(page, account)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'No application access assigned' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'New case', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Account: Unassigned, No application access/ })).toBeVisible()
})
test('403 refreshes current capabilities without replaying a denied status mutation', async ({ page }) => {
  const state = await server(page, combined)
  state.denyStatus = true
  await page.goto('/?view=accounts')
  await page.getByRole('button', { name: 'Deactivate Demo target', exact: true }).click()
  await fillNote(page, 'Reason', 'Synthetic access-change test')
  await page.getByRole('button', { name: 'Confirm deactivation', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Accounts access required' })).toBeVisible()
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Settings & Policies'])

  await expect(page.locator('.access-update')).toContainText('access has changed')
  expect(state.patches).toBe(1)
})
test('sign out A then sign in B drops A navigation, filters and private draft', async ({ page, baseURL }) => {
  await server(page, combined)
  await page.goto('/')
  await page.getByRole('searchbox', { name: 'Search cases' }).fill('A-private-filter')
  await page.evaluate(draft => sessionStorage.setItem('donut.case-draft.v1', JSON.stringify(draft)), { userId: combined.user.id, submissionId: 'synthetic-A-submission', values: { ...emptyCaseForm, subject: 'A-private-draft' } })
  await mainNav(page).getByRole('link', { name: 'Accounts', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search accounts' }).fill('A-private-account-filter')
  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await signInB(page)
  await expect(page).toHaveURL(new URL('/?view=workspace', baseURL ?? page.url()).href)
  await expect(page.getByRole('searchbox', { name: 'Search cases' })).toHaveValue('')
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Settings & Policies'])

  expect(await page.evaluate(() => Object.values(sessionStorage).join(' '))).not.toContain('A-private')
  await page.getByRole('button', { name: 'New case', exact: true }).click()
  await expect(page.getByLabel('Subject', { exact: false })).toHaveValue('')
})
test('deliberate activity adopts current server capabilities', async ({ page }) => {
  const state = await server(page, combined)
  await page.goto('/')
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Accounts', 'Settings & Policies'])
  state.current = { ...combined, capabilities: ['account_admin'] }
  await page.clock.setFixedTime(new Date(Date.now() + 6 * 60_000))
  await page.getByRole('button', { name: /^Account:/ }).click()
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Accounts', 'Settings & Policies'])
  await expect(page.getByRole('heading', { name: 'Workspace access required', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Go to Accounts', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible()
})

test('access-check outage keeps the session and offers accurate feedback', async ({ page }) => {
  await server(page, combined)
  await page.goto('/')
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Accounts', 'Settings & Policies'])
  await page.route('**/api/me', route => route.abort('failed'))
  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Check my access', exact: true }).click()
  await expect(page.locator('.access-update')).toContainText('could not be checked')
  await expect(mainNav(page).locator('.rd-lbl > strong')).toHaveText(['Cases & follow-ups', 'Upload & compare', 'Reconcile payments', 'Payroll calendar', 'Reports', 'Accounts', 'Settings & Policies'])
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toHaveCount(0)
  await page.unroute('**/api/me')
  await page.getByRole('menuitem', { name: 'Check my access', exact: true }).click()
  await expect(page.locator('.access-update')).toHaveText('Your account access is up to date.')
})

test('a late 401 from A cannot end B’s new session', async ({ page }) => {
  await server(page, combined)
  let release!: () => void
  let started!: () => void
  const pending = new Promise<void>(resolve => { started = resolve })
  await page.route('**/api/accounts?*', async route => {
    started()
    await new Promise<void>(resolve => { release = resolve })
    await route.fulfill({ status: 401, json: { error: { code: 'UNAUTHENTICATED', message: 'Old session ended.' } } })
  })
  await page.goto('/?view=accounts')
  await pending
  const oldSettled = Promise.race([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/accounts'),
    page.waitForEvent('requestfailed', request => new URL(request.url()).pathname === '/api/accounts'),
  ])
  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await signInB(page)
  release()
  await oldSettled
  await expect(page.getByRole('button', { name: 'Account: B, Operations', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Your session ended' })).toHaveCount(0)
})
