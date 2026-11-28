import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5186,
    // 端口被占用时自动顺延；冒烟脚本以实际 origin 入参为准
    strictPort: false,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
