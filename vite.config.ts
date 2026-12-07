import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地课堂网页：dev 固定 127.0.0.1:5180；构建使用相对 base，便于静态部署
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5180,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
