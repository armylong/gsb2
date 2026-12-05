import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      input: {
        article: fileURLToPath(new URL('./index.html', import.meta.url)),
        lab: fileURLToPath(new URL('./lab.html', import.meta.url)),
        answer: fileURLToPath(new URL('./exercises/answer.html', import.meta.url)),
        quiz: fileURLToPath(new URL('./exercises/quiz.html', import.meta.url)),
        slow: fileURLToPath(new URL('./exercises/slow.html', import.meta.url)),
        reload: fileURLToPath(new URL('./exercises/reload.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
  },
  preview: {
    port: 4173,
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
})
