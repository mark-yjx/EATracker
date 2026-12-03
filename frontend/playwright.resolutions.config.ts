import { defineConfig } from '@playwright/test'
import { resolutionProfiles } from './e2e/resolution-profiles.ts'

const baseURL = process.env.RESOLUTION_BASE_URL ?? 'http://127.0.0.1:4173'
const target = new URL(baseURL)
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname)
  || target.username || target.password || process.env.RESOLUTION_SYNTHETIC_ENV !== '1') {
  throw new Error('Resolution tests require an explicitly provisioned loopback synthetic application')
}
const output = process.env.RESOLUTION_OUTPUT ?? 'test-results/resolutions'
export default defineConfig({
  testDir: './e2e', testMatch: 'resolution-matrix.spec.ts',
  workers: 3, retries: 0, timeout: 120_000,
  outputDir: output,
  reporter: [['list'], ['json', { outputFile: `${output}.json` }], ['junit', { outputFile: `${output}.xml` }]],
  use: { baseURL, locale: 'en-AU', timezoneId: 'Australia/Sydney', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: resolutionProfiles.map(([name, width, height, deviceScaleFactor]) => ({
    name, use: { viewport: { width, height }, deviceScaleFactor },
  })),
})
