import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 展板表单错误摘要方案 —— Vite 配置
export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    strictPort: false,
    host: '127.0.0.1',
  },
  preview: {
    port: 4173,
    strictPort: false,
    host: '127.0.0.1',
  },
})
