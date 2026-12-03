import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { signIn, writeHeaders, ok } from './phase3-release-helpers.ts'
import { captureLoaded } from './cf08-ready.ts'

const backend = fileURLToPath(new URL('../../backend/', import.meta.url))
function moveFixture(team: 'primary' | 'foreign') {
  const python = process.env.CF08_PYTHON_EXECUTABLE
  const args = ['-m', 'scripts.cf08_identity_fixture', team]
  execFileSync(python ?? 'uv', python ? args : ['run', 'python', ...args], { cwd: backend, env: process.env, stdio: 'pipe', timeout: 30_000 })
}
async function signOut(page: Page) {
  await page.getByRole('button', { name: /^Account:/ }).click()
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click()
  await expect(page.getByLabel('Username', { exact: true })).toBeVisible()
}
async function prepareDuplicate(page: Page) {
  const id = randomUUID()
  const csv = `Transaction ID,Employee zID,Amount,Currency,Payment Date,Chartfield\nTX-${id},z1234567,123.45,AUD,30/10/2026,${id}\n`
  const headers = await writeHeaders(page)
  const preview = async (content: string) => ok(await page.request.post('/api/payment-intake/previews', {
    headers, data: { source_name: `Identity ${id}`, source_context: 'Disposable identity acceptance', source_kind: 'synthetic', amount_basis: 'above_ea_supplement', currency: 'AUD', coverage_status: 'partial', file_name: 'identity.csv', file_format: 'csv', content_base64: Buffer.from(content).toString('base64') },
  }))
  const first = await preview(csv)
  await ok(await page.request.post(`/api/payment-intake/${first.id}/confirm`, { headers, data: { selected_row_ids: [first.rows[0].row_id], keep_separate_row_ids: [] } }))
  const ambiguous = await preview(csv.replace(`TX-${id}`, ''))
  expect(ambiguous.rows[0].requires_decision).toBe(true)
  return ambiguous as { id: string; rows: { row_id: string }[] }
}
const paymentKeys = (page: Page) => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('donut.payment.selection.')))

test('CF08 payment identity: same-user refresh, A logout B, and live team switch isolate unconfirmed selections', async ({ page }, info) => {
  test.setTimeout(120_000)
  moveFixture('primary')
  try {
    await signIn(page, 'ci-cf08-payment-identity')
    const identityA = await ok(await page.request.get('/api/me'))
    const batch = await prepareDuplicate(page)
    const url = `/?view=imports&source=payments&payment_batch=${batch.id}`
    await page.goto(url)
    const panel = page.getByRole('region', { name: 'Payment preview', exact: true })
    const keep = panel.getByRole('checkbox', { name: /Keep separate from the similar payment/ })
    const row = panel.getByRole('checkbox').first()
    await row.check()
    await keep.check()
    await page.reload()
    await expect(keep).toBeChecked()
    await expect(row).toBeChecked()
    expect((await ok(await page.request.get(`/api/payment-intake/${batch.id}`))).status).toBe('previewed')
    await captureLoaded(page, info, 'identity-same-user-refresh', keep)
    await signOut(page)
    expect(await paymentKeys(page)).toHaveLength(0)
    await signIn(page, 'ci-e2e-ops')
    expect((await ok(await page.request.get('/api/me'))).user.id).not.toBe(identityA.user.id)
    await page.goto(url)
    await expect(row).not.toBeChecked()
    await expect(keep).not.toBeChecked()
    await captureLoaded(page, info, 'identity-after-logout-other-user', keep)
    await signOut(page)
    await signIn(page, 'ci-cf08-payment-identity')
    await page.goto(url)
    await row.check()
    await keep.check()
    moveFixture('foreign') // Provisioning only; browser identity still comes from the real /api/me.
    await page.getByRole('button', { name: /^Account:/ }).click()
    await page.getByRole('menuitem', { name: 'Check my access', exact: true }).click()
    const switched = await ok(await page.request.get('/api/me'))
    expect(switched.user.id).toBe(identityA.user.id)
    expect(switched.operations_team_id).not.toBe(identityA.operations_team_id)
    // Team changes remount the access-scoped page and refuse the old preview.
    await expect(page.getByRole('alert')).toContainText('preview was not found')
    await expect(panel).toHaveCount(0)
    const keys = await paymentKeys(page)
    expect(keys.some(key => key.includes(encodeURIComponent(identityA.operations_team_id)))).toBe(false)
    // The server must also refuse the original team's preview after the team change.
    expect((await page.request.get(`/api/payment-intake/${batch.id}`)).status()).toBe(404)
    const ownBatch = await prepareDuplicate(page)
    await page.goto(`/?view=imports&source=payments&payment_batch=${ownBatch.id}`)
    await expect(row).not.toBeChecked()
    await expect(keep).not.toBeChecked()
    await captureLoaded(page, info, 'identity-new-team-fresh-selection', keep)
    await info.attach('identity-results', { body: Buffer.from(JSON.stringify({ sameUserRefresh: true, logoutOtherUser: true, liveTeamSwitch: true, oldTeamPreviewDenied: true, previewConfirmedByTheseActions: false })), contentType: 'application/json' })
  } finally { moveFixture('primary') }
})
