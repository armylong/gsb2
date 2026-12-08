import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(root, 'dist/.vite/manifest.json');

if (!existsSync(manifestPath)) {
  console.error('缺少 dist/.vite/manifest.json，请先运行 npm run build');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const assetsDir = resolve(root, 'dist/assets');

function bytes(file) {
  return readFileSync(resolve(assetsDir, file.split('/').pop())).length;
}

function gzipOf(file) {
  const row = rows.find((r) => r.file === file);
  return row ? row.gzipBytes : gzipSync(readFileSync(resolve(assetsDir, file.split('/').pop()))).length;
}

const rows = [];
for (const [src, chunk] of Object.entries(manifest)) {
  if (!chunk.file.endsWith('.js')) continue;
  const imports = (chunk.imports || []).map((i) => manifest[i]?.file).filter(Boolean);
  const raw = bytes(chunk.file);
  const gz = gzipSync(readFileSync(resolve(assetsDir, chunk.file.split('/').pop()))).length;
  rows.push({
    src,
    file: chunk.file,
    bytes: raw,
    gzipBytes: gz,
    imports,
    isEntry: Boolean(chunk.isEntry),
    isDynamicEntry: Boolean(chunk.isDynamicEntry),
  });
}

// 按 manifest 的 imports / dynamicImports 关系求加载链
function closure(manifestKey, { includeDynamic = false } = {}) {
  const seen = new Set();
  const walk = (key) => {
    const chunk = manifest[key];
    if (!chunk || seen.has(chunk.file)) return;
    seen.add(chunk.file);
    (chunk.imports || []).forEach(walk);
    if (includeDynamic) (chunk.dynamicImports || []).forEach(walk);
  };
  walk(manifestKey);
  return [...seen];
}

const eagerChain = closure('pages/eager/index.html');
const lazyEntryChain = closure('pages/lazy/index.html'); // 不含动态 island
const lazyIslandChain = closure('src/lazy/island.jsx');

const report = {
  chunks: rows
    .sort((a, b) => b.bytes - a.bytes)
    .map((r) => ({
      ...r,
      kib: +(r.bytes / 1024).toFixed(2),
      gzipKiB: +(r.gzipBytes / 1024).toFixed(2),
    })),
  eagerFirstScreen: {
    files: eagerChain,
    totalBytes: eagerChain.reduce((sum, f) => sum + bytes(f), 0),
    gzipBytes: eagerChain.reduce((sum, f) => sum + gzipOf(f), 0),
  },
  lazyFirstScreen: {
    // 延迟版首屏（未点击时）只加载入口链，不含动态 island chunk
    files: lazyEntryChain,
    totalBytes: lazyEntryChain.reduce((sum, f) => sum + bytes(f), 0),
    gzipBytes: lazyEntryChain.reduce((sum, f) => sum + gzipOf(f), 0),
  },
  lazyIslandAfterClick: {
    files: lazyIslandChain,
    totalBytes: lazyIslandChain.reduce((sum, f) => sum + bytes(f), 0),
    gzipBytes: lazyIslandChain.reduce((sum, f) => sum + gzipOf(f), 0),
  },
};

for (const key of ['eagerFirstScreen', 'lazyFirstScreen', 'lazyIslandAfterClick']) {
  const item = report[key];
  if (item) {
    item.totalKiB = +(item.totalBytes / 1024).toFixed(2);
    item.gzipKiB = +(item.gzipBytes / 1024).toFixed(2);
  }
}

const outPath = resolve(root, 'measurements/bundle-report.json');
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.table(
  report.chunks.map((c) => ({
    chunk: c.file,
    KiB: c.kib,
    entry: c.isEntry ? 'Y' : '',
    dynamic: c.isDynamicEntry ? 'Y' : '',
  })),
);
console.log('eager 首屏 JS 合计:', report.eagerFirstScreen.totalKiB, 'KiB');
console.log('lazy  首屏 JS 合计:', report.lazyFirstScreen.totalKiB, 'KiB');
if (report.lazyIslandAfterClick) {
  console.log(
    'lazy  点击后 island 链合计:',
    report.lazyIslandAfterClick.totalKiB,
    'KiB',
  );
}
console.log('报告已写入:', outPath);
