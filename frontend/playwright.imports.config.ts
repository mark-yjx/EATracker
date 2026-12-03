import { defineConfig } from '@playwright/test'

// Runs the import journey against the development mock (node dev/mock-api.mjs on :8000).
export default defineConfig({
  testDir: './e2e', testMatch: 'case-imports.spec.ts', workers: 1,
  use: { baseURL: 'http://127.0.0.1:5173' },
  webServer: { command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort', url: 'http://127.0.0.1:5173', reuseExistingServer: true },
})
