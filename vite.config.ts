import { defineConfig } from 'vite';

// 拆包策略（对应“冷开只看摘要时不加载关系图资源”）：
// - 入口 index  chunk：应用外壳 + 摘要视图（main.ts / summary / core）
// - app-core   chunk：摘要与图形共享的核心模型（随入口静态加载，体积很小）
// - graph      chunk：关系图控制器 / Canvas 渲染 / 布局客户端，仅在首次展开时动态 import
// - graph-worker chunk：布局与遍历 Worker，仅在展开时 new Worker，关闭时 terminate
export default defineConfig({
  base: '/',
  build: {
    target: 'es2022',
    cssCodeSplit: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id: string) {
          if (id.includes('/src/graph/') && !id.includes('graph-worker')) {
            return 'graph';
          }
          if (id.includes('/src/core/') || id.includes('/src/summary/') || id.includes('/src/ui/')) {
            return 'app-core';
          }
          return undefined;
        },
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  preview: {
    port: 4173,
    strictPort: false,
  },
});
