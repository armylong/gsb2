import { spawn } from 'node:child_process';
import { createServer } from 'vite';

// Development shell: Vite serves the client with HMR; our API runs against the
// same fixed slow-link profile so the UI behaves the same as in measurement.
const API_PORT = process.env.API_PORT ?? '4173';
const api = spawn('node', ['--import', 'tsx', 'server/index.ts'], {
  stdio: 'inherit',
  env: { ...process.env, API_ONLY: '1', PORT: API_PORT, LINK_LATENCY_MS: '0', LINK_BPS: '0' },
});
const vite = await createServer({
  server: {
    port: 5173,
    proxy: { '/api': { target: `http://localhost:${API_PORT}`, changeOrigin: false } },
  },
});
await vite.listen();
vite.printUrls();

function stop() {
  api.kill('SIGTERM');
  void vite.close().then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
