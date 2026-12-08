// A 方案：一次全量构建。四个入口共用同一份依赖图，两种应用语言都静态打包，
// 日期语言通过 date-fns 的全量 barrel 一次性进入产物。
//
// 说明：Vite 8 底层是 rolldown，旧的 output.manualChunks 会被忽略，这里用
// output.codeSplitting.groups 把每份日期语言单独命名，便于在产物和网络日志里数清文件。
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS } from './shared.mjs';
import { CHUNK_GROUPS } from './chunks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'dist/full');
fs.rmSync(DIST, { recursive: true, force: true });

export default defineConfig({
  root: path.join(root, 'sites/full'),
  base: '/full/',
  publicDir: false,
  build: {
    outDir: DIST,
    emptyOutDir: true,
    assetsDir: 'assets',
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: Object.fromEntries(
        LANGS.map((lang) => [lang, path.join(root, 'sites/full', lang, 'index.html')]),
      ),
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        codeSplitting: {
          groups: CHUNK_GROUPS,
        },
      },
    },
    reportCompressedSize: true,
  },
});
