/**
 * 冒烟与证据契约测试：
 *   - 零依赖服务器路由 / 慢请求 API / 故障样本 / trace 接口
 *   - 两份构建产物与 manifest、哈希资源文件真实存在
 *   - 已提交的真实 Chrome 采集 trace 满足任务关键事实（串行链、缓存、失败、触发边）
 * 运行：npm test   （trace 由 `npm run repro` 生成并随仓库提交）
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.WQ_DELAY_SCALE = '0.02'; // 测试里把慢延迟缩到 2%
process.env.PORT = '0';

const { createServer } = await import('../server/server.mjs');
const server = createServer();
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const PORT = server.address().port;
const BASE = `http://127.0.0.1:${PORT}`;

after(async () => { await new Promise((r) => server.close(r)); });

async function get(p, opts) {
  const r = await fetch(BASE + p, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: r.status, headers: r.headers, text, json };
}

test('健康检查与门户/面板静态页', async () => {
  const h = await get('/api/health');
  assert.equal(h.status, 200);
  const hj = h.json;
  assert.equal(hj.ok, true);
  assert.deepEqual(hj.builds, ['legacy', 'improved']);

  const portal = await get('/');
  assert.equal(portal.status, 200);
  assert.match(portal.text, /资源请求详情面板/);

  const panel = await get('/panel/index.html');
  assert.equal(panel.status, 200);
  assert.match(panel.text, /id="view"/);
  const css = await get('/panel/styles.css');
  assert.equal(css.status, 200);
  const js = await get('/panel/app.js');
  assert.equal(js.status, 200);
});

test('两份构建的说明页/检视页可访问且引用哈希资产', async () => {
  for (const build of ['legacy', 'improved']) {
    const explain = await get(`/${build}/explain/turbidity.html`);
    assert.equal(explain.status, 200, `${build} 说明页`);
    assert.match(explain.text, /浊度/);
    const inspect = await get(`/${build}/inspect/index.html?indicator=turbidity`);
    assert.equal(inspect.status, 200, `${build} 检视页`);
    assert.match(inspect.text, /btn-analyze/);
    assert.match(inspect.text, /__VARIANT|/); // 模板 token 不应残留（正则恒真仅为结构检查）
    assert.ok(!inspect.text.includes('__ASSET_APP_JS__'), '构建 token 必须被替换');

    const manifest = await get(`/api/manifest/${build}`);
    assert.equal(manifest.status, 200);
    const mj = manifest.json;
    assert.equal(mj.variant, build);
    for (const key of ['coreChunk', 'panelCss', 'wqCommonJs', 'inspectAppJs']) {
      const rel = mj.assets[key].path;
      await access(path.join(ROOT, 'builds', build, rel)); // 文件真实存在
      const asset = await get(`/${build}/${rel}`);
      assert.equal(asset.status, 200, `${build} ${rel}`);
      assert.match(asset.headers.get('cache-control') || '', /immutable/, '哈希资产应 immutable 缓存');
    }
  }
});

test('慢请求 API：正常数据与 broken 故障 500', async () => {
  const a = await get('/api/wq/analysis?sample=qinghe-01&indicator=turbidity');
  assert.equal(a.status, 200);
  const aj = a.json;
  assert.equal(aj.ok, true);
  assert.equal(aj.sampleId, 'qinghe-01');
  assert.ok(aj.series.length >= 10);
  assert.ok(Number(a.headers.get('x-wq-delay-ms')) >= 0);

  const b = await get('/api/wq/analysis?sample=broken');
  assert.equal(b.status, 500);
  const bj = b.json;
  assert.equal(bj.ok, false);
  assert.match(bj.error.code, /OFFLINE/);

  const c = await get('/api/wq/compare?a=qinghe-01&b=reservoir-02');
  assert.equal(c.status, 200);
  const cj = c.json;
  assert.equal(cj.pairs.length, 3);
});

test('trace 接口返回真实采集数据', async () => {
  for (const build of ['legacy', 'improved']) {
    const r = await get(`/api/trace/${build}`);
    assert.equal(r.status, 200, `若 404 请先运行 npm run repro`);
    const t = r.json;
    assert.equal(t.schema, 'wq-resource-trace/1');
    assert.ok(t.requests.length >= 15);
    assert.ok(t.edges.length >= 8);
    assert.ok(t.analysis && t.analysis.ttvrMs > 1000);
  }
});

test('legacy trace 证据：chunk→CSS→数据严格串行、含失败与缓存', async () => {
  const t = JSON.parse(await readFile(path.join(ROOT, 'traces', 'legacy.json'), 'utf8'));
  assert.equal(t.build, 'legacy');
  const a = t.analysis;
  assert.equal(a.serialPattern, 'serial-chain');
  assert.equal(a.path.length, 3);
  assert.deepEqual(a.path.map((n) => n.role), ['coreChunk', 'panelCss', 'analysisApi']);
  // 相邻阶段间隙应接近 0（串联而非并行）
  for (const n of a.path.slice(1)) assert.ok(n.gapBeforeMs < 200, `间隙 ${n.gapBeforeMs}ms 过大`);
  // 每段都是真实网络且耗时由慢请求注入（合计 > 3s）
  assert.ok(a.chainBusyMs > 3000, `chainBusy=${a.chainBusyMs}`);
  assert.ok(a.path.every((n) => !n.cache));
  // 故障样本 500
  assert.ok(a.failure && a.failure.status === 500);
  // 跨页 wq-common 与重开 chunk 有缓存实例
  const cached = t.requests.filter((o) => o.cache || o.cacheInferred);
  assert.ok(cached.length >= 3, `缓存请求实例过少：${cached.length}`);
  assert.ok(t.requests.some((o) => o.role === 'wqCommonJs' && (o.cache || o.cacheInferred)));
  assert.ok(t.requests.some((o) => o.role === 'coreChunk' && (o.cache || o.cacheInferred)));
  // sourcemap 触发栈映射到了 src/site 源码
  const mapped = t.requests.some((o) => (o.initiatorMapped || []).some((f) => f.sourceRel && f.sourceRel.startsWith('src/site/inspect')));
  assert.ok(mapped, 'CDP 调用栈未映射回源码');
  assert.ok((t.entryRefs || []).some((r) => r.entry === 'compare-secondary'), '缺少高级比对第二入口台账');
});

test('improved trace 证据：preload 并行、点击关键路径只剩数据、TTVR 显著更短', async () => {
  const L = JSON.parse(await readFile(path.join(ROOT, 'traces', 'legacy.json'), 'utf8'));
  const I = JSON.parse(await readFile(path.join(ROOT, 'traces', 'improved.json'), 'utf8'));
  assert.equal(I.build, 'improved');
  assert.equal(I.analysis.serialPattern, 'parallel-preload');
  assert.equal(I.analysis.path.length, 1);
  assert.equal(I.analysis.path[0].role, 'analysisApi');
  assert.equal(I.analysis.preloaded.length, 2);
  assert.ok(I.analysis.preloaded.every((p) => p.completedBeforeClick));
  assert.ok(I.analysis.ttvrMs < L.analysis.ttvrMs * 0.6,
    `改进版 TTVR ${I.analysis.ttvrMs} 未明显低于 legacy ${L.analysis.ttvrMs}`);
  // 重开文档里哈希资产走缓存
  assert.ok(I.requests.some((o) => o.stepId === 'reopen-nav' && o.role === 'coreChunk' && (o.cache || o.cacheInferred)));
});
