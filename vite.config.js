import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// 双入口多页构建：
//   stage.html     -> 台前提词机（只含滚字引擎 + 同步客户端 + 本地默认讲稿）
//   backstage.html -> 后台操作台（段落编辑器 / 速度 / 切段）
// 两个入口的模块图互不引用对方代码；共享部分只抽到 shared chunk。
export default defineConfig({
  // 相对路径，保证 dist/stage.html 既可经 http 服务打开，也可 file:// 冷开
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        index: resolve(process.cwd(), 'index.html'),
        stage: resolve(process.cwd(), 'stage.html'),
        backstage: resolve(process.cwd(), 'backstage.html'),
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 开发模式下把 /ws 代理到本地同步服务（npm run server，默认 8787）
    proxy: {
      '/ws': {
        target: 'ws://127.0.0.1:8787',
        ws: true,
      },
    },
  },
});
