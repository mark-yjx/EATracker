import { defineConfig } from '@playwright/test'

// Presentation checks against the explicitly labelled design-review build.
// Real API integration remains a separate acceptance requirement.
export default defineConfig({
  testDir: './review-tests',
  outputDir: './test-results/reconciliation-review',
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: 'test-results/reconciliation-review-junit.xml' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4184',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js preview --outDir dist-review --port 4184',
    url: 'http://127.0.0.1:4184',
    timeout: 30_000,
  },
})
