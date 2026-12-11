import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 30_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'tmp/playwright-report' }]],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:4173',
    // Brand Chrome is installed on this machine; fall back to bundled Chromium
    // in CI by dropping PW_CHANNEL.
    channel: process.env.PW_CHANNEL ?? 'chrome',
    headless: true,
    viewport: { width: 1280, height: 960 },
    trace: 'retain-on-failure',
  },
  globalSetup: './tests/global-setup.ts',
  webServer: {
    command: 'node --import tsx server/index.ts',
    url: 'http://localhost:4173/api/_health',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    env: {
      PORT: '4173',
      LINK_LATENCY_MS: '0',
      LINK_BPS: '0',
      SUBMIT_DELAY_MS: '120',
    },
  },
});
