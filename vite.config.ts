import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 完全本地: 构建产物为静态文件, 运行时不请求任何外部服务。
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
