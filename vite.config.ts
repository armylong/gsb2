import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 本地演示：固定绑定回环地址与端口，方便自检脚本与人工复现。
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
