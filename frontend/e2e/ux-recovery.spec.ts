import { expect, test, type Page } from '@playwright/test'
import { openCasePanel } from './case-ui.ts'
import { expectFits } from './page-ready.ts'

const placeholder = 'Add the details a colleague needs.'
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=', 'base64')

// These records belong to the disposable E2E database, never the deployed demo.
async function fixture(page: Page) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill('ci-e2e-ops')
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cases & follow-ups', exact: true, level: 1 })).toBeVisible()
  const csrf = (await page.context().cookies()).find(cookie => cookie.name === 'donut-dev-csrf')!.value
  const headers = { Origin: new URL(page.url()).origin, 'X-CSRF-Token': csrf }
  const response = await page.request.post('/api/cases', { headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, data: { subject: `Synthetic UX recovery ${Date.now()}`, description: 'Disposable interaction regression fixture.' } })
  expect(response.status(), await response.text()).toBe(201)
  const record = await response.json()
  const blocker = await page.request.post(`/api/cases/${record.id}/blockers`, { headers, data: { expected_version: record.version, description: 'Synthetic missing confirmation', kind: 'ordinary' } })
  expect(blocker.status(), await blocker.text()).toBe(201)
  await page.goto(`/cases/${record.id}`)
  await openCasePanel(page, 'case-blockers')
  return record
}

async function openResolution(page: Page) {
  await page.getByRole('button', { name: /^Resolve blocker: Synthetic missing confirmation/ }).click()
  const form = page.getByRole('form', { name: 'Resolve blocker', exact: true })
  await expect(form.getByLabel('Upload evidence files')).toBeEnabled()
  return form
}

test('empty rich-note guidance survives validation and upload locking, then yields to actual typed content', async ({ page }) => {
  const record = await fixture(page)
  let finishUpload!: () => void
  const pending = new Promise<void>(resolve => { finishUpload = resolve })
  await page.route(`**/api/cases/${record.id}/evidence?filename=*`, async route => {
    await pending
    await route.fulfill({ status: 422, json: { error: { code: 'INVALID_EVIDENCE', message: 'Synthetic upload rejected; choose another file.' } } })
  })
  const form = await openResolution(page)
  const trigger = form.getByRole('button', { name: 'Add Resolution note', exact: true })
  await form.getByRole('button', { name: 'Resolve blocker', exact: true }).click()
  await expect(trigger).toHaveAttribute('aria-invalid', 'true')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Resolution note', exact: true })
  const note = dialog.getByRole('textbox', { name: 'Resolution note', exact: true })
  await expect(note).toHaveValue('')
  await expect(note).toHaveAttribute('placeholder', placeholder)
  await expect(note).toHaveAttribute('aria-invalid', 'true')
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  try {
    await form.getByLabel('Upload evidence files').setInputFiles({ name: 'synthetic-rejected.png', mimeType: 'image/png', buffer: image })
    await expect(trigger).toBeDisabled()
  } finally { finishUpload() }
  await expect(form.getByRole('alert').filter({ hasText: 'Synthetic upload rejected' })).toBeVisible()
  await expect(trigger).toBeEnabled()
  await trigger.click()
  await expect(note).toHaveAttribute('placeholder', placeholder)
  await note.pressSequentially('Source checked')
  await expect(note).toHaveValue('Source checked')
  await expect(note).toHaveAttribute('aria-invalid', 'false')
  for (const _ of 'Source checked') await note.press('ArrowLeft')
  await note.pressSequentially('Payroll ')
  await expect(note).toHaveValue('Payroll Source checked')
  await note.fill('')
  await expect(note).toHaveValue('')
  await expect(note).toHaveAttribute('placeholder', placeholder)
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
})

