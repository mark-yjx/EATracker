import { expect, type Page } from '@playwright/test'

/** Use visible responsive navigation; never click a hidden desktop link. */
export async function openAppArea(page: Page, name: string) {
  const link = page.getByRole('link', { name, exact: true })
  if (!await link.first().isVisible()) {
    const more = page.getByRole('button', { name: 'More', exact: true })
    await expect(more).toBeVisible()
    await more.click()
    await expect(page.getByRole('dialog', { name: 'More', exact: true })).toBeVisible()
  }
  await link.filter({ visible: true }).first().click()
}
