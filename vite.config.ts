import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地开发：npm run dev 后打开 http://127.0.0.1:5173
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
