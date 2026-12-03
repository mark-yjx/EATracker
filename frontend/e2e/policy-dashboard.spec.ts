import { chooseFilter } from './filter-controls.ts'
import { fillNote, expectNote } from './case-ui'
import { openAppArea } from './app-navigation.ts'
import { expect, test, type Page } from '@playwright/test'

export async function signInPolicies(page: Page, admin = true) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(admin ? 'ci-e2e-admin' : 'ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  await openAppArea(page, 'Settings & Policies')
  await expect(page.getByRole('heading', { name: 'Settings & Policies', exact: true })).toBeVisible()
}
async function headers(page: Page) {
  const token = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  return { Origin: new URL(page.url()).origin, 'X-CSRF-Token': token }
}

for (const width of [1280, 768, 375]) {
  test(`policy dashboard ${width}: Admin previews and confirms exact change, Operations reads immutable history`, async ({ page, browser }, info) => {
    await page.setViewportSize({ width, height: 900 })
    await signInPolicies(page)
    const before = await (await page.request.get('/api/settings/policies')).json()
    const previous = before.policies.find((row: { kind: string }) => row.kind === 'review')
    const amount = previous.values.threshold === '1000.01' ? '1000.02' : '1000.01'
    await page.getByRole('button', { name: 'Change Difference review', exact: true }).click()
    const editor = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
    await chooseFilter(editor, 'Amount basis', 'Absolute payment difference')
    await editor.getByLabel('Currency', { exact: true }).fill('AUD')
    await editor.getByLabel('Threshold amount', { exact: true }).fill(amount)
    await chooseFilter(editor, 'Boundary', 'At or above (≥)')
    await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic UI acceptance, not a live business decision')
    await fillNote(editor, 'Reason for change', 'Synthetic exact-change policy acceptance')
    await editor.getByRole('button', { name: 'Check change', exact: true }).click()
    const preview = editor.getByRole('region', { name: 'Exact policy change', exact: true })
    await expect(preview).toContainText(`AUD ${amount}`)
    await preview.getByRole('button', { name: 'About this impact', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'About this impact', exact: true })).toContainText('Potential reassessment')
    await page.getByRole('button', { name: 'Close help', exact: true }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await info.attach(`policy-preview-${width}`, { body: await page.screenshot({ fullPage: true, path: info.outputPath('preview.png'), style: '.skip-link:not(:focus) { visibility: hidden; }' }), contentType: 'image/png' })
    await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeDisabled()
    await preview.getByRole('checkbox').check()
    await editor.getByRole('button', { name: 'Confirm change', exact: true }).click()
    await expect(editor.getByRole('status')).toContainText('Policy change recorded')
    const after = await (await page.request.get('/api/settings/policies')).json()
    expect(after.effective_versions.review).toBe(before.latest_versions.review + 1)
    await page.reload()
    await expect(page.getByRole('article', { name: 'Difference review', exact: true })).toContainText(`AUD ${amount}`)
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width, height: 900 } })
    try {
      const reader = await context.newPage()
      await signInPolicies(reader, false)
      await expect(reader.getByRole('button', { name: /^Change (Difference|Delayed|PS)/ })).toHaveCount(0)
      await reader.getByRole('tab', { name: 'Change history', exact: true }).click()
      await reader.getByRole('button', { name: `View policy version ${after.effective_versions.review}`, exact: true }).click()
      await expect(reader.getByRole('dialog', { name: 'Difference review', exact: true })).toContainText('Synthetic exact-change policy acceptance')
      await reader.getByRole('dialog', { name: 'Difference review', exact: true }).getByRole('button', { name: 'Done', exact: true }).click()
      const denied = await reader.request.post(`/api/settings/policies/drafts/${crypto.randomUUID()}/preview`, { headers: await headers(reader), data: { expected_draft_version: 0, expected_policy_version: 0, values: { kind: 'ps_code', required_from_stage: null, decision_reference: 'Synthetic denied attempt' }, reason: 'Synthetic capability test', effective_at: null } })
      expect(denied.status()).toBe(403)
      await reader.getByRole('tab', { name: 'Verification', exact: true }).click()
      await expect(reader.getByRole('tabpanel', { name: 'Verification', exact: true })).toContainText('Not connected')
    } finally { await context.close() }
  })
}

