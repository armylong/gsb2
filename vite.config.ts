import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' 让构建产物可以放在任意子路径 / 本地静态服务器下打开
export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: true,
    port: 5180,
  },
  preview: {
    host: true,
    port: 4180,
  },
});
