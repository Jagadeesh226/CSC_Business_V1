import { defineConfig, devices } from '@playwright/test'

// Started by e2e/run.mjs, which sets up the test database, backend, worker and
// Vite first. Run it with `npm run e2e`; this file alone does not start them.
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5180',
    // Traces are off on purpose: they would record the run's passwords and the fake Aadhaar.
    trace: 'off',
    screenshot: 'only-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    ...devices['Desktop Chrome'],
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
})
