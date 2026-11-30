import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  server: { port: 5183, strictPort: true },
  test: {
    environment: 'jsdom',
    globals: true,
  },
})
