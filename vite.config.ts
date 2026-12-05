import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// 本地版：固定监听 127.0.0.1，端口 5173
// 使用 vitest/config 的 defineConfig，以便同时声明单元测试配置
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
  },
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts', 'tests/**/*.spec.ts'],
  },
})
