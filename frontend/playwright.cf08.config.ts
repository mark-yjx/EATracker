import { defineConfig } from '@playwright/test'

const baseURL = process.env.CF08_BASE_URL ?? 'http://127.0.0.1:4173'
const target = new URL(baseURL)
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
  || target.username || target.password || process.env.CF08_SYNTHETIC_ENV !== '1') {
  throw new Error('CF08 requires an explicitly provisioned isolated loopback synthetic application')
}
const reportName = process.env.CF08_REPORT_NAME ?? 'cf08-browser'
if (!/^[a-z0-9-]+$/.test(reportName)) throw new Error('Invalid CF08 report name')
const api = new URL(process.env.CF08_API_URL ?? 'http://127.0.0.1:8000')
if (api.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(api.hostname)
  || api.username || api.password) throw new Error('CF08 API must be isolated loopback HTTP')
export default defineConfig({
  testDir: './e2e', testMatch: ['cf08-integrated.spec.ts', 'cf08-payment-identity.spec.ts', 'task-focused-payment.spec.ts', 'policy-dashboard.spec.ts'], workers: 1, retries: 0,
  timeout: 90_000,
  outputDir: `test-results/${reportName}`,
  reporter: [['list'], ['junit', { outputFile: `test-results/${reportName}-junit.xml` }],
    ['html', { outputFolder: `test-results/${reportName}-report`, open: 'never' }]],
  use: { baseURL, locale: 'en-AU', timezoneId: 'Australia/Sydney', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [1280, 768, 375].map(width => ({ name: `cf08-${width}`, use: { viewport: { width, height: 900 } } })),
  webServer: process.env.CF08_MANAGED_SERVERS === '1' ? [
    {
      command: `cd ../backend && uv run uvicorn scripts.serve_phase3:application --factory --host 127.0.0.1 --port ${api.port || '80'}`,
      url: `${api.origin}/health/ready`, timeout: 60_000, reuseExistingServer: false,
      env: { DONUT_ALLOWED_ORIGINS: JSON.stringify([target.origin]) },
    },
    {
      command: `pnpm exec vite preview --host 127.0.0.1 --port ${target.port || '80'} --strictPort`,
      url: target.origin, timeout: 60_000, reuseExistingServer: false,
      env: { DONUT_API_URL: api.origin },
    },
  ] : undefined,
})
