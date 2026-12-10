import { defineConfig, devices } from '@playwright/test';

// E2E 会先执行 `npm run build`（见 package.json 的 test:* 脚本），
// 然后由下面两个 webServer 提供真实浏览器验证所需的两个源：
//   4173 —— 主应用 / 嵌套子窗体（vite preview，产物 dist/）
//   4179 —— 模拟跨源攻击者站点（scripts/attacker-server.mjs -> public/）
const MAIN_URL = 'http://localhost:4173/';
const ATTACKER_URL = 'http://localhost:4179/attacker.html';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  use: {
    baseURL: MAIN_URL,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // 使用 Playwright 1.65 匹配且已缓存的 Chromium 1255（真实浏览器内核）
  },
  projects: [
    {
      name: 'chromium-real-browser',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      command: 'npm run preview',
      url: MAIN_URL,
      reuseExistingServer: true,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'node scripts/attacker-server.mjs 4179 public',
      url: ATTACKER_URL,
      reuseExistingServer: true,
      timeout: 30_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});
