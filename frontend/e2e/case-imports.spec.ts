import { expect, test, type Page } from '@playwright/test'

// Sprint 2 / 07 acceptance journey for the CSV import screen. Credentials default to the CI account;
// set E2E_USER / E2E_PASSWORD to run it against another environment, such as the development mock.
const USER = process.env.E2E_USER ?? 'ci-e2e-ops'
const PASSWORD = process.env.E2E_PASSWORD ?? 'synthetic-ci-e2e-only'

const HEADER = 'Payment Reference,Title,Description,SOW Reference,Approved Hours,Agreed Rate,Work Start Date,Work End Date,Expected Pay Cycle,PS Code,Chartfield'
const run = Date.now().toString(36).toUpperCase()
const ref = (n: string) => `E2E-${run}-${n}`

function csv(rows: string[]) {
  return { name: 'e2e-payments.csv', mimeType: 'text/csv', buffer: Buffer.from([HEADER, ...rows.map(row => row.replaceAll('SOW-1', `SOW-${run}-1`).replaceAll('SOW-2', `SOW-${run}-2`))].join('\n') + '\n') }
}

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(USER)
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
}

async function openImports(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Upload & compare' }).click()
  await expect(page.getByRole('heading', { name: 'Create payment requests' })).toBeVisible()
}

