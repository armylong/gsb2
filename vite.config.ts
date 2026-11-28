import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, strictPort: false },
  build: {
    target: 'es2022',
    sourcemap: true,
    // three.js is a single ~550 kB module; splitting it does not help a local
    // previewer, so raise the warning threshold instead of chasing the number.
    chunkSizeWarningLimit: 900,
  },
});
