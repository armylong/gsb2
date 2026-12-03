import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地课程示例：相对基址，构建产物可放在任意静态目录
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    port: 5173,
    host: '127.0.0.1'
  }
})
