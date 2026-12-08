/**
 * 构建记录：把 dist/ 里每个产物的三种字节口径落盘，供审计报告对账。
 *
 * 输出：
 *  reports/build-records/build-record.json   机器可读
 *  reports/build-records/build-record.md     人读速览
 *
 * 字段说明（同一资源的三个口径）：
 *  bytesRaw      产物在磁盘上的原始字节（≈ 浏览器解码后的字节）
 *  bytesGzip     以 gzip 压缩后的字节（线上协商 gzip 时的传输参考值）
 *  bytesBrotli   以 brotli q11 压缩后的字节（线上协商 br 时的传输参考值）
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(repoRoot, 'dist');
const outDir = path.join(repoRoot, 'reports/build-records');

if (!fs.existsSync(dist)) {
  console.error('dist/ 不存在，请先执行 vite build');
  process.exit(1);
}

async function walk(dir) {
  const entries = [];
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) entries.push(...(await walk(full)));
    else entries.push(full);
  }
  return entries;
}

const files = await walk(dist);
const manifestPath = path.join(dist, '.vite/manifest.json');
const manifest = fs.existsSync(manifestPath)
  ? JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
  : {};

// 反向索引：构建产物文件名 -> manifest 元数据（标注入口/按需）
const byFile = new Map();
for (const [src, chunk] of Object.entries(manifest)) {
  byFile.set(chunk.file, {
    source: src,
    isEntry: Boolean(chunk.isEntry),
    isDynamicEntry: Boolean(chunk.isDynamicEntry),
    imports: chunk.imports || [],
    dynamicImports: chunk.dynamicImports || [],
    css: chunk.css || [],
  });
}

const rows = [];
let totals = { bytesRaw: 0, bytesGzip: 0, bytesBrotli: 0 };

for (const full of files) {
  if (full.endsWith(path.join('.vite', 'manifest.json'))) continue;
  const rel = path.relative(dist, full).split(path.sep).join('/');
  const buf = await fsp.readFile(full);
  const bytesRaw = buf.length;
  const bytesGzip = zlib.gzipSync(buf).length;
  const bytesBrotli = zlib
    .brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } })
    .length;
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const meta = byFile.get(rel);

  rows.push({
    resource: `/${rel}`,
    bytesRaw,
    bytesGzip,
    bytesBrotli,
    sha256,
    role: meta
      ? [
          meta.isEntry ? 'entry' : '',
          meta.isDynamicEntry ? 'dynamic-entry' : '',
          !meta.isEntry && !meta.isDynamicEntry ? 'async-chunk-or-asset' : '',
        ]
          .filter(Boolean)
          .join('+')
      : 'static',
    source: meta?.source || null,
  });
  totals.bytesRaw += bytesRaw;
  totals.bytesGzip += bytesGzip;
  totals.bytesBrotli += bytesBrotli;
}

rows.sort((a, b) => b.bytesRaw - a.bytesRaw);

const record = {
  schema: 'build-record/v1',
  builtAt: new Date().toISOString(),
  distDir: 'dist',
  count: rows.length,
  totals,
  files: rows,
};

await fsp.mkdir(outDir, { recursive: true });
await fsp.writeFile(path.join(outDir, 'build-record.json'), JSON.stringify(record, null, 2));

const fmt = (n) => n.toLocaleString('en-US');
const md = [
  '# 构建记录（三口径）',
  '',
  `- 产物文件数：${record.count}`,
  `- 合计原始字节：${fmt(totals.bytesRaw)}`,
  `- 合计 gzip 参考：${fmt(totals.bytesGzip)}`,
  `- 合计 brotli 参考：${fmt(totals.bytesBrotli)}`,
  '',
  '| 资源 | 角色 | 原始字节 | gzip | brotli |',
  '| --- | --- | ---: | ---: | ---: |',
  ...rows.map(
    (r) =>
      `| \`${r.resource}\` | ${r.role} | ${fmt(r.bytesRaw)} | ${fmt(r.bytesGzip)} | ${fmt(r.bytesBrotli)} |`
  ),
  '',
].join('\n');
await fsp.writeFile(path.join(outDir, 'build-record.md'), md);

console.log(
  `build-record: ${record.count} files, raw=${totals.bytesRaw} gzip=${totals.bytesGzip} br=${totals.bytesBrotli}`
);