test('preview, resolve a conflict, exclude a row, confirm, reload and repeat the upload', async ({ page }) => {
  await signIn(page)
  await openImports(page)
  await page.getByRole('button', { name: 'Templates & guide', exact: true }).first().click()
  await expect(page.getByRole('link', { name: /CSV template/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Excel template/ })).toBeVisible()
  await page.getByRole('tab', { name: 'Fields & instructions', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Templates & guide', exact: true })).toContainText('DD/MM/YYYY')
  await page.getByRole('button', { name: 'Close Templates & guide', exact: true }).click()

  const A = ref('A'), B = ref('B'), C = ref('C'), D = ref('D')
  const rowA = `${A},Marking term 3,Assessment marking,SOW-${run}-1,20,300,03/04/2026,30/04/2026,Fortnightly,,`
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv([
    rowA,
    ` ${B.toLowerCase()} ,Workshop day 1,Delivery,SOW-${run}-1,7.5,450,,,,,`,
    rowA,
    `${C},Course design,Module 2,SOW-${run}-2,10,250,,,,,`,
    `${C},Course design,Module 2,SOW-${run}-2,12,250,,,,,`,
    `${D},,Missing title,SOW-${run}-2,-4,abc,01/13/2026,,,,`,
  ]))
  const previewed = page.waitForResponse(r => r.url().endsWith('/api/case-imports/preview') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Preview file' }).click()
  expect((await previewed).status()).toBe(201)

  await expect(page.getByRole('heading', { name: /Review e2e-payments.csv/ })).toBeVisible()
  const stats = page.getByRole('group', { name: 'What will happen' })
  await expect(stats).toContainText('2to create')
  await expect(stats).toContainText('1need a choice')
  await expect(stats).toContainText('1duplicates skipped')
  await expect(stats).toContainText('1invalid')
  const firstRow = page.locator('.import-row').filter({ has: page.getByRole('checkbox', { name: new RegExp(A) }) })
  await firstRow.getByText('All values', { exact: true }).click()
  await expect(firstRow.locator('.import-values')).toContainText('03/04/2026')
  await expect(firstRow.locator('.import-values')).toContainText('30/04/2026')
  await expect(firstRow.locator('.import-values')).not.toContainText('2026-04-03')
  await expect(firstRow.getByRole('list', { name: 'Changed automatically' })).toHaveCount(0)

  // Normalisation is shown and needs no separate acknowledgement.
  await expect(page.getByRole('list', { name: 'Changed automatically' }).first()).toBeVisible()
  // Phase 3 R05: the reference is trimmed but keeps its letter case.
  await expect(page.getByText(B.toLowerCase(), { exact: true }).first()).toBeVisible()
  // The invalid row says what to fix; the conflict candidates sit in one group, none chosen.
  await expect(page.getByRole('list', { name: 'Problems to correct' })).toContainText('Enter the Title')
  const group = page.getByRole('group', { name: new RegExp(`${C} appears 2 times`) })
  await expect(group.getByRole('radio', { checked: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Review and confirm' })).toBeDisabled()

  // Choose the second candidate, then leave row B out.
  await group.getByRole('radio').nth(1).check()
  await expect(stats).toContainText('3to create')
  await page.getByRole('checkbox', { name: new RegExp(B.toLowerCase()) }).uncheck()
  await expect(stats).toContainText('2to create')
  await expect(stats).toContainText('2left out by you')

  // Draft state survives a refresh while the batch is still a preview.
  await page.reload()
  await expect(page.getByRole('heading', { name: /Review e2e-payments.csv/ })).toBeVisible()
  await expect(stats).toContainText('2to create')

  await page.getByRole('button', { name: 'Review and confirm' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Create 2 cases?')
  await dialog.getByRole('button', { name: 'Go back' }).click()
  await page.getByRole('button', { name: 'Review and confirm' }).click()
  const confirmed = page.waitForResponse(r => /\/api\/case-imports\/[^/]+\/confirm$/.test(r.url()))
  await page.getByRole('dialog').getByRole('button', { name: 'Create 2 cases', exact: true }).click()
  expect((await confirmed).ok()).toBeTruthy()

  await expect(page.getByRole('heading', { name: '2 cases created' })).toBeVisible()
  const result = page.getByRole('group', { name: 'Result counts' })
  await expect(result).toContainText('2created')
  await expect(result).toContainText('2left out by you')
  const batchUrl = page.url()
  expect(batchUrl).toContain('batch=')

  // The same result is read again after a refresh.
  await page.reload()
  await expect(page.getByRole('heading', { name: '2 cases created' })).toBeVisible()
  const open = page.getByRole('link', { name: 'Open Case' }).first()
  const href = await open.getAttribute('href')
  expect(href).toMatch(/^\/cases\/\d+$/)
  const created = await page.request.get(`/api${href}`)
  expect(created.status()).toBe(200)
  const createdCase = await created.json()
  expect(createdCase.subject).toBe('Marking term 3')
  expect(createdCase.work_start_date).toBe('2026-04-03')
  expect(createdCase.work_end_date).toBe('2026-04-30')

  // Uploading an equivalent file again changes nothing: every reference is already imported.
  await page.getByRole('button', { name: 'Import another file' }).click()
  // An older ISO template represents the same dates and must still be a duplicate.
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv([rowA.replace('03/04/2026,30/04/2026', '2026-04-03,2026-04-30')]))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('1duplicates skipped')
  // Nothing is selected, and the confirmation says so plainly before it closes the import with no cases.
  await page.getByRole('button', { name: 'Review and confirm' }).click()
  await expect(page.getByRole('dialog')).toContainText('Finish without creating cases?')
  await page.getByRole('dialog').getByRole('button', { name: 'Go back' }).click()
  await page.getByRole('button', { name: 'Choose another file' }).click()

  // Changed content for an imported reference conflicts and offers no overwrite.
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv([`${A},Marking term 3,Assessment marking,SOW-${run}-1,25,300,2026-10-01,2026-10-31,Fortnightly,,`]))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.getByText('Conflicts with an existing case')).toBeVisible()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('0to create')
})

test('file problems say what to correct and nothing is created', async ({ page }) => {
  await signIn(page)
  await openImports(page)

  await page.getByLabel('Import file', { exact: true }).setInputFiles({ name: 'wrong.csv', mimeType: 'text/csv', buffer: Buffer.from('Payment Reference,Title,Owner\nX,Y,Z\n') })
  await page.getByRole('button', { name: 'Preview file' }).click()
  const problem = page.locator('.import-problem')
  await expect(problem).toContainText('do not match the import template')
  await expect(problem).toContainText('Column "Owner"')
  await expect(problem).toContainText('Nothing was saved')

  const tooMany = Array.from({ length: 101 }, (_, i) => `${ref('M' + i)},T${i},Description,,,,,,,,`)
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv(tooMany))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.locator('.import-problem')).toContainText('at most 100 records')

  await page.getByLabel('Import file', { exact: true }).setInputFiles({ name: 'old.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from('x') })
  await expect(page.getByRole('alert').filter({ hasText: '.csv or .xlsx' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Preview file' })).toBeDisabled()
})

test('a 100-row preview stays readable on a phone and on the demo laptop', async ({ page }) => {
  await signIn(page)
  await openImports(page)
  const rows = Array.from({ length: 100 }, (_, i) => `${ref('L' + i)},${'Long title '.repeat(12)}${i},${'Long description '.repeat(30)},SOW-${'X'.repeat(80)},10,60,2026-10-01,2026-10-31,,,`)
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv(rows))
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.getByRole('group', { name: 'What will happen' })).toContainText('100to create')
  for (const size of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow, `horizontal overflow at ${size.width}px`).toBeLessThanOrEqual(0)
    await page.screenshot({ path: `test-results/import-preview-${size.width}.png` })
  }
})

test('a lost confirmation reply is checked by reading the same import, never by uploading again', async ({ page }) => {
  await signIn(page)
  await openImports(page)
  await page.getByLabel('Import file', { exact: true }).setInputFiles(csv([`${ref('LOST')},Reply lost,Disposable,,,,,,,,`]))
  let previews = 0
  page.on('request', request => { if (request.url().endsWith('/api/case-imports/preview') && request.method() === 'POST') previews++ })
  await page.getByRole('button', { name: 'Preview file' }).click()
  await expect(page.getByRole('heading', { name: /Review e2e-payments.csv/ })).toBeVisible()

  // The server commits the import, but the browser never receives the reply.
  await page.route(/\/api\/case-imports\/[^/]+\/confirm$/, async route => { await route.fetch(); await route.abort('connectionreset') })
  await page.getByRole('button', { name: 'Review and confirm' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Create 1 case', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'could not tell whether' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await page.unroute(/\/api\/case-imports\/[^/]+\/confirm$/)
  await page.getByRole('button', { name: 'Check this import' }).click()
  await expect(page.getByRole('heading', { name: '1 case created' })).toBeVisible()
  expect(previews, 'only the first, deliberate upload').toBe(1)
})
