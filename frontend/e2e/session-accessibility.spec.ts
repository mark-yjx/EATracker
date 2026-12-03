import { expect, test } from '@playwright/test'
import { signInSynthetic } from './phase3-auth.ts'

test('an idle reader can extend the session from the keyboard without losing their search', async ({ page }) => {
  await page.clock.install()
  await signInSynthetic(page, 'ci-e2e-ops', 'synthetic-ci-e2e-only')
  const search = page.getByRole('searchbox', { name: 'Search cases' })
  await search.fill('Synthetic')
  const identity = await (await page.request.get('/api/me')).json()
  await page.clock.fastForward((identity.session_timing.idle_remaining_seconds - identity.session_timing.warning_seconds + 2) * 1000)
  const dialog = page.getByRole('dialog', { name: 'Your session will end soon' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: /^Close/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: 'Stay signed in' })).toBeFocused()
  const renewed = page.waitForRequest(r => r.url().endsWith('/api/me') && r.headers()['x-user-activity'] === '1')
  await page.keyboard.press('Enter')
  await renewed
  await expect(dialog).toBeHidden()
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('Synthetic')
})
