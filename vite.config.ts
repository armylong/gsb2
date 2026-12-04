import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地试导入页：纯前端、无后端；base 用相对路径，构建产物也可直接放在任意静态目录下打开。
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
