import { execFileSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

// Generate actual workbook bytes using the backend's locked openpyxl dependency.
// No upload/preview/confirmation response is mocked.
function workbook(count: number) {
  const prefix = `BROWSER-${Date.now()}-${count}`
  const buffer = execFileSync(process.env.UV_PROJECT_ENVIRONMENT ? `${process.env.UV_PROJECT_ENVIRONMENT}/bin/python` : '../backend/.venv/bin/python', ['-c', `
import io, sys
from openpyxl import Workbook
book = Workbook()
sheet = book.active
sheet.title = "Cases"
sheet.append(["Payment Reference", "Title", "Description", "Approved Hours"])
for i in range(int(sys.argv[2])):
    sheet.append([f"{sys.argv[1]}-{i}", "Workbook case", "Synthetic browser fixture", 0])
out = io.BytesIO()
book.save(out)
sys.stdout.buffer.write(out.getvalue())
`, prefix, String(count)])
  return { name: `synthetic-${count}.xlsx`, mimeType: XLSX, buffer }
}

async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}

test('real XLSX preview can be taken over and confirmed once by another teammate', async ({ page, browser }) => {
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=imports')
  await page.getByLabel('Import file', { exact: true }).setInputFiles(workbook(1))
  const previewResponse = page.waitForResponse(r => r.url().endsWith('/api/case-imports/preview'))
  await page.getByRole('button', { name: 'Preview file' }).click()
  const preview = await previewResponse
  expect(preview.status()).toBe(201)
  const batch = await preview.json()
  expect(batch.file_format).toBe('xlsx')
  expect(batch.rows[0].values.approved_hours).toBe('0.00')
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('1to create')
  const batchUrl = page.url()
  const teammate = await browser.newContext({ baseURL: new URL(batchUrl).origin })
  try {
    const other = await teammate.newPage()
    await signIn(other, 'ci-e2e-target')
    await other.goto(batchUrl)
    await expect(other.getByRole('heading', { name: 'Review synthetic-1.xlsx' })).toBeVisible()
    await other.getByRole('button', { name: 'Review and confirm' }).click()
    await other.getByRole('dialog').getByRole('button', { name: 'Create 1 case', exact: true }).click()
    await expect(other.getByRole('heading', { name: '1 case created' })).toBeVisible()
    const me = (await (await other.request.get('/api/me')).json()).user.id
    const result = await other.request.get(`/api/case-imports/${batch.id}`)
    expect(result.status()).toBe(200)
    const saved = await result.json()
    expect(saved.confirmed_by_user_id).toBe(me)
    expect(saved.created_by_user_id).not.toBe(me)
    const csrf = (await teammate.cookies()).find(c => c.name === 'donut-dev-csrf')!.value
    const replay = await other.request.post(`/api/case-imports/${batch.id}/confirm`, {
      headers: { Origin: new URL(batchUrl).origin, 'X-CSRF-Token': csrf },
      data: { preview_version: batch.preview_version, excluded_row_ids: [], group_choices: [] },
    })
    expect(replay.status()).toBe(200)
    expect((await replay.json()).result).toEqual(saved.result)
    await page.reload()
    await expect(page.getByRole('heading', { name: '1 case created' })).toBeVisible()
    await other.screenshot({ path: 'test-results/import-xlsx-takeover.png', fullPage: true })
  } finally {
    await teammate.close()
  }
})

test('real XLSX accepts 100 rows and rejects 101 before any confirmation', async ({ page }) => {
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=imports')
  await page.getByLabel('Import file', { exact: true }).setInputFiles(workbook(100))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('100to create')
  await page.getByRole('button', { name: 'Choose another file' }).click()
  await page.getByLabel('Import file', { exact: true }).setInputFiles(workbook(101))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.locator('.import-problem')).toContainText('at most 100 records')
})

for (const username of ['ci-e2e-admin', 'ci-e2e-foreign']) {
  test(`${username} cannot read or confirm another team's import`, async ({ page, browser }) => {
    await signIn(page, 'ci-e2e-ops')
    await page.goto('/?view=imports')
    await page.getByLabel('Import file', { exact: true }).setInputFiles(workbook(1))
    const response = page.waitForResponse(r => r.url().endsWith('/api/case-imports/preview'))
    await page.getByRole('button', { name: 'Preview file' }).click()
    const batch = await (await response).json()
    const isolated = await browser.newContext({ baseURL: new URL(page.url()).origin })
    try {
      const denied = await isolated.newPage()
      await signIn(denied, username)
      expect((await denied.request.get(`/api/case-imports/${batch.id}`)).status()).toBe(username === 'ci-e2e-admin' ? 403 : 404)
      const csrf = (await isolated.cookies()).find(c => c.name === 'donut-dev-csrf')!.value
      const confirmation = await denied.request.post(`/api/case-imports/${batch.id}/confirm`, {
        headers: { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf },
        data: { preview_version: batch.preview_version, excluded_row_ids: [], group_choices: [] },
      })
      expect(confirmation.status()).toBe(username === 'ci-e2e-admin' ? 403 : 404)
      expect((await (await page.request.get(`/api/case-imports/${batch.id}`)).json()).status).toBe('previewed')
    } finally {
      await isolated.close()
    }
  })
}
