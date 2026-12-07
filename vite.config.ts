import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 验收页本地开发固定回环地址，便于浏览器自动化核对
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
