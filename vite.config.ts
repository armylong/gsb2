import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地演示固定使用 127.0.0.1，避免局域网暴露；端口被占用时 Vite 会自动顺延。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: false,
  },
});
