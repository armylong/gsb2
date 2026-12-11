// 冷开传输体积核查：生产构建后统计「冷开到单条复核可用」实际要下载的资源。
// 入口 HTML 引用的 modulepreload/script 及同入口 CSS 计入；
// 动态 import 的 chunk（批量导入、报告页、worker、合成工单）不计入。
import { gzipSync } from 'node:zlib';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const dist = join(process.cwd(), 'dist');
const LIMIT_KIB = 150;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const entryRefs = new Set();
for (const m of html.matchAll(/(?:src|href)="\.?\/?([^"]+\.(?:js|css))"/g)) {
  entryRefs.add(m[1]);
}
// 入口 HTML 本身也是冷开必传资源
entryRefs.add('index.html');
// Vite 入口及其静态 import 闭包：从入口 js 出发扫 import 语句（不含动态 import）
const allFiles = walk(dist);
const byBase = new Map(allFiles.map((p) => [p.replace(dist + '/', ''), p]));
const entryJs = [...entryRefs].filter((f) => f.endsWith('.js'));
const included = new Set([...entryRefs].map((f) => byBase.get(f)).filter(Boolean));
const queue = [...entryJs];
while (queue.length) {
  const ref = queue.shift();
  const path = byBase.get(ref);
  if (!path || included.has(path)) continue;
  included.add(path);
  const code = readFileSync(path, 'utf8');
  for (const m of code.matchAll(/from\s*"(\.\/[^"]+\.js)"/g)) {
    queue.push(m[1].replace(/^\.\//, ''));
  }
  for (const m of code.matchAll(/import\s*"(\.\/[^"]+\.js)"/g)) {
    queue.push(m[1].replace(/^\.\//, ''));
  }
}

let totalRaw = 0;
let totalGz = 0;
const rows = [];
for (const p of [...included].sort()) {
  const buf = readFileSync(p);
  const gz = gzipSync(buf, { level: 9 });
  totalRaw += buf.length;
  totalGz += gz.length;
  rows.push({ file: p.replace(dist + '/', ''), raw: buf.length, gzip: gz.length });
}

const lazy = allFiles
  .filter((p) => !included.has(p) && ['.js', '.css', '.html'].includes(extname(p)))
  .map((p) => p.replace(dist + '/', ''));

console.log('冷开资源（gzip 传输体积）：');
for (const r of rows) {
  console.log(
    `  ${r.file.padEnd(48)} raw ${(r.raw / 1024).toFixed(1)} KiB  gzip ${(r.gzip / 1024).toFixed(1)} KiB`
  );
}
console.log(`合计：raw ${(totalRaw / 1024).toFixed(1)} KiB / gzip ${(totalGz / 1024).toFixed(1)} KiB（限值 ${LIMIT_KIB} KiB）`);
console.log('\n懒加载（不计入冷开）：');
for (const f of lazy) console.log(`  ${f}`);

const ok = totalGz / 1024 <= LIMIT_KIB;
console.log(`\n结果：${ok ? 'PASS' : 'FAIL'}`);
process.exit(ok ? 0 : 1);
