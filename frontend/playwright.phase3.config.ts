import { defineConfig, devices } from '@playwright/test'

// This writes synthetic data. Refuse arbitrary deployed/client destinations.
const baseURL = process.env.PHASE3_BASE_URL ?? 'http://127.0.0.1:4173'
const target = new URL(baseURL)
if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
  || target.protocol !== 'http:' || target.username || target.password) {
  throw new Error('Phase 3 browser acceptance requires an isolated loopback HTTP server')
}
if (process.env.PHASE3_SYNTHETIC_ENV !== '1') {
  throw new Error('Set PHASE3_SYNTHETIC_ENV=1 after provisioning a disposable synthetic environment')
}

const reportName = process.env.PHASE3_PROJECT ? `phase3-${process.env.PHASE3_PROJECT}` : 'phase3'

export default defineConfig({
  testDir: './e2e',
  testMatch: 'phase3-acceptance*.spec.ts',
  outputDir: `./test-results/${reportName}`,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: `test-results/${reportName}-junit.xml` }],
    ['html', { outputFolder: `test-results/${reportName}-report`, open: 'never' }],
  ],
  use: { baseURL, trace: 'off', screenshot: 'on', channel: process.env.PHASE3_BROWSER_CHANNEL },
  projects: [
    { name: 'desktop-sydney', use: { ...devices['Desktop Chrome'], locale: 'en-AU', timezoneId: 'Australia/Sydney' } },
    { name: 'mobile-shanghai', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, locale: 'en-AU', timezoneId: 'Asia/Shanghai' } },
  ],
  webServer: process.env.PHASE3_MANAGED_SERVERS === '1' ? [
    {
      command: 'cd ../backend && uv run python -m scripts.serve_phase3',
      url: 'http://127.0.0.1:8000/health/ready', timeout: 60_000, reuseExistingServer: false,
    },
    {
      command: 'pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173', timeout: 60_000, reuseExistingServer: false,
    },
  ] : undefined,
})
