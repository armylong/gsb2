import { defineConfig } from 'vite';

// 离线档案预览台：纯静态产物，base 用相对路径，可放在任意静态目录/子路径下打开。
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: false,
    assetsInlineLimit: 0,
  },
  server: {
    port: 4317,
    strictPort: false,
  },
  preview: {
    port: 4317,
    strictPort: false,
  },
});
