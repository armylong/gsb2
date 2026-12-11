// 两个相互独立的生产构建：v1 / v2，产物都带内容哈希，复盘资源标记不同 → 哈希必然不同。
import { spawnSync } from 'node:child_process';
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

// 1. 类型检查
run('npx', ['tsc', '--noEmit']);

// 2. 班次数据（确定性，两版本共用同一批箱子）
run('node', ['scripts/gen-data.mjs']);

// 3. 双版本构建
const variants = [
  { name: 'v1', appVersion: '1.0.0', marker: 'standard' },
  { name: 'v2', appVersion: '1.1.0', marker: 'updated-20261212' },
];
for (const v of variants) {
  run('npx', ['vite', 'build'], {
    BUILD_VARIANT: v.name,
    APP_VERSION: v.appVersion,
    REVIEW_MARKER: v.marker,
  });
}

// 4. 体积校验
function entryScriptName(variant) {
  const html = readFileSync(join(root, 'dist', variant, 'index.html'), 'utf8');
  const m = html.match(/src="[^"]*\/assets\/([^"]+\.js)"/);
  return m ? m[1] : null;
}

console.log('\n=== 首屏脚本压缩体积（gzip，限制 100 KB）===');
let fail = false;
for (const v of variants) {
  const dir = join(root, 'dist', v.name, 'assets');
  if (!existsSync(dir)) {
    console.error(`dist/${v.name}/assets 缺失`);
    fail = true;
    continue;
  }
  const files = readdirSync(dir);
  const entry = entryScriptName(v.name);
  let entryTotal = 0;
  const detail = [];
  for (const f of files) {
    if (!f.endsWith('.js')) continue;
    const gz = gzipSync(readFileSync(join(dir, f))).length;
    const isReview = /three|worker|review/i.test(f) || f.startsWith('view-');
    detail.push(`  ${isReview ? '[复盘专用]' : '[首屏]    '} ${f}  gzip=${(gz / 1024).toFixed(2)} KB`);
    if (!isReview) entryTotal += gz;
  }
  console.log(`dist/${v.name}（入口 ${entry}）:`);
  console.log(detail.join('\n'));
  console.log(`  首屏脚本合计 gzip = ${(entryTotal / 1024).toFixed(2)} KB — ${entryTotal <= 100 * 1024 ? 'PASS' : 'FAIL'}`);
  if (entryTotal > 100 * 1024) fail = true;
}

// 5. 两版本对比：应用侧复盘资源（view chunk / 解析 worker）哈希必须不同；
//    three 是未改动的第三方库，同版本哈希相同属于正确的缓存行为。
const appReviewAssets = (variant) =>
  readdirSync(join(root, 'dist', variant, 'assets'))
    .filter((f) => /worker|review/i.test(f) || (f.startsWith('view-') && f.endsWith('.js')))
    .sort();
const vendorAssets = (variant) =>
  readdirSync(join(root, 'dist', variant, 'assets'))
    .filter((f) => /three/i.test(f))
    .sort();
const stripHash = (f) => f.replace(/-[A-Za-z0-9_-]{8}\./, '.');
const v1App = appReviewAssets('v1');
const v2App = appReviewAssets('v2');
const sameKinds =
  JSON.stringify(v1App.map(stripHash)) === JSON.stringify(v2App.map(stripHash));
const appHashDiffer = JSON.stringify(v1App) !== JSON.stringify(v2App);
const vendorStable = JSON.stringify(vendorAssets('v1')) === JSON.stringify(vendorAssets('v2'));
console.log(
  `\n应用侧复盘资源类型一致: ${sameKinds ? 'PASS' : 'FAIL'}；` +
  `应用侧哈希不同: ${appHashDiffer ? 'PASS' : 'FAIL'}；` +
  `第三方库哈希稳定可缓存: ${vendorStable ? 'PASS' : 'FAIL'}`,
);
console.log(`  v1: ${v1App.join(', ')}`);
console.log(`  v2: ${v2App.join(', ')}`);
if (!sameKinds || !appHashDiffer || !vendorStable) fail = true;

void execSync;
process.exit(fail ? 1 : 0);
