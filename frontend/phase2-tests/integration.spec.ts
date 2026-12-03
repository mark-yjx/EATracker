import { expect, test } from '@playwright/test'
import { fillNote } from '../e2e/case-ui.ts'

for (const width of [1440, 390]) {
  test(`synthetic handoff flow at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1000 })
    const errors: string[] = []
    const backendRequests: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) backendRequests.push(request.url()) })
    await page.goto('/review/phase2')
    await expect(page.getByRole('heading', { name: 'Case review and retained records' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Mark as archived', exact: true })).toHaveCount(0)
    await page.getByLabel('Permission scenario').selectOption('executor')
    await page.getByRole('button', { name: 'Mark as archived', exact: true }).click()
    await fillNote(page, 'Reason for archiving', 'Duplicate source record')
    await page.getByRole('button', { name: 'Confirm Archived' }).click()
    await expect(page.getByText('Archived', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Update history' })).toBeVisible()
    await expect(page.getByText('Original stage: Approved', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /restore|delete/i })).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath('deprecated.png'), fullPage: true })
    await page.getByLabel('Permission scenario').selectOption('sysadmin')
    await page.getByLabel('Rule scenario').selectOption('confirmed')
    await page.getByLabel('Threshold amount (AUD)').fill('234.56')
    await fillNote(page, 'Reason for threshold change', 'Synthetic integration check')
    await page.getByRole('button', { name: 'Save review settings' }).click()
    await expect(page.getByText('AUD 234.56', { exact: true })).toBeVisible()
    await expect(page.getByText('preview-audit-2', { exact: true })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('settings.png'), fullPage: true })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(errors).toEqual([])
    expect(backendRequests).toEqual([])
  })
}
