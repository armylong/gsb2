import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯静态互动课件，构建产物可直接放到任意静态服务器 / file 预览
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
