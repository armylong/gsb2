import { defineConfig } from 'vite';

// 发布构建：输出 manifest 供构建记录脚本标注入口块与按需块
export default defineConfig({
  build: {
    manifest: true,
    sourcemap: false,
  },
});