test('nested file drags stay highlighted and one uploaded evidence row supports selection, private preview and removal', async ({ page }, info) => {
  const record = await fixture(page)
  let finishUpload!: () => void
  const pending = new Promise<void>(resolve => { finishUpload = resolve })
  let uploads = 0
  const file = { id: 'synthetic-ux-file', version: 1, filename: 'synthetic-confirmation.png', media_type: 'image/png', size_bytes: image.length, sha256: 'synthetic-e2e', uploaded_by_user_id: 'synthetic-user', uploaded_at: '2026-10-22T03:00:00Z' }
  await page.route(`**/api/cases/${record.id}/evidence?filename=*`, async route => {
    uploads++
    await pending
    await route.fulfill({ status: 201, json: file })
  })
  await page.route(`**/api/cases/${record.id}/evidence/${file.id}/*`, route => route.fulfill({ contentType: 'image/png', headers: { 'X-Preview-Pages': '1' }, body: image }))
  const form = await openResolution(page)
  const drop = form.getByRole('group', { name: 'Evidence upload drop zone' })
  const child = drop.getByText('Upload files', { exact: true })
  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['synthetic image bytes'], 'synthetic-confirmation.png', { type: 'image/png' }))
    return transfer
  })
  await drop.dispatchEvent('dragenter', { dataTransfer })
  await expect(drop).toHaveClass(/is-dragging/)
  await child.dispatchEvent('dragenter', { dataTransfer })
  await child.dispatchEvent('dragleave', { dataTransfer })
  await expect(drop).toHaveClass(/is-dragging/)
  await drop.dispatchEvent('dragleave', { dataTransfer })
  await expect(drop).not.toHaveClass(/is-dragging/)
  try {
    await drop.dispatchEvent('dragenter', { dataTransfer })
    await drop.dispatchEvent('drop', { dataTransfer })
    await expect(form.getByLabel('Upload evidence files')).toBeDisabled()
    await expect(drop).not.toHaveClass(/is-dragging/)
    await drop.dispatchEvent('dragenter', { dataTransfer })
    await drop.dispatchEvent('drop', { dataTransfer })
    await expect(drop).not.toHaveClass(/is-dragging/)
    await expect.poll(() => uploads).toBe(1)
  } finally { finishUpload(); await dataTransfer.dispose() }
  await expect(form).toContainText('1 file uploaded and selected.')
  const list = form.getByRole('list', { name: 'Available evidence files' })
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await expect(list.getByText(file.filename, { exact: true })).toHaveCount(1)
  const checkbox = list.getByRole('checkbox', { name: file.filename, exact: true })
  await expect(checkbox).toBeChecked()
  await list.getByRole('button', { name: `Preview: ${file.filename}`, exact: true }).click()
  await expect(list.getByRole('img', { name: `${file.filename}, page 1 of 1` })).toBeVisible()
  await expect(list.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0)
  await list.getByRole('button', { name: `Remove ${file.filename} from resolution`, exact: true }).click()
  await expect(checkbox).not.toBeChecked()
  await expect(list.getByRole('listitem')).toHaveCount(1)
  await checkbox.check()
  await expect(checkbox).toBeChecked()
  await expect(list.getByText(file.filename, { exact: true })).toHaveCount(1)
  expect(uploads).toBe(1)
  await page.setViewportSize({ width: 320, height: 900 })
  await list.scrollIntoViewIfNeeded()
  await expectFits(page)
  await form.screenshot({ path: info.outputPath('evidence-single-row-320.png'), animations: 'disabled' })
})

test('Case tools: the strip opens a side panel and More opens with Enter, close with Escape and focus follows', async ({ page }) => {
  await fixture(page)
  const current = page.getByRole('region', { name: 'Current guided step', exact: true })
  const heading = current.locator('.journey-step-heading h2')
  const strip = page.getByRole('navigation', { name: 'Case status and tools', exact: true })
  // The open blocker is the current step itself, so it stays in the work area.
  await expect(heading).toHaveText('Resolve the open blocker')
  const history = strip.getByRole('button', { name: 'History', exact: true })
  await history.focus()
  await history.press('Enter')
  const side = page.getByRole('complementary', { name: 'History', exact: true })
  await expect(side.getByRole('heading', { name: 'History', exact: true })).toBeFocused()
  await expect(heading).toHaveText('Resolve the open blocker')
  await page.keyboard.press('Escape')
  await expect(side).toHaveCount(0)
  await expect(history).toBeFocused()
  const more = strip.getByRole('button', { name: 'More Case actions', exact: true })
  const menu = page.locator('#journey-more-menu')
  await more.press('Enter')
  await expect(menu).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(menu.getByRole('button', { name: 'Saved details', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(more).toBeFocused()
  await more.press('Enter')
  await menu.getByRole('button', { name: 'Saved details', exact: true }).press('Enter')
  await expect(heading).toHaveText('Details')
  await expect(heading).toBeFocused()
  await current.getByRole('button', { name: 'Back to current step', exact: true }).press('Enter')
  await expect(heading).toHaveText('Resolve the open blocker')
  await expect(heading).toBeFocused()
})
