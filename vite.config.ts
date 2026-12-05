import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 练习页固定优先使用 5173/4173；端口被其他进程占用时自动顺延，避免直接启动失败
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
})
