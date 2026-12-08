// 用 Node API 跑两套构建，拿到每个 chunk 的模块清单后落盘成 JSON，供 analyze 与页面外的核对共用。
import { build } from 'vite';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { repoRoot, sharedAliases, duplicateAliases } from '../vite.config.base.js';

const appRoot = path.join(repoRoot, 'app');
const outBase = path.join(repoRoot, 'measurements/builds');

async function run({ id, aliases, label }) {
  const outDir = path.join(outBase, id);
  const chunks = [];
  const assets = [];

  await build({
    root: appRoot,
    configFile: false,
    logLevel: 'warn',
    resolve: { alias: aliases },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      target: 'chrome120',
      minify: true, // Vite 8 走 oxc 压缩，不依赖 esbuild
      rollupOptions: {
        output: {
          entryFileNames: 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
          // 让“第三方库”和“站点共享代码”各自成块，chunk 名直接说明归属。
          // 注意：before 构建里 pica 的两个入口产物是不同的模块 id，必须落到不同
          // chunk，才能如实暴露“同一库两份拷贝”；若合并命名会掩盖重复。
          manualChunks(id) {
            if (id.includes('node_modules/pica/dist/pica.es') || id.includes('node_modules/pica/dist/pica.mjs')) {
              return 'vendor-pica-esm';
            }
            if (id.includes('node_modules/pica/dist/pica.js')) {
              return 'vendor-pica-cjs';
            }
            if (id.includes('node_modules/pica')) return 'vendor-pica-other';
            if (id.includes('node_modules/pako')) return 'vendor-pako';
            if (id.includes('node_modules/upng-js')) return 'vendor-upng';
            if (id.includes('/app/src/shared/')) return 'app-shared';
            return null;
          },
        },
      },
    },
    plugins: [
      {
        name: 'record-chunks',
        apply: 'build',
        generateBundle(_options, bundle) {
          for (const [fileName, item] of Object.entries(bundle)) {
            if (item.type === 'chunk') {
              chunks.push({
                fileName,
                name: item.name,
                isEntry: item.isEntry,
                isDynamicEntry: item.isDynamicEntry,
                imports: item.imports.slice(),
                dynamicImports: item.dynamicImports.slice(),
                modules: item.modules
                  ? Object.entries(item.modules).map(([moduleId, info]) => ({
                      id: moduleId,
                      renderedLength: info.renderedLength ?? info.code?.length ?? 0,
                      renderedExports: info.renderedExports || [],
                      removedExports: info.removedExports || [],
                    }))
                  : [],
                codeLength: item.code.length,
                importsCount: item.imports.length,
              });
            } else {
              assets.push({ fileName, name: item.name ?? null, bytes: item.source?.length ?? 0 });
            }
          }
        },
      },
      {
        name: 'collect-sizes',
        apply: 'build',
        writeBundle(_options, bundle) {
          writeFileSync(
            path.join(outDir, 'build-report.json'),
            JSON.stringify({ id, label, generatedAt: new Date().toISOString(), chunks, assets }, null, 2),
          );
        },
      },
    ],
  });

  return { id, label, outDir, chunks };
}

const before = await run({
  id: 'before',
  label: 'before：两功能各自带一份 pica（ESM + CJS 双入口）',
  aliases: duplicateAliases,
});
const after = await run({
  id: 'after',
  label: 'after：pica 指向同一入口，重复被打包器去重',
  aliases: sharedAliases,
});

mkdirSync(outBase, { recursive: true });
console.log('before chunks:', before.chunks.map((c) => `${c.fileName} (${c.codeLength}B)`).join(', '));
console.log('after chunks:', after.chunks.map((c) => `${c.fileName} (${c.codeLength}B)`).join(', '));
