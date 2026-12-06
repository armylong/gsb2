import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 开发 / 预览默认使用 5173 / 4173；若端口被本机其他任务占用，
// Vite 会自动顺延到下一个可用端口（启动日志里会打印实际地址）。
// 自动化验证时也可以用 `npx vite --port 5199` 显式指定。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