for (const width of [1280, 768, 375]) {
test(`policy expired preview ${width}: retains the draft and cannot send a publication`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 900 })
  await page.clock.install()
  await signInPolicies(page)
  const before = await (await page.request.get('/api/settings/policies')).json()
  await page.getByRole('button', { name: 'Change Difference review', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
  await chooseFilter(editor, 'Amount basis', 'Absolute payment difference')
  await editor.getByLabel('Currency', { exact: true }).fill('AUD')
  await editor.getByLabel('Threshold amount', { exact: true }).fill('1003.07')
  await chooseFilter(editor, 'Boundary', 'At or above (≥)')
  await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic expiry decision')
  await fillNote(editor, 'Reason for change', 'Retain this draft after the real preview expires')
  const response = page.waitForResponse(r => /\/api\/settings\/policies\/drafts\/[^/]+\/preview$/.test(r.url()) && r.request().method() === 'POST')
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  const frozenResponse = await response
  expect(frozenResponse.status()).toBe(201)
  const frozen = await frozenResponse.json()
  await editor.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' }).check()
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeEnabled()
  let publications = 0
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/publish')) publications++ })
  // Advance only the browser clock beyond the real API's expiry. Backend expiry
  // rejection is independently covered by the PostgreSQL publication API tests.
  await page.clock.fastForward(Date.parse(frozen.expires_at) - (await page.evaluate(() => Date.now())) + 1100)
  await expect(editor.getByRole('alert')).toContainText('This preview expired')
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeDisabled()
  await expect(editor.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' })).toBeDisabled()
  await editor.getByRole('button', { name: 'Back to draft', exact: true }).click()
  await expect(editor.getByLabel('Threshold amount', { exact: true })).toHaveValue('1003.07')
  const after = await (await page.request.get('/api/settings/policies')).json()
  expect(after.latest_versions).toEqual(before.latest_versions)
  expect(after.effective_versions).toEqual(before.effective_versions)
  expect(publications).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await info.attach(`policy-expired-${width}`, { body: await page.screenshot({ fullPage: true, path: info.outputPath('expired.png') }), contentType: 'image/png' })
})

test(`policy stale preview ${width} keeps entered values and requires a fresh check after open Cases change`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 })
  await signInPolicies(page)
  await page.getByRole('button', { name: 'Change PS code', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
  await chooseFilter(editor, 'Required from stage', 'Approved')
  await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic PS code decision')
  await fillNote(editor, 'Reason for change', 'Synthetic impact conflict check')
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  await editor.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' }).check()
  // Another operator changes the authoritative open-Case set after the preview.
  const context = await page.context().browser()!.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const ops = await context.newPage(); await signInPolicies(ops, false)
    const created = await ops.request.post('/api/cases', { headers: { ...await headers(ops), 'Idempotency-Key': crypto.randomUUID() }, data: { subject: 'Synthetic policy preview conflict', description: 'Disposable open-Case change' } })
    expect(created.status()).toBe(201)
  } finally { await context.close() }
  await editor.getByRole('button', { name: 'Confirm change', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('Reload current rules')
  await expect(editor.getByRole('button', { name: 'Check change', exact: true })).toBeDisabled()
  await editor.getByRole('button', { name: 'Reload current rules', exact: true }).click()
  await expect(editor.getByLabel('Decision reference', { exact: true })).toHaveValue('Synthetic PS code decision')
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  await expect(editor.getByRole('region', { name: 'Exact policy change', exact: true })).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeDisabled()
})

}

