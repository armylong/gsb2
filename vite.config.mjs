import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const variant = process.env.BUILD_VARIANT === 'control' ? 'control' : 'lean';

// Each build keeps its own visitor entry point so the control build can
// statically co-load the footage bundle, exactly like the old first screen.
function visitorEntryPlugin() {
  return {
    name: 'visitor-entry-by-variant',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html.replace(
          '/src/visitor/entry-lean.js',
          `/src/visitor/entry-${variant}.js`,
        );
      },
    },
  };
}


// The visitor entry point is chosen per variant: the control build statically
// co-loads the footage bundle, the lean build keeps it behind dynamic imports.
export default defineConfig(() => ({
  plugins: [visitorEntryPlugin()],
  root: '.',
  publicDir: 'public',
  base: './',
  build: {
    outDir: `dist/${variant}`,
    emptyOutDir: true,
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        index: resolve('index.html'),
        host: resolve('host.html'),
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          // Only the shared runtime is pinned. Data files are left to the
          // import graph: the question bank travels with the first screen,
          // while reel/guide data must stay in the lazily imported chunks.
          if (id.includes('node_modules/video.js')) return 'video-core';
          if (id.includes('/src/lib/')) return 'shared';
          return undefined;
        },
      },
    },
  },
  define: {
    'globalThis.__BUILD_VARIANT__': JSON.stringify(variant),
  },
  server: { port: 4810, strictPort: true },
  preview: { port: 4810, host: '127.0.0.1' },
}));
