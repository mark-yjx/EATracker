import { defineConfig } from '@playwright/test'

// Start Vite separately with npm run dev -- --host 127.0.0.1 --port 5173.
// Keeping its lifecycle separate avoids Windows webServer teardown hanging.
export default defineConfig({
  testDir: './e2e', testMatch: 'case-details.spec.ts', workers: 1,
  grep: /responsive Result|Sydney display/,
  use: { baseURL: 'http://127.0.0.1:5173', channel: 'msedge' },
})
