import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // 相对路径，构建产物 dist/ 也可以直接用 file:// 打开
  base: './',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
})
