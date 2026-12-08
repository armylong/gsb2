import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    manifest: true,
    rollupOptions: {
      input: {
        home: 'index.html',
        materials: 'materials.html',
        guides: 'guides.html',
      },
    },
  },
  resolve: {
    alias: {
      '@shared': '/src/shared',
    },
  },
});
