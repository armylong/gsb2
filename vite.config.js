import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// 多页应用：/eager/ 与 /lazy/ 共用同一份预警内容与组件，差异只在入口的激活策略
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    target: 'es2020',
    sourcemap: false,
    manifest: true,
    rollupOptions: {
      input: {
        home: resolve('index.html'),
        eager: resolve('pages/eager/index.html'),
        lazy: resolve('pages/lazy/index.html'),
      },
      output: {
        // 固定命名，方便测量脚本按文件名区分产物
        entryFileNames: (chunk) => {
          if (chunk.name === 'lazy-island') return 'assets/lazy-island-[hash].js';
          if (chunk.name === 'lazy-entry') return 'assets/lazy-entry-[hash].js';
          if (chunk.name === 'eager-entry') return 'assets/eager-entry-[hash].js';
          return 'assets/[name]-[hash].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
