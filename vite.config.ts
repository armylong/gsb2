import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地课堂复核工具：纯前端、无外部服务，构建产物可直接用任意静态服务器打开
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 4178,
  },
});
