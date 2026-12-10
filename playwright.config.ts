import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:49717',
    trace: 'retain-on-failure',
    viewport: { width: 1500, height: 1000 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npx vite --port 49717 --strictPort',
    url: 'http://localhost:49717/api/health',
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
