import { defineConfig } from 'vite';

// 单页应用：入口只包含列表与轻量 UI；
// src/stage/swatch-stage.ts 经由 dynamic import() 拆成独立懒加载 chunk，
// WebGL 渲染器 / GLSL / 程序化纹理代码只在首次打开试片时才会被请求。
export default defineConfig({
  base: '/',
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
