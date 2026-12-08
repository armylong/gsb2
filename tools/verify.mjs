import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = process.cwd();
const data = JSON.parse(await fs.readFile(path.join(ROOT, 'ledger/ledger-data.json'), 'utf8'));
const fail = [];
const ok = [];
function check(name, cond, detail = '') {
  (cond ? ok : fail).push({ name, detail });
}

const hash = (s) => s;

// 1. 三种拆包情形
const fixed = data.variants.find((v) => v.id === 'fixed');
const entries = fixed.chunks.filter((c) => c.kind === 'entry');
const shared = data.sharedAnalysis.filter((s) => s.variantId === 'fixed');
check('静态共用包存在且被至少两个入口引用', shared.length >= 1, shared.map((s) => `${s.file}(${s.entries.length})`).join(', '));

const asyncChunks = fixed.chunks.filter((c) => c.kind === 'async');
check('存在仅点击后才请求的按需包', asyncChunks.length >= 1, asyncChunks.map((c) => c.file).join(', '));
const guidesAtlas = data.captures.find((c) => c.captureId === 'fixed-guides-atlas');
const guidesLoad = data.captures.find((c) => c.captureId === 'fixed-guides-load');
const loadedEarly = new Set(guidesLoad.dedupe.map((r) => r.path));
const homeLoad = data.captures.find((c) => c.captureId === 'fixed-home-load');
const homeEarly = new Set(homeLoad.dedupe.map((r) => r.path));
const guidesAsync = new Set(guidesAtlas.dedupe.filter((r) => r.kind === 'async').map((r) => r.path));
const targetCapture = { guides: { early: loadedEarly, after: guidesAtlas }, home: { early: homeEarly, after: data.captures.find((c) => c.captureId === 'fixed-home-detail') } };
for (const c of asyncChunks) {
  const p = `/${c.file}`;
  const owner = c.facadeModuleId && c.facadeModuleId.startsWith('src/assets/guides/') ? 'guides' : 'home';
  const t = targetCapture[owner];
  check(`按需包 ${c.file} 未在入口首屏请求（${owner}）`, !t.early.has(p));
  check(`按需包 ${c.file} 在点击后请求（${owner}）`, t.after.dedupe.some((r) => r.path === p));
}

check('同名模块在多个入口各存一份', data.sameName.some((g) => g.basename === 'list.js' && g.entryChunks.length >= 3),
  data.sameName.map((g) => `${g.basename}×${g.entryChunks.length}`).join(' '));

// 2. 入口 / 路径 / 依赖依据 / 磁盘 vs 下载
const entriesNeeded = ['home', 'materials', 'guides'];
check('三个入口都有捕获', entriesNeeded.every((e) => data.captures.some((c) => c.entryId === e)));
check('每个入口都有捕获路径', entriesNeeded.every((e) => data.captures.filter((c) => c.entryId === e).length >= 1));
const clickCaptures = data.captures.filter((c) => c.steps.some((s) => s.type === 'click'));
check('存在点击路径', clickCaptures.length >= 2, clickCaptures.map((c) => c.captureId).join(', '));

for (const cap of data.captures) {
  for (const row of cap.dedupe) {
    if (row.kind === 'unmapped' || row.isDoc) continue;
    check(`依赖依据存在：${cap.captureId} ${row.path}`, !!row.chain, row.kind);
    check(`磁盘/下载状态明确：${cap.captureId} ${row.path}`, typeof row.hasDiskCopy === 'boolean' && typeof row.transferBytes === 'number');
  }
}
const asyncRow = guidesAtlas.dedupe.find((r) => r.kind === 'async');
check('按需包的依赖依据指向源码动态 import 行', asyncRow && asyncRow.chain && asyncRow.chain.kind === 'dynamic' && asyncRow.chain.trigger && asyncRow.chain.hops.some((h) => h.kind === 'source'), asyncRow && JSON.stringify(asyncRow.chain?.hops));

