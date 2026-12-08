import { defineConfig } from 'vite';

// 相对路径打包，preview / 静态托管都能直接跑
export default defineConfig({
  base: './',
  server: { port: 5173, strictPort: true },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
});
