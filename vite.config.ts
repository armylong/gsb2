import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 本地版: 固定端口, 方便分享链接始终指向同一地址
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5188,
    strictPort: true,
    host: '127.0.0.1',
  },
})
