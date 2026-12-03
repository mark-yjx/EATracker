import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    setupFiles: ['src/test/setupDialogs.ts'],
    // Timestamps follow the computer's timezone; pin it so results do not depend on the machine.
    env: { TZ: 'Australia/Sydney' },
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    restoreMocks: true,
    clearMocks: true,
    unstubGlobals: true,
    maxWorkers: 2,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['src/**/*.test.*', 'src/**/*.d.ts', 'src/test/**'],
      reporter: ['text', 'cobertura', 'json-summary', 'json'],
      // Enforce complete executable-line coverage in local and CI runs.
      thresholds: { lines: 100 },
      reportsDirectory: 'coverage',
    },
  },
})