test('catalog outage retains a reviewed draft, locks publication and requires a fresh preview after recovery', async ({ page }) => {
  await signInPolicies(page)
  await page.getByRole('button', { name: 'Change Difference review', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
  await chooseFilter(editor, 'Amount basis', 'Absolute payment difference')
  await editor.getByLabel('Currency', { exact: true }).fill('AUD')
  await chooseFilter(editor, 'Boundary', 'At or above (≥)')
  await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic catalog outage decision')
  await editor.getByLabel('Threshold amount', { exact: true }).fill('1002.09')
  await fillNote(editor, 'Reason for change', 'Synthetic draft retained across catalog outage')
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  await editor.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' }).check()
  let publications = 0
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/publish')) publications++ })
  // Only the catalog read fails. Policy values and all successful responses use the real API.
  await page.route('**/api/settings/policies', route => route.abort('connectionfailed'))
  await editor.getByRole('button', { name: 'Reload current rules', exact: true }).click()
  await expect(page.locator('.policy-alert').filter({ hasText: 'Earlier data and entered drafts are retained' })).toBeVisible()
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toHaveCount(0)
  await expect(editor.getByLabel('Threshold amount', { exact: true })).toHaveValue('1002.09')
  await expectNote(page, 'Reason for change', 'Synthetic draft retained across catalog outage')
  await expect(editor.getByRole('button', { name: 'Check change', exact: true })).toBeDisabled()
  await page.unroute('**/api/settings/policies')
  await editor.getByRole('button', { name: 'Reload current rules', exact: true }).click()
  await expect(editor.getByRole('button', { name: 'Check change', exact: true })).toBeEnabled()
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toHaveCount(0)
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeDisabled()
  expect(publications).toBe(0)
})

test('an EA-rule-only role cannot open policy settings through a direct link', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-supervisor')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Settings & Policies', exact: true })).toHaveCount(0)
  await page.goto('/?view=settings')
  await expect(page.getByRole('form', { name: 'Edit policy draft' })).toHaveCount(0)
  expect((await page.request.get('/api/settings/policies')).status()).toBe(403)
})

test('scheduled delay policy stays future and history stays immutable at 1280, 768 and 375', async ({ page }) => {
  await signInPolicies(page)
  const before = await (await page.request.get('/api/settings/policies')).json()
  await page.getByRole('button', { name: 'Change Delayed-payment follow-up', exact: true }).click()
  const editor = page.getByRole('dialog', { name: /^Change (Difference review|Delayed-payment follow-up|PS code)$/ })
  await editor.getByLabel('Follow-up after days', { exact: true }).fill('0')
  await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic scheduled delay policy')
  await fillNote(editor, 'Reason for change', 'Synthetic scheduling boundary check')
  await editor.getByRole('button', { name: /^Schedule for later/ }).click()
  const futureLocal = await page.evaluate(() => {
    const date = new Date(Date.now() + 86_400_000)
    const two = (value: number) => String(value).padStart(2, '0')
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}`
  })
  await editor.getByLabel('Effective date and time', { exact: true }).fill(futureLocal)
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  await editor.getByRole('checkbox', { name: 'I reviewed these exact values, effective time and affected open Cases.' }).check()
  await editor.getByRole('button', { name: 'Confirm change', exact: true }).click()
  await expect(editor.getByRole('status')).toContainText('Policy change recorded')
  const after = await (await page.request.get('/api/settings/policies')).json()
  expect(after.effective_versions.late_payment).toBe(before.effective_versions.late_payment)
  expect(after.latest_versions.late_payment).toBe(before.latest_versions.late_payment + 1)
  for (const width of [1280, 768, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await page.reload()
    await expect(page.getByRole('article', { name: 'Delayed-payment follow-up', exact: true })).toContainText('Scheduled')
    await page.getByRole('tab', { name: 'Change history', exact: true }).click()
    await chooseFilter(page, 'Policy history', 'Delayed-payment follow-up')
    const history = page.getByRole('tabpanel', { name: 'Change history', exact: true })
    await expect(history).toContainText('Scheduled')
    await expect(history.getByRole('button', { name: /Edit|Delete|Publish/ })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  }
})
