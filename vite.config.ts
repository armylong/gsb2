import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 52317,
    host: '127.0.0.1',
    strictPort: true,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
