import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地版：纯前端、无后端、无外部请求
export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5178,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
