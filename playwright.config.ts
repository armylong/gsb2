import { defineConfig } from '@playwright/test';

// 直接使用本机 Google Chrome，不下载浏览器。
// 文件名刻意不用默认的 playwright.config.ts 之外的探测顺序问题：
// 仓库根另有 vitest.config.ts，运行时一律显式 --config=playwright.config.ts。
export default defineConfig({
  testDir: './perf',
  timeout: 120_000,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'perf-results/results.json' }]],
  use: {
    baseURL: 'http://localhost:4217',
    channel: 'chrome',
    headless: true
  },
  webServer: {
    // 独立端口 + 禁止复用：本机 4173 可能跑着别的项目，必须确保测的是本构建产物
    command: 'npx vite preview --port 4217 --strictPort',
    url: 'http://localhost:4217',
    reuseExistingServer: false,
    timeout: 30_000
  }
});
