import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地小网页：相对路径 base，构建产物可直接用静态服务器或 file 之外的任意方式打开
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
})
