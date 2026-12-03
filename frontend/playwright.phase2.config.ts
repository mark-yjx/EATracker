import { defineConfig } from '@playwright/test'

// Synthetic component integration only; does not start or require a backend.
export default defineConfig({
  testDir: './phase2-tests',
  outputDir: './test-results/phase2',
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5184', channel: process.env.PHASE2_BROWSER_CHANNEL, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5184 --strictPort', url: 'http://127.0.0.1:5184', timeout: 30_000, reuseExistingServer: !process.env.CI },
})
