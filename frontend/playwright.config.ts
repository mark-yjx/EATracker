import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  // These suites need their own synthetic accounts, configuration and CI jobs.
  testIgnore: ['**/phase3-acceptance*.spec.ts', '**/cf08-*.spec.ts', '**/resolution-matrix.spec.ts'],
  outputDir: './test-results/e2e',
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['junit', { outputFile: 'test-results/e2e-junit.xml' }],
    ['html', { open: 'never' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'cd ../backend && uv run uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000',
      url: 'http://127.0.0.1:8000/health/ready',
      timeout: 60_000,
    },
    {
      command: 'pnpm exec vite preview',
      url: 'http://127.0.0.1:4173',
      timeout: 60_000,
    },
  ],
})
