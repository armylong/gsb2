import { defineConfig } from 'vite';

// 同一个仓库产出两个可对照的真实构建产物：
//   VARIANT=optimized -> dist/optimized  （动态拆包 + 增量渲染 + 布局隔离）
//   VARIANT=baseline  -> dist/baseline  （抽屉/长图文全部静态打进单包 + 朴素滚动联动）
// 两个产物共享 src/core 与 src/drawer/docs 的同一份信号、数据与文案。
const variant = process.env.VARIANT === 'baseline' ? 'baseline' : 'optimized';

export default defineConfig({
  // 相对路径，使两份产物可以由同一个静态服务器挂在 /optimized/ 与 /baseline/ 下
  base: './',
  logLevel: 'info',
  build: {
    outDir: `dist/${variant}`,
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    cssCodeSplit: variant === 'optimized',
    rollupOptions:
      variant === 'baseline'
        ? {
            input: 'baseline.html',
            // 基线版没有任何动态 import：把入口、抽屉外壳、短稿、长图文、
            // 所有 SVG 图文全部内联进同一个 bundle，模拟“抽屉包随首屏一起到”。
            output: {
              inlineDynamicImports: true,
              entryFileNames: 'assets/baseline-bundle.js',
              assetFileNames: 'assets/baseline.[ext]',
            },
          }
        : {
            input: 'index.html',
            output: {
              entryFileNames: 'assets/index-[hash].js',
              chunkFileNames: 'assets/[name]-[hash].js',
              assetFileNames: 'assets/[name]-[hash].[ext]',
            },
          },
  },
});
