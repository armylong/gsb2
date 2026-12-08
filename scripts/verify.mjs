// 断言脚本：把“对照可复现、功能一致、共享只执行一次”变成可重跑的门槛。
// 读取 measurements/build-analysis.json 与 measurements/chrome/records.json。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { repoRoot } from '../vite.config.base.js';

const builds = JSON.parse(readFileSync(path.join(repoRoot, 'measurements/build-analysis.json'), 'utf8'));
const records = JSON.parse(readFileSync(path.join(repoRoot, 'measurements/chrome/records.json'), 'utf8'));

const before = builds.builds.find((b) => b.id === 'before');
const after = builds.builds.find((b) => b.id === 'after');
const checks = [];

function check(name, fn) {
  try {
    fn();
    checks.push({ name, ok: true });
    console.log(`✓ ${name}`);
  } catch (error) {
    checks.push({ name, ok: false, error: error.message });
    console.log(`✗ ${name}: ${error.message}`);
  }
}

check('before 构建里 pica 出现两份（ESM + CJS）', () => {
  const dup = before.duplicatePackages.find((p) => p.package === 'pica');
  assert.ok(dup, '未检测到 pica 重复');
  assert.equal(dup.distinctModuleIds.length, 2);
  assert.equal(dup.duplicatedAcrossFeatures, true);
});

check('after 构建里 pica 只有一份，且被两个功能共用', () => {
  const dup = after.duplicatePackages.find((p) => p.package === 'pica');
  assert.equal(dup, undefined, 'after 仍有 pica 重复');
  const picaModule = after.sharedModules.find((m) => m.id.startsWith('node_modules/pica'));
  assert.ok(picaModule, 'after 的 pica 不在共享模块列表里');
  assert.equal(picaModule.zoom, true);
  assert.equal(picaModule.export, true);
});

check('入口在打开任何功能前不加载任何功能/图片库代码', () => {
  for (const build of [before, after]) {
    for (const m of build.entryModules) {
      assert.ok(
        !m.id.includes('node_modules/pica') && !m.id.includes('node_modules/upng') && !m.id.includes('node_modules/pako'),
        `${build.id} 入口包含了库模块 ${m.id}`,
      );
    }
    assert.ok(build.scenarios.coldOpen.bytes < 5000, `${build.id} 冷开字节过大`);
  }
});

check('两套构建的“只开一个功能/两个都开”字节关系符合预期', () => {
  // 只开一个功能：两者几乎相同（都用一份 pica）
  const diffZoom = Math.abs(before.scenarios.zoomOnly.bytes - after.scenarios.zoomOnly.bytes);
  assert.ok(diffZoom < 1000, `只开放大差异过大: ${diffZoom}`);
  // 两个都开：before 多出一份 pica
  assert.ok(
    before.scenarios.bothFeatures.bytes - after.scenarios.bothFeatures.bytes > 50000,
    'before 同时打开两功能时未体现出重复 pica 的代价',
  );
});

check('连续打开两个功能时，after 的第二份共享内容不再下载', () => {
  const get = (build, scenario) =>
    records.runs.find((r) => r.build === build && r.scenario === scenario);
  const afterZoomFirst = get('after', 'both-zoom-export');
  const afterZoomOnly = get('after', 'zoom-only');
  const picaRequests = afterZoomFirst.serverRequests.filter((r) => r.path.includes('vendor-pica'));
  // 每个场景都是从全新 context 开始，因此 pica 只应在第一次打开功能时请求一次
  assert.equal(picaRequests.length, 1, `after 同时打开两功能时 pica 请求了 ${picaRequests.length} 次`);
  const firstZoomScripts = afterZoomOnly.serverRequests.filter((r) => r.path.endsWith('.js')).length;
  const bothScripts = afterZoomFirst.serverRequests.filter((r) => r.path.endsWith('.js')).length;
  assert.ok(bothScripts > firstZoomScripts, '打开第二个功能应请求新脚本');

  // before 同时打开两功能时，pica 的两个入口文件都会被请求
  const beforeBoth = get('before', 'both-zoom-export');
  const beforePicaRequests = beforeBoth.serverRequests.filter((r) => r.path.includes('vendor-pica'));
  assert.equal(beforePicaRequests.length, 2, `before 同时打开两功能时 pica 请求了 ${beforePicaRequests.length} 次`);
});

check('共享模块在两个功能都打开后只执行一次', () => {
  for (const build of ['before', 'after']) {
    for (const scenario of ['both-zoom-export', 'both-export-zoom']) {
      const run = records.runs.find((r) => r.build === build && r.scenario === scenario);
      assert.ok(run, `缺少记录 ${build}/${scenario}`);
      for (const [name, count] of Object.entries(run.snapshot.modules)) {
        if (name.startsWith('shared:')) {
          assert.equal(count, 1, `${build}/${scenario} 中 ${name} 执行了 ${count} 次`);
        }
      }
      assert.equal(run.snapshot.modules['feature:zoom'], 1);
      assert.equal(run.snapshot.modules['feature:export'], 1);
    }
  }
});

check('pica 运行时身份：before 两份命名空间，after 同一命名空间', () => {
  const pick = (build) =>
    records.runs.find((r) => r.build === build && r.scenario === 'both-zoom-export').snapshot.pica;
  const b = pick('before');
  const a = pick('after');
  assert.equal(b.distinctNamespaces, 2);
  assert.equal(b.sameNamespaceObject, false);
  assert.equal(a.distinctNamespaces, 1);
  assert.equal(a.sameNamespaceObject, true);
});

check('两套构建的功能结果一致（放大指纹 + 导出 SHA-256）', () => {
  const zoomRuns = records.runs.filter((r) => r.zoom);
  const fingerprints = new Set(zoomRuns.map((r) => r.zoom.pixelFingerprint));
  assert.equal(fingerprints.size, 1, `放大结果出现 ${fingerprints.size} 种像素指纹`);
  const dims = new Set(zoomRuns.map((r) => `${r.zoom.width}x${r.zoom.height}`));
  assert.equal(dims.size, 1);

  const exportRuns = records.runs.filter((r) => r.exported);
  const hashes = new Set(exportRuns.map((r) => r.exported.sha256));
  assert.equal(hashes.size, 1, `导出结果出现 ${hashes.size} 种哈希`);
  for (const run of exportRuns) {
    assert.equal(run.exported.width, 1024);
    assert.equal(run.exported.height, 768);
    assert.equal(run.exported.type, 'image/png');
  }
});

check('反向顺序（先导出后放大）同样成立', () => {
  for (const run of records.runs.filter((r) => r.scenario === 'both-export-zoom')) {
    assert.ok(run.zoom, `${run.build} 反向顺序未渲染放大`);
    assert.ok(run.exported, `${run.build} 反向顺序未导出`);
    const picaRequests = run.serverRequests.filter((r) => r.path.includes('vendor-pica'));
    const expected = run.build === 'before' ? 2 : 1;
    assert.equal(picaRequests.length, expected, `${run.build} 反向顺序 pica 请求数 ${picaRequests.length} != ${expected}`);
  }
});

check('标本原图只请求一次（跨功能共享同一已加载图片）', () => {
  for (const run of records.runs) {
    const hits = run.serverRequests.filter((r) => r.path === '/specimen.png');
    assert.equal(hits.length, 1, `${run.build}/${run.scenario} 请求 specimen.png ${hits.length} 次`);
  }
});

const failures = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - failures.length}/${checks.length} 项断言通过`);
if (failures.length) {
  console.error('\n失败项：');
  for (const f of failures) console.error(` - ${f.name}: ${f.error}`);
  process.exit(1);
}
