import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 纯前端教学应用：无后端、无设备连接。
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
})
