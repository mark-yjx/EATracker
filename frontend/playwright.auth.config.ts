import { defineConfig } from '@playwright/test'

// Start Vite separately (npm run dev). Live tests additionally need the isolated
// backend described in docs/account-capabilities-verification.md.
export default defineConfig({
  testDir: './e2e', testMatch: ['auth-ui.spec.ts', 'auth-live.spec.ts', 'case-details.spec.ts'], workers: 1,
  reporter: [['list'], ['json', { outputFile: 'test-results/auth-results.json' }]],
  use: { baseURL: 'http://127.0.0.1:5173', channel: 'msedge', screenshot: 'only-on-failure' },
})
