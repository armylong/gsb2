// 开发服务器配置：默认用 before 的别名（复现“同一库打两份”）。
// 生产对照构建不读这个文件，而是由 scripts/build.mjs 以 configFile: false 显式传别名。
// 注意：三个 `#pica*` 别名必须同时存在，否则 dev 解析不到（构建脚本里也要保持一致）。
import { defineConfig } from 'vite';
import { duplicateAliases } from './vite.config.base.js';

export default defineConfig({
  root: 'app',
  resolve: {
    alias: duplicateAliases,
  },
  server: {
    port: 5173,
  },
});
