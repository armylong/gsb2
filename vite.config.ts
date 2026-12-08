import { defineConfig } from 'vite';

// 生产构建：入口包只含预览/选区/探针；导出面板与导出管线是动态 import 的独立 chunk；
// Worker 由 Vite 单独打包，在首次开始导出时才会被浏览器请求。
export default defineConfig({
  base: '/',
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app-[hash].js',
        chunkFileNames: 'assets/chunk-[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  worker: {
    format: 'es',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/worker-[name]-[hash].js',
      },
    },
  },
  preview: {
    port: 4319,
    strictPort: true,
  },
});
