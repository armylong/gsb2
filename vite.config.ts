import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { localReceiver } from './server/receiverPlugin.ts';

export default defineConfig({
  plugins: [react(), localReceiver()],
  test: {
    include: ['tests/**/*.test.ts'],
  },
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        previewSafe: 'preview-safe.html',
        previewUnsafe: 'preview-unsafe.html',
      },
    },
  },
  server: { port: 49717, strictPort: true },
  preview: { port: 49717, strictPort: true },
});
