import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// 多页应用：wind = 风向故事页（含懒加载动画），climate = 复用同一图例的另一条路径
export default defineConfig({
  root: resolve(__dirname, 'src'),
  base: './',
  build: {
    outDir: resolve(__dirname, 'dist'),
    rollupOptions: {
      input: {
        wind: resolve(__dirname, 'src/wind/index.html'),
        climate: resolve(__dirname, 'src/climate/index.html'),
      },
      output: {
        // 明确的产物命名，便于报告中按入口/共享块/懒加载块归类
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.endsWith('shared/intro.js')) return 'intro';
          if (id.endsWith('shared/legend.js')) return 'legend';
          if (id.endsWith('shared/layout.js')) return 'layout';
          if (id.endsWith('wind/animation.js')) return 'animation';
          return undefined;
        },
      },
    },
  },
});
