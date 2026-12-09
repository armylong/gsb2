import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  use: {
    // 使用本机已安装的 Chrome,无需下载浏览器
    channel: 'chrome',
  },
  webServer: {
    command: 'npm run dev -- --port 49714 --strictPort',
    url: 'http://localhost:49714',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
