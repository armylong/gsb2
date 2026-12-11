import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const variant = process.env.BUILD_VARIANT ?? 'v1';

export default defineConfig({
  base: `/${variant}/`,
  define: {
    __APP_VERSION__: JSON.stringify(process.env.APP_VERSION ?? '0.0.0-dev'),
    __BUILD_VARIANT__: JSON.stringify(variant),
    __REVIEW_MARKER__: JSON.stringify(process.env.REVIEW_MARKER ?? 'standard'),
  },
  build: {
    outDir: `dist/${variant}`,
    emptyOutDir: true,
    target: 'es2022',
    cssCodeSplit: true,
    minify: 'esbuild',
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: { main: resolve(__dirname, 'index.html') },
      output: {
        manualChunks: {
          // three 仅被复盘视图动态引用，独立成块，分拣首屏不会拉取
          three: ['three'],
        },
      },
    },
  },
});
