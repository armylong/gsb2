import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// 对照构建：入口 src/main.bundleall.ts 以静态 import 引入整本手册，
// 不产生动态 chunk —— 手册数据与面板代码全部被 Rollup 合进首屏入口包。
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist-bundleall',
    target: 'es2020',
    cssCodeSplit: false,
    rollupOptions: {
      input: fileURLToPath(new URL('./index.bundleall.html', import.meta.url)),
    },
  },
});
