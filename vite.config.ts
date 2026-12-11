import { defineConfig } from 'vite';

// 纯静态构建：dist/ 可直接交给任意静态服务器/文件托管发布
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
    sourcemap: true,
  },
});
