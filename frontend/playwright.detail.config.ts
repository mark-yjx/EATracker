import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: './detail-browser-checks', outputDir: './test-results/detail', workers: 1, reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5186', channel: process.env.DETAIL_BROWSER_CHANNEL, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5186 --strictPort', url: 'http://127.0.0.1:5186', timeout: 30000, reuseExistingServer: !process.env.CI },
})
