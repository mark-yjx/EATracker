import type { Locator } from '@playwright/test'

/** Open the same progressive controls as an operator; never force hidden inputs. */
export async function openDetail(panel: Locator, summary: string) {
  const trigger = panel.locator('summary').filter({ hasText: summary }).first()
  if (await trigger.locator('..').getAttribute('open') === null) await trigger.click()
}