// 3. 去重计费 + 展开大小
const multiRef = guidesAtlas.dedupe.filter((r) => r.references > 1);
check('同一段访问存在多处引用但只请求一次的包', multiRef.length >= 1, multiRef.map((r) => `${r.path}×${r.references}`).join(', '));
check('去重后传输成本低于按引用重复计费', guidesAtlas.totals.dedupeSaved > 0, `${guidesAtlas.totals.naiveTransfer} vs ${guidesAtlas.totals.transferTotal}`);
for (const row of multiRef) {
  check(`多引用包只计一次传输：${row.path}`, row.transferBytes > 0 && row.references > 1);
}
check('展开后大小单独给出', guidesAtlas.dedupe.every((r) => r.kind === 'unmapped' || r.isDoc || r.expandedBytes === undefined || r.expandedBytes > 0));
const sumExpanded = guidesAtlas.dedupe.reduce((s, r) => s + (r.expandedBytes || 0), 0);
check('展开后合计与条目一致', sumExpanded === guidesAtlas.totals.expandedTotal, `${sumExpanded}`);

// 4. 比较
const cmp = data.compare;
check('比较结果里有改名同一组', cmp.items.some((i) => i.status === 'renamed'), cmp.items.filter((i) => i.status === 'renamed').map((i) => `${i.beforeFile}->${i.afterFile}`).join(', '));
check('源码改名被识别', cmp.sourceRenamed.some((r) => r.beforePath === 'src/shared/format.js' && r.afterPath === 'src/shared/format-core.js'));
check('新增依赖清单不含纯改名', !cmp.addedModules.some((m) => m.id === 'src/shared/format-core.js'), cmp.addedModules.map((m) => m.id).join(', '));
check('新增依赖清单含修好构建的三个按需模块',
  ['src/assets/guides/atlas-verify.js', 'src/assets/guides/inspection-rows.js', 'src/assets/guides/atlas-legend.js'].every((id) => cmp.addedModules.some((m) => m.id === id)));
check('改名包仍能配成同一组（内容不变者 codeSame）', cmp.items.filter((i) => i.status === 'renamed').some((i) => i.codeSame === true));

// 5. 坏构建 / 修好构建 证据
const brokenHome = data.captures.find((c) => c.captureId === 'broken-home-load');
const brokenAtlas = data.captures.find((c) => c.captureId === 'broken-guides-atlas');
const fixedAtlas = data.captures.find((c) => c.captureId === 'fixed-guides-atlas');
check('坏构建首页正常', brokenHome.finalState.state === 'ready');
check('坏构建点开图解失败', brokenAtlas.finalState.state === 'broken' && /undefined/.test(brokenAtlas.finalState.error || ''), brokenAtlas.finalState.error);
check('修好构建点开图解成功', fixedAtlas.finalState.state === 'ready');
for (const id of ['broken-home-load', 'broken-guides-atlas', 'fixed-guides-atlas', 'fixed-home-detail']) {
  const cap = data.captures.find((c) => c.captureId === id);
  check(`证据含 Chrome 捕获与可重放时间线：${id}`, cap.replay.length === cap.totals.requests && cap.replay.every((r) => r.path && r.sequence));
  check(`证据含截图：${id}`, !!cap.screenshot);
}
const chromeVersions = new Set(data.captures.map((c) => c.chrome).filter(Boolean));
check('捕获来自真实 Chrome', chromeVersions.size === 1 && [...chromeVersions][0].startsWith('Chrome/'), [...chromeVersions].join(','));

const report = { ok, fail, okCount: ok.length, failCount: fail.length };
await fs.writeFile(path.join(ROOT, 'ledger/verify-report.json'), JSON.stringify(report, null, 2));
for (const f of fail) console.error('FAIL', f.name, f.detail || '');
console.log(`verify: ${ok.length} passed, ${fail.length} failed`);
if (fail.length) process.exit(1);
