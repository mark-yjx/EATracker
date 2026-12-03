import { expect, test, type Page, type Request, type Response } from '@playwright/test'

/** One real form submission. Record authentication failures without credentials,
 * request/response bodies, cookies or a trace of the password field. */
export async function signInSynthetic(page: Page, username: string, password: string) {
  const events: { event: string; method: string; path: string; status?: number; failed?: string; elapsed_ms: number }[] = []
  const started = Date.now()
  let stage = 'loading sign-in form'
  const path = (url: string) => new URL(url).pathname
  const relevant = (url: string) => ['/api/auth/login', '/api/me'].includes(path(url))
  const sent = (request: Request) => {
    if (relevant(request.url())) events.push({ event: 'request', method: request.method(), path: path(request.url()), elapsed_ms: Date.now() - started })
  }
  const received = (response: Response) => {
    if (relevant(response.url())) events.push({ event: 'response', method: response.request().method(), path: path(response.url()), status: response.status(), elapsed_ms: Date.now() - started })
  }
  const failed = (request: Request) => {
    if (relevant(request.url())) events.push({ event: 'failed', method: request.method(), path: path(request.url()), failed: request.failure()?.errorText ?? 'request failed', elapsed_ms: Date.now() - started })
  }
  page.on('request', sent)
  page.on('response', received)
  page.on('requestfailed', failed)
  try {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible()
    await page.getByLabel('Username', { exact: true }).fill(username)
    await page.getByLabel('Password', { exact: true }).fill(password)
    // Check React-controlled inputs before submitting; failure output must not
    // print the password, even when credentials were unexpectedly cleared.
    expect(await page.getByLabel('Username', { exact: true }).inputValue() === username, 'Synthetic username was not retained').toBe(true)
    expect(await page.getByLabel('Password', { exact: true }).inputValue() === password, 'Synthetic password was not retained').toBe(true)
    stage = 'waiting for login response'
    const [response] = await Promise.all([
      page.waitForResponse(r => path(r.url()) === '/api/auth/login' && r.request().method() === 'POST'),
      page.getByRole('button', { name: 'Sign in', exact: true }).click(),
    ])
    expect(response.status(), `Synthetic login returned HTTP ${response.status()}`).toBe(200)
    const identity = await response.json()
    expect(identity?.user?.username === username, 'Login response identity differs from the requested synthetic viewer').toBe(true)
    stage = 'waiting for authenticated shell'
    await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
  } catch (error) {
    await test.info().attach('phase3-auth-diagnostics', {
      body: JSON.stringify({ stage, events }, null, 2), contentType: 'application/json',
    })
    throw error
  } finally {
    page.off('request', sent)
    page.off('response', received)
    page.off('requestfailed', failed)
  }
}
