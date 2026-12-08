// B 方案：按语言分开构建。逐语言调用一次 vite build，每个语言目录各自产出完整静态站点；
// 另一语言（及其日期语言）只作为动态 import 的独立文件存在，切换时才请求。
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS, langRoot } from '../config/shared.mjs';
import { CHUNK_GROUPS } from '../config/chunks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(root, 'dist/split');
for (const lang of LANGS) fs.rmSync(langRoot(DIST, lang), { recursive: true, force: true });

for (const lang of LANGS) {
  await build({
    configFile: false,
    root: path.join(root, 'sites/split', lang),
    base: `/split/${lang}/`,
    publicDir: false,
    build: {
      outDir: langRoot(DIST, lang),
      emptyOutDir: true,
      assetsDir: 'assets',
      target: 'es2022',
      sourcemap: false,
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: path.join(root, 'sites/split', lang, 'index.html'),
        output: {
          entryFileNames: 'assets/app.js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
          codeSplitting: {
            groups: CHUNK_GROUPS,
          },
        },
      },
    },
    reportCompressedSize: true,
  });
}
