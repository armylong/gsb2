import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// 本地运行：npm run dev 后打开终端里给出的地址（默认 http://localhost:5173）
// 测试：npm test（vitest 跑 src/**/*.test.ts）；构建：npm run build
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    host: true,
  },
  preview: {
    port: 4173,
    strictPort: false,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
