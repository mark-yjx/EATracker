export type DemoLogin = { label: string; username: string; password: string }

/** An optional, explicitly published list of synthetic demo accounts. */
export function parseDemoLogins(value: unknown): DemoLogin[] {
  if (!value || typeof value !== 'object' || !('accounts' in value) || !Array.isArray(value.accounts) || value.accounts.length > 10) return []
  const accounts: DemoLogin[] = []
  for (const entry of value.accounts) {
    if (!entry || typeof entry !== 'object') return []
    const { label, username, password } = entry
    if (typeof label !== 'string' || !label.trim() || label.length > 100 || typeof username !== 'string' || !username.trim() || username.length > 150 || typeof password !== 'string' || !password || password.length > 256) return []
    if (accounts.some(account => account.username === username)) return []
    accounts.push({ label, username, password })
  }
  return accounts
}

export async function loadDemoLogins(signal: AbortSignal): Promise<DemoLogin[]> {
  try {
    const response = await fetch('/demo-access.json', { signal, credentials: 'omit', cache: 'no-store', redirect: 'error' })
    if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json')) return []
    const text = await response.text()
    return text.length <= 16_384 ? parseDemoLogins(JSON.parse(text)) : []
  } catch { return [] }
}
