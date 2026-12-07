import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 同一个配置同时服务 vite dev/build 与 vitest
export default defineConfig({
  plugins: [vue()],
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
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
