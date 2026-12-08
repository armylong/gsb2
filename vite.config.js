import { defineConfig } from 'vite';

// 说明：开启 manifest，构建产物里会带一份模块 -> 产物的依赖图，
// 检查器的「构建依赖」引擎就是靠它从入口算闭包。
export default defineConfig({
  build: {
    manifest: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // 文件名里带固定语义，报告里一眼能认出每个 chunk 是什么
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        // 把构建期生成的夹具固定拆成独立 chunk，
        // 让「路由专属资源」在预算报告里有单独一行可点名
        manualChunks(id) {
          if (id.includes('/src/gen/')) {
            const name = id.split('/src/gen/')[1].replace(/\.js$/, '');
            return `gen-${name}`;
          }
        },
      },
    },
  },
});
