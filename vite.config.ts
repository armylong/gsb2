import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 纯前端静态应用：构建产物可直接静态托管 / 本地 preview
export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
