import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5199, strictPort: false },
  build: { target: 'es2022' },
});
