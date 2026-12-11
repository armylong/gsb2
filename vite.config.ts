import { defineConfig } from 'vite';

// 冷开预算：入口 chunk + 入口 CSS 合计（gzip 后）≤ 150 KiB。
// 整批判定 worker、报告页、5 万条合成工单都通过动态 import 懒加载，不进冷开资源。
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: true,
    cssCodeSplit: true,
    rollupOptions: {
      output: {
        manualChunks: undefined
      }
    }
  },
  worker: {
    format: 'es'
  }
});
