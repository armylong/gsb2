import { defineConfig } from 'vitest/config';

// perf/ 下是 Playwright 浏览器测试，由 `npx playwright test` 运行，不进 vitest。
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules', 'perf', 'dist']
  }
});
