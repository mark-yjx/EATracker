import { expect, type Locator, type Page } from '@playwright/test'

/** Choose a labelled option in the responsive filter used by management pages. */
export async function chooseFilter(scope: Page | Locator, label: string, option: string) {
  const page = 'page' in scope ? scope.page() : scope
  const trigger = scope.getByRole('button', { name: new RegExp(`^${label}:`) })
  await trigger.click()
  await page.getByRole('listbox', { name: label, exact: true }).getByRole('option', { name: option, exact: true }).click()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
}
