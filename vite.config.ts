import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The workbench is served by our own local server (server/index.ts) so that the
// fixed slow-link profile (injected latency + bandwidth) applies to the real
// browser. `npm run dev` runs this config with HMR; `npm run build` produces the
// production bundles that the measurement server serves.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    // Keep the history bundle its own chunk: it is only fetched by the dynamic
    // import in the history route, never by the cold-open shell.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) return 'vendor';
          return undefined;
        },
      },
    },
  },
});
