import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// 本地实验台：默认固定端口，方便截图自查与重复打开
export default defineConfig({
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5181,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5182,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
