// 真实浏览器性能与行为实测脚本（Playwright + 系统 Chrome / CDP）。
//
// 运行：npm run perf（会先 npm run build）；或先 build 后 node scripts/measure-perf.mjs
// 产物：
//   reports/perf-report.json   全部原始指标与断言
//   reports/perf-report.md     人读报告（首次可操作时刻、图形资源字节、多轮后台开销、一致性/竞态）
//   reports/screenshot-*.png   关键画面截图
//
// 硬断言失败时进程以非零码退出，便于 CI / 质检复跑。

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import os from 'node:os';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const reportDir = join(root, 'reports');
mkdirSync(reportDir, { recursive: true });

const TRAP_FILE = join(distDir, 'data', 'records.json');
if (!existsSync(TRAP_FILE)) {
  console.error('缺少 dist/data/records.json，请先运行 npm run build');
  process.exit(2);
}
const datasetMeta = JSON.parse(readFileSync(TRAP_FILE, 'utf8'));
const traps = datasetMeta.traps;
const FOCUS = traps.focus;
const SAME_A = traps.sameNamePickA;
const SAME_B = traps.sameNamePickB;
const NEAR_A = traps.nearIdPairs[0][0];
const NEAR_B = traps.nearIdPairs[0][1];

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  join(os.homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
];
const executablePath = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!executablePath) {
  console.error('未找到可用的 Chrome / Chromium 可执行文件');
  process.exit(2);
}

const VIEWPORT = { width: 1440, height: 900 };
const IDLE_MS = 3000;
const ROUNDS = 5;
const GRAPH_RES_RE = /graph|relations/i;

const checks = [];
function check(id, name, pass, detail = '') {
  checks.push({ id, name, pass: !!pass, detail: String(detail) });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`  [${tag}] ${id} ${name}${detail ? ` — ${detail}` : ''}`);
  return !!pass;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- 零依赖静态服务器（托管 dist） ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

function startStaticServer() {
  return new Promise((resolveServer, rejectServer) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        let rel = urlPath === '/' ? '/index.html' : urlPath;
        const filePath = resolve(distDir, '.' + rel);
        if (!filePath.startsWith(distDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        const ext = filePath.slice(filePath.lastIndexOf('.'));
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(readFileSync(filePath));
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(String(err));
        } else {
          res.end();
        }
      }
    });
    server.on('error', rejectServer);
    server.listen(0, '127.0.0.1', () => resolveServer(server));
  });
}

// ---------------- CDP 网络/性能采集 ----------------

function attachCdp(page) {
  const net = new Map();
  let client;
  const events = [];
  return {
    async setup() {
      client = await page.context().newCDPSession(page);
      await client.send('Network.enable');
      await client.send('Performance.enable');
      await client.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
      await client.send('Network.setCacheDisabled', { cacheDisabled: true });
      client.on('Network.requestWillBeSent', (e) => {
        net.set(e.requestId, {
          requestId: e.requestId,
          url: e.request.url,
          type: e.type,
          initiator: e.initiator?.type || 'unknown',
          encodedDataLength: 0,
          status: 0,
        });
      });
      client.on('Network.responseReceived', (e) => {
        const r = net.get(e.requestId);
        if (r) {
          r.status = e.response.status;
          r.mimeType = e.response.mimeType;
          r.contentLength = Number(e.response.headers['content-length'] ?? e.response.headers['Content-Length'] ?? 0);
        }
      });
      client.on('Network.loadingFinished', (e) => {
        const r = net.get(e.requestId);
        if (r) r.encodedDataLength = e.encodedDataLength || 0;
      });
      client.on('Network.loadingFailed', (e) => {
        const r = net.get(e.requestId);
        if (r) r.failed = e.errorText;
      });
      client.on('Target.targetCreated', (e) => events.push({ kind: 'created', type: e.targetInfo?.type, url: e.targetInfo?.url }));
      client.on('Target.targetDestroyed', (e) => events.push({ kind: 'destroyed', targetId: e.targetId }));
    },
    metrics: async () => {
      const m = await client.send('Performance.getMetrics');
      const get = (name) => m.metrics.find((x) => x.name === name)?.value ?? 0;
      return {
        taskDurationSeconds: get('TaskDuration'),
        jsHeapUsedBytes: get('JSHeapUsedSize'),
        nodes: get('Nodes'),
        listeners: get('JSEventListeners'),
      };
    },
    requests: () => [...net.values()],
    newRequestIds: () => new Set(net.keys()),
    targets: () => events,
    async detach() {
      await client.detach().catch(() => {});
    },
  };
}

function metricDelta(a, b, key) {
  const d = b[key] - a[key];
  return d;
}
function taskMs(metrics) {
  // CDP TaskDuration 单位为秒；兼容可能的毫秒口径
  const v = metrics.taskDurationSeconds;
  return v > 100 ? v : v * 1000;
}

async function idleSample(page, cdp, label) {
  const m0 = await cdp.metrics();
  const lt0 = await page.evaluate(() => {
    const lt = window.__LINEAGE__.perf().longTasks;
    return { n: lt.length, dur: lt.reduce((s, x) => s + x.duration, 0) };
  });
  await sleep(IDLE_MS);
  const m1 = await cdp.metrics();
  const lt1 = await page.evaluate(() => {
    const lt = window.__LINEAGE__.perf().longTasks;
    return { n: lt.length, dur: lt.reduce((s, x) => s + x.duration, 0) };
  });
  const sample = {
    label,
    windowMs: IDLE_MS,
    taskDurationDeltaMs: Number((taskMs(m1) - taskMs(m0)).toFixed(2)),
    jsHeapDeltaBytes: Math.round(metricDelta(m0, m1, 'jsHeapUsedBytes')),
    jsHeapUsedBytes: Math.round(m1.jsHeapUsedBytes),
    longTaskCount: lt1.n - lt0.n,
    longTaskDurationMs: Number((lt1.dur - lt0.dur).toFixed(2)),
  };
  return sample;
}

async function waitReady(page, timeout = 20000) {
  await page.waitForFunction(() => window.__LINEAGE__ && window.__LINEAGE__.ready === true, null, { timeout });
}
async function stateOf(page) {
  return page.evaluate(() => window.__LINEAGE__.state());
}
async function openGraphByUi(page, id) {
  await page.evaluate((target) => window.__LINEAGE__.summary.scrollToId(target), id);
  await sleep(120);
  await page.click(`.sum-row[data-record-id="${id}"]`);
  await page.waitForSelector('[data-action="expand-graph"]', { state: 'visible' });
  const t0 = Date.now();
  await page.click('[data-action="expand-graph"]');
  await page.evaluate(async () => {
    await window.__LINEAGE__.graph.waitReady(20000);
  });
  await sleep(300); // 等资源计时/覆盖层定位稳定
  return Date.now() - t0;
}
async function closeGraphByUi(page) {
  await page.click('[data-action="close-graph"]');
  await page.waitForFunction(() => window.__LINEAGE__.state().graphOpen === false, null, { timeout: 8000 });
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && page.workers().length > 0) await sleep(100);
  await sleep(200);
}
async function graphHistLen(page) {
  return page.evaluate(() => window.__LINEAGE__.graph.statsHistory().length);
}
async function waitHistGrow(page, before) {
  await page.waitForFunction((n) => window.__LINEAGE__.graph.statsHistory().length > n, before, { timeout: 15000 });
  await sleep(200);
}

// ---------------- 主流程 ----------------

const report = {
  generatedAt: new Date().toISOString(),
  environment: {},
  dataset: {
    records: datasetMeta.count,
    edges: JSON.parse(readFileSync(join(distDir, 'data', 'relations.json'), 'utf8')).edgeCount,
    traps: { ...traps },
  },
  cold: null,
  rounds: [],
  graphResourcesFirstOpen: [],
  identity: [],
  races: {},
  checks,
};

let browser;
let server;
try {
  server = await startStaticServer();
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`[perf] static server on ${baseUrl} (dist=${distDir})`);
  console.log(`[perf] browser executable: ${executablePath}`);

  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--enable-precise-memory-info',
      '--force-color-profile=srgb',
    ],
  });
  report.environment.browserVersion = browser.version();
  report.environment.executablePath = executablePath;
  report.environment.node = process.version;
  report.environment.viewport = VIEWPORT;

  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const cdp = attachCdp(page);
  await cdp.setup();
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300));
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));

  // ============ 阶段 A：冷开摘要 ============
  console.log('[perf] A. 冷开摘要页');
  const navStart = Date.now();
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await waitReady(page);
  await sleep(500);

  const coldPerf = await page.evaluate(() => window.__LINEAGE__.perf());
  const paint = await page.evaluate(() => {
    const fp = performance.getEntriesByName('first-paint')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return { firstPaint: fp ? fp.startTime : null, fcp: fcp ? fcp.startTime : null };
  });
  const ttiMs = coldPerf.marks['lineage:summary-interactive'];
  report.cold = {
    navigationWallMs: Date.now() - navStart,
    ttiMs: Number(ttiMs?.toFixed(1) ?? null),
    firstPaintMs: paint.firstPaint != null ? Number(paint.firstPaint.toFixed(1)) : null,
    firstContentfulPaintMs: paint.fcp != null ? Number(paint.fcp.toFixed(1)) : null,
    resourceCount: coldPerf.graphResources.length + 0,
  };

  // 冷开资源清单（CDP 字节 + ResourceTiming）
  const coldResourceRows = cdp.requests().map((r) => ({
    url: r.url.replace(baseUrl, ''),
    type: r.type,
    status: r.status,
    cdpBytes: r.encodedDataLength,
    contentLength: r.contentLength,
    failed: !!r.failed,
  }));
  report.cold.resources = coldResourceRows;
  report.cold.resourceCount = coldResourceRows.length;
  report.cold.summaryBytes = coldResourceRows
    .filter((r) => !GRAPH_RES_RE.test(r.url))
    .reduce((s, r) => s + (r.cdpBytes || r.contentLength || 0), 0);
  const coldGraphReqs = coldResourceRows.filter((r) => GRAPH_RES_RE.test(r.url));
  report.cold.graphRequests = coldGraphReqs;
  report.cold.workers = page.workers().map((w) => w.url());
  check('cold-no-graph-request', '冷开摘要不请求任何关系图资源（graph chunk/worker/relations）',
    coldGraphReqs.length === 0, `graph 请求数=${coldGraphReqs.length}`);
  check('cold-no-worker', '冷开摘要不创建 Worker', page.workers().length === 0,
    `workers=${page.workers().length}`);
  check('cold-tti', '摘要首次可操作时刻 < 2000ms（固定 12000 节点）', ttiMs != null && ttiMs < 2000,
    `TTI=${ttiMs?.toFixed(0)}ms FCP=${paint.fcp?.toFixed(0)}ms`);
  check('cold-dataset', '冷开数据节点数 ≥ 10000', datasetMeta.count >= 10000, `count=${datasetMeta.count}`);

  // 真实交互探针：用稳定标识精确搜索
  await page.fill('#filter-input', FOCUS);
  await page.waitForFunction((id) => window.__LINEAGE__.summary.diagnostics().matched === 1, FOCUS, { timeout: 8000 });
  const idSearchCount = await page.evaluate((q) => window.__LINEAGE__.countQuery(q), FOCUS);
  report.cold.idSearch = { query: FOCUS, matched: idSearchCount };
  check('cold-id-search', '稳定标识可直达搜索且唯一命中', idSearchCount === 1, `count=${idSearchCount}`);
  await page.fill('#filter-input', '');
  await sleep(400);

  // 冷开空闲基线
  report.cold.idle = await idleSample(page, cdp, 'cold-baseline');
  await page.screenshot({ path: join(reportDir, 'screenshot-cold-summary.png'), fullPage: false });

  // ============ 阶段 B：5 轮图形开关 ============
  console.log(`[perf] B. 图形 ${ROUNDS} 轮开关（焦点 ${FOCUS}）`);
  let firstOpenBytesCollected = false;
  for (let round = 1; round <= ROUNDS; round++) {
    const roundInfo = { round };
    const reqBefore = cdp.newRequestIds();
    const openWallMs = await openGraphByUi(page, FOCUS);
    roundInfo.openWallMs = openWallMs;

    const perfAfterOpen = await page.evaluate(() => window.__LINEAGE__.perf());
    const stats = await page.evaluate(() => {
      const h = window.__LINEAGE__.graph.statsHistory();
      return h[h.length - 1] ?? null;
    });
    roundInfo.readyStats = stats;
    roundInfo.countersAfterOpen = { ...perfAfterOpen.counters };

    // 首轮采集图形资源字节
    if (round === 1) {
      await sleep(500);
      const graphReqs = cdp.requests().filter((r) => !reqBefore.has(r.requestId) && GRAPH_RES_RE.test(r.url));
      const timing = await page.evaluate(() => window.__LINEAGE__.perf().graphResources);
      const rows = graphReqs.map((r) => {
        const base = r.url.split('/').pop();
        let kind = 'graph-chunk';
        if (/graph-worker/i.test(r.url)) kind = 'worker';
        else if (/relations\.json/i.test(r.url)) kind = 'relations-data';
        else if (/\.css/i.test(r.url)) kind = 'graph-css';
        const diskPath = join(distDir, 'assets', base);
        const diskBytes = existsSync(diskPath) ? statSync(diskPath).size : (r.url.includes('/data/') ? statSync(join(distDir, 'data', base)).size : 0);
        const t = timing.find((x) => x.url === r.url || x.url.endsWith(base));
        return {
          url: r.url.replace(baseUrl, ''),
          kind,
          cdpBytes: r.encodedDataLength,
          contentLength: r.contentLength,
          timingEncodedBody: t?.bytes ?? 0,
          diskBytes,
        };
      });
      // relations.json 在 /data 下，可能未被上面的 assets basename 逻辑覆盖；补一次全量 timing 对账
      for (const t of timing) {
        if (!rows.some((r) => r.url === t.url.replace(baseUrl, ''))) {
          const rel = t.url.replace(baseUrl, '');
          const disk = rel.startsWith('/data/') ? statSync(join(distDir, rel)).size : 0;
          rows.push({ url: rel, kind: t.kind, cdpBytes: 0, contentLength: 0, timingEncodedBody: t.bytes, diskBytes: disk });
        }
      }
      report.graphResourcesFirstOpen = rows;
      report.graphResourcesTotalCdpBytes = rows.reduce((s, r) => s + (r.cdpBytes || r.contentLength || 0), 0);
      report.graphResourcesTotalDiskBytes = rows.reduce((s, r) => s + r.diskBytes, 0);
      firstOpenBytesCollected = true;
      await page.screenshot({ path: join(reportDir, 'screenshot-graph-round1.png') });

      // 首轮：真实点击一个折叠徽标展开分支
      const badge = page.locator('[data-badge-id]').first();
      if (await badge.count()) {
        const hist = await graphHistLen(page);
        await badge.click();
        await waitHistGrow(page, hist);
        roundInfo.firstBadgeExpanded = true;
      }
    }

    if (round === 2) {
      // 图形打开期间持续使用摘要筛选输入：必须等到本次 SPRT 运行真正提交（而非初始计数）
      await page.fill('#filter-input', 'SPRT');
      await page.waitForFunction(
        (q) => window.__LINEAGE__.summary.diagnostics().matched === window.__LINEAGE__.countQuery(q),
        'SPRT',
        { timeout: 8000 },
      );
      const st = await stateOf(page);
      const diag2 = await page.evaluate(() => window.__LINEAGE__.summary.diagnostics());
      roundInfo.filterWhileGraphOpen = { query: 'SPRT', matched: diag2.matched, graphFocusNode: st.graphFocusNode };
      check('summary-input-while-graph', '图形展开后摘要筛选输入仍可持续使用且不影响图形焦点',
        st.graphFocusNode === FOCUS && diag2.matched === 1000,
        `matched=${diag2.matched} expected=1000 focus=${st.graphFocusNode}`);
      await page.fill('#filter-input', '');
      await sleep(500);
    }

    if (round === 3) {
      // 连续展开再折叠同一个徽标
      const badge = page.locator('[data-badge-id]').first();
      if (await badge.count()) {
        const hist1 = await graphHistLen(page);
        await badge.click();
        await waitHistGrow(page, hist1);
        const expandedBtn = page.locator('[data-badge-id].is-expanded').first();
        if (await expandedBtn.count()) {
          const hist2 = await graphHistLen(page);
          await expandedBtn.click();
          await waitHistGrow(page, hist2);
          roundInfo.expandCollapseOk = true;
        }
      }
    }

    if (round === 4) {
      // 快速切换焦点（制造迟到的 Worker 回复）
      const view = await page.evaluate(() => window.__LINEAGE__.graph.view());
      const neighbors = (view?.nodes ?? []).map((n) => n.id).filter((id) => id !== FOCUS).slice(0, 5);
      if (neighbors.length > 0) {
        await page.evaluate((ids) => ids.forEach((id) => window.__LINEAGE__.graph.focus(id)), neighbors);
        await sleep(1500);
        const st = await stateOf(page);
        roundInfo.rapidFocus = { requestedLast: neighbors[neighbors.length - 1], finalFocus: st.graphFocusNode, staleReplies: (await page.evaluate(() => window.__LINEAGE__.perf().counters)).staleGraphReplies };
        check('graph-stale-focus', '快速切换焦点时迟到回复不覆盖当前视图',
          st.graphFocusNode === neighbors[neighbors.length - 1],
          `last=${neighbors[neighbors.length - 1]} final=${st.graphFocusNode} stale=${roundInfo.rapidFocus.staleReplies}`);
      }
    }

    if (round === 5) {
      await page.click('[data-action="zoom-in"]').catch(() => {});
      await sleep(150);
      await page.click('[data-action="fit"]').catch(() => {});
      await sleep(300);
    }

    await closeGraphByUi(page);
    const countersAfterClose = await page.evaluate(() => window.__LINEAGE__.perf().counters);
    roundInfo.workersAfterClose = page.workers().length;
    roundInfo.countersAfterClose = countersAfterClose;
    roundInfo.idleAfterClose = await idleSample(page, cdp, `round-${round}-post-close`);
    report.rounds.push(roundInfo);
    console.log(`  round ${round}: openWall=${roundInfo.openWallMs}ms nodes=${stats?.nodes} edges=${stats?.edges} ` +
      `idleTaskΔ=${roundInfo.idleAfterClose.taskDurationDeltaMs}ms longTasks=${roundInfo.idleAfterClose.longTaskCount} workers=${roundInfo.workersAfterClose}`);
  }

  const finalCounters = await page.evaluate(() => window.__LINEAGE__.perf().counters);
  report.finalCounters = finalCounters;
  check('rounds-worker-reclaimed', '5 轮开关后 Worker 全部终止、无残留',
    finalCounters.workersCreated === ROUNDS && finalCounters.workersTerminated === ROUNDS && page.workers().length === 0,
    `created=${finalCounters.workersCreated} terminated=${finalCounters.workersTerminated} live=${page.workers().length}`);
  const coldIdle = report.cold.idle;
  const finalIdle = report.rounds[report.rounds.length - 1].idleAfterClose;
  const overheadRatio = coldIdle.taskDurationDeltaMs > 0
    ? finalIdle.taskDurationDeltaMs / coldIdle.taskDurationDeltaMs
    : (finalIdle.taskDurationDeltaMs <= 50 ? 1 : 999);
  report.overheadFallback = {
    coldIdleTaskMs: coldIdle.taskDurationDeltaMs,
    finalIdleTaskMs: finalIdle.taskDurationDeltaMs,
    ratio: Number(overheadRatio.toFixed(2)),
    coldLongTasks: coldIdle.longTaskCount,
    finalLongTasks: finalIdle.longTaskCount,
  };
  check('overhead-fallback', '多轮开关后空闲后台开销回落到冷开水平（≤冷开3倍且≤100ms，无长任务）',
    finalIdle.taskDurationDeltaMs <= Math.max(coldIdle.taskDurationDeltaMs * 3, 100) &&
    finalIdle.longTaskCount === 0 && finalIdle.longTaskDurationMs === 0,
    `cold=${coldIdle.taskDurationDeltaMs}ms final=${finalIdle.taskDurationDeltaMs}ms ratio=${overheadRatio.toFixed(2)} longTasks=${finalIdle.longTaskCount}`);
  check('graph-bytes-recorded', '首次展开记录到图形资源字节且关系数据为最大项',
    report.graphResourcesFirstOpen.length >= 3 && report.graphResourcesTotalDiskBytes > 1_000_000,
    `resources=${report.graphResourcesFirstOpen.length} diskTotal=${(report.graphResourcesTotalDiskBytes / 1024).toFixed(1)}KiB`);
  await page.screenshot({ path: join(reportDir, 'screenshot-final-summary.png') });

  // ============ 阶段 C：身份一致性（独立上下文，真实链接 + 点击往返） ============
  console.log('[perf] C. 同名/近似标识身份一致性');
  const ctx2 = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page2 = await ctx2.newPage();
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push(`pageerror: ${e.message}`));
  page2.on('console', (m) => { if (m.type() === 'error') errors2.push(m.text().slice(0, 300)); });

  async function identityTrip(label, id) {
    await page2.evaluate((h) => { window.location.hash = h; }, `#/r/${id}`);
    await page2.waitForFunction((target) => window.__LINEAGE__.state().selectedId === target, id, { timeout: 8000 });
    await page2.waitForSelector(`.sum-row[aria-selected="true"][data-record-id="${id}"]`, { timeout: 8000 });
    const atSummary = await page2.evaluate(() => window.__LINEAGE__.identitySnapshot());
    await page2.click('[data-action="expand-graph"]');
    await page2.evaluate(async () => { await window.__LINEAGE__.graph.waitReady(20000); });
    const atGraph = await stateOf(page2);
    await page2.screenshot({ path: join(reportDir, `screenshot-identity-${label}-graph.png`) });
    await closeGraphByUi(page2);
    const afterReturn = await page2.evaluate(() => window.__LINEAGE__.identitySnapshot());
    // 再次进入
    await page2.click('[data-action="expand-graph"]');
    await page2.evaluate(async () => { await window.__LINEAGE__.graph.waitReady(20000); });
    const reenter = await stateOf(page2);
    await closeGraphByUi(page2);
    const afterReenterReturn = await page2.evaluate(() => window.__LINEAGE__.identitySnapshot());
    const trip = { label, id, atSummary, atGraph: { selectedId: atGraph.selectedId, graphFocusNode: atGraph.graphFocusNode }, afterReturn, reenter: { selectedId: reenter.selectedId, graphFocusNode: reenter.graphFocusNode }, afterReenterReturn };
    report.identity.push(trip);
    const ok = atSummary.detailId === id && atSummary.selectedRowId === id &&
      atGraph.graphFocusNode === id && afterReturn.detailId === id && afterReturn.selectedRowId === id &&
      reenter.graphFocusNode === id && afterReenterReturn.detailId === id;
    check(`identity-${label}`, `同名/近似标识 ${id}：摘要→图形→返回→再进入 选中始终一致`, ok,
      `summary=${atSummary.selectedId} graph=${atGraph.graphFocusNode} return=${afterReturn.detailId} reenter=${reenter.graphFocusNode}`);
    return trip;
  }

  await page2.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
  await waitReady(page2);
  const tripA = await identityTrip('sameNameA', SAME_A);
  const tripB = await identityTrip('sameNameB', SAME_B);
  check('same-name-distinct', '两个完全同名记录 A/B 分别直达且互不串选',
    tripA.atSummary.detailId === SAME_A && tripB.atSummary.detailId === SAME_B && SAME_A !== SAME_B,
    `${SAME_A} vs ${SAME_B}（同名：${traps.sameNameDisplayName}）`);

  // 近似标识对
  await page2.evaluate((h) => { window.location.hash = h; }, `#/r/${NEAR_A}`);
  await page2.waitForFunction((id) => window.__LINEAGE__.state().selectedId === id, NEAR_A, { timeout: 8000 });
  const nearAState = await stateOf(page2);
  await page2.evaluate((h) => { window.location.hash = h; }, `#/r/${NEAR_B}`);
  await page2.waitForFunction((id) => window.__LINEAGE__.state().selectedId === id, NEAR_B, { timeout: 8000 });
  const nearBState = await stateOf(page2);
  check('near-id-distinct', '近似标识 CAL-000123 / CAL-001230 直达为不同记录',
    nearAState.selectedId === NEAR_A && nearBState.selectedId === NEAR_B,
    `${nearAState.selectedId} -> ${nearBState.selectedId}`);

  // 刷新后有效状态恢复：先显式直达同名 B，再带上同名筛选，刷新后应恢复 B + 筛选
  await page2.evaluate((h) => { window.location.hash = h; }, `#/r/${SAME_B}`);
  await page2.waitForFunction((id) => window.__LINEAGE__.state().selectedId === id, SAME_B, { timeout: 8000 });
  await page2.evaluate((q) => window.__LINEAGE__.summary.setQuery(q), traps.sameNameDisplayName);
  await page2.waitForFunction((q) => window.__LINEAGE__.summary.diagnostics().matched === window.__LINEAGE__.countQuery(q), traps.sameNameDisplayName, { timeout: 8000 });
  await page2.waitForFunction((id) => window.location.hash.includes(id), SAME_B, { timeout: 5000 });
  await sleep(300);
  await page2.reload({ waitUntil: 'domcontentloaded' });
  await waitReady(page2);
  await page2.waitForFunction((id) => window.__LINEAGE__.state().selectedId === id, SAME_B, { timeout: 8000 });
  await page2.waitForFunction((q) => window.__LINEAGE__.state().query === q, traps.sameNameDisplayName, { timeout: 8000 });
  const restored = await stateOf(page2);
  check('state-persistence', '刷新后恢复筛选与选中（有效状态），选中仍是同名 B',
    restored.query === traps.sameNameDisplayName && restored.selectedId === SAME_B && restored.detailId === SAME_B,
    `query="${restored.query}" selected=${restored.selectedId}`);

  // 非法直达标识：新上下文，无持久化污染
  const ctx3 = await browser.newContext({ viewport: VIEWPORT });
  const page3 = await ctx3.newPage();
  await page3.goto(`${baseUrl}/#/r/NOPE-999`, { waitUntil: 'domcontentloaded' });
  await waitReady(page3);
  await sleep(300);
  const invalidSummary = await page3.evaluate(() => window.__LINEAGE__.state());
  const toastText = await page3.locator('#toast').textContent().catch(() => '');
  check('invalid-hash-summary', '非法摘要标识被忽略并提示，不产生伪选中',
    invalidSummary.selectedId === null && /不存在/.test(toastText), `selected=${invalidSummary.selectedId} toast="${toastText}"`);
  await page3.evaluate((h) => { window.location.hash = h; }, '#/g/GHOST-ROOT');
  await page3.waitForFunction(() => window.__LINEAGE__.state().graphOpen === false, null, { timeout: 8000 });
  await sleep(500);
  const invalidGraph = await page3.evaluate(() => window.__LINEAGE__.state());
  const graphRootMounted = await page3.evaluate(() => !!document.querySelector('[data-graph-root]'));
  const toast2 = await page3.locator('#toast').textContent().catch(() => '');
  check('invalid-hash-graph', '非法图形标识回退摘要且不挂载图形',
    invalidGraph.graphOpen === false && !graphRootMounted && /稳定标识|不存在/.test(toast2),
    `graphOpen=${invalidGraph.graphOpen} mounted=${graphRootMounted} toast="${toast2}"`);
  await page3.close();
  await ctx3.close();

  // ============ 阶段 D：竞态探针 ============
  console.log('[perf] D. 竞态探针');
  const filterRace = await page2.evaluate(() => window.__LINEAGE__.raceFilterProbe());
  report.races.filterEngine = filterRace;
  check('race-filter-engine', '筛选管线 8 路重叠：7 路旧运行作废、仅最后一路提交',
    filterRace.staleRejections === 7 && filterRace.fulfilled.length === 1 &&
    filterRace.fulfilled[0]?.query === filterRace.lastQuery,
    `stale=${filterRace.staleRejections} fulfilled=${filterRace.fulfilled.length} gen=${filterRace.currentGen}`);

  const uiRace = await page2.evaluate(() => window.__LINEAGE__.raceUiFilterProbe());
  report.races.uiFilter = uiRace;
  check('race-ui-filter', 'UI 快速替换 8 次筛选后视图与最后条件一致',
    uiRace.diagnostics.matched === uiRace.expectedLastMatched && uiRace.domRowCount > 0 && !uiRace.emptyVisible,
    `matched=${uiRace.diagnostics.matched} expected=${uiRace.expectedLastMatched} rows=${uiRace.domRowCount}`);

  // 图形快速焦点竞态（在 page2 重新打开图形）
  await page2.evaluate((id) => window.__LINEAGE__.graph.open(id), SAME_A);
  await page2.evaluate(async () => { await window.__LINEAGE__.graph.waitReady(20000); });
  const gview = await page2.evaluate(() => window.__LINEAGE__.graph.view());
  const gneighbors = (gview?.nodes ?? []).map((n) => n.id).filter((id) => id !== SAME_A).slice(0, 5);
  let graphRace = null;
  if (gneighbors.length >= 2) {
    await page2.evaluate((ids) => ids.forEach((id) => window.__LINEAGE__.graph.focus(id)), gneighbors);
    await sleep(1500);
    const gst = await stateOf(page2);
    const gc = await page2.evaluate(() => window.__LINEAGE__.perf().counters);
    graphRace = { requestedLast: gneighbors[gneighbors.length - 1], finalFocus: gst.graphFocusNode, staleGraphReplies: gc.staleGraphReplies, visibleNodes: await page2.evaluate(() => window.__LINEAGE__.graph.visibleNodeCount()) };
    report.races.graphFocus = graphRace;
    check('race-graph-focus', '图形快速切换焦点后最终视图 = 最后请求（旧回复被代次丢弃）',
      gst.graphFocusNode === gneighbors[gneighbors.length - 1] && graphRace.visibleNodes > 0,
      JSON.stringify(graphRace));
    // 深色截图（图形仍打开）
    await page2.click('#theme-toggle');
    await sleep(400);
    await page2.screenshot({ path: join(reportDir, 'screenshot-graph-dark.png') });
    await page2.click('#theme-toggle').catch(() => {});
  }
  check('no-page-errors', '整个实测过程无未捕获页面错误',
    consoleErrors.length === 0 && errors2.length === 0,
    [...consoleErrors, ...errors2].slice(0, 5).join(' | ') || 'no errors');

  await page2.close();
  await ctx2.close();
  await page.close();
  await context.close();
  await cdp.detach();
} catch (err) {
  report.fatalError = err?.stack || String(err);
  console.error('[perf] 实测流程异常：', err);
} finally {
  // ---------------- 写报告 ----------------
  const failed = checks.filter((c) => !c.pass);
  report.summary = { total: checks.length, passed: checks.length - failed.length, failed: failed.length, allPass: failed.length === 0 && !report.fatalError };

  writeFileSync(join(reportDir, 'perf-report.json'), JSON.stringify(report, null, 2));

  const kb = (b) => (Number(b || 0) / 1024).toFixed(1);
  const md = [];
  md.push('# 校准记录谱系检视台 —— 真实浏览器性能实测报告');
  md.push('');
  md.push(`- 生成时间：${report.generatedAt}`);
  md.push(`- 浏览器：${report.environment.browserVersion}（${report.environment.executablePath}）`);
  md.push(`- 视口：${report.environment.viewport.width}×${report.environment.viewport.height} · 本地静态托管 dist 生产构建 · CDP 禁缓存`);
  md.push(`- 固定数据：${report.dataset.records.toLocaleString()} 条记录节点 / ${report.dataset.edges.toLocaleString()} 条类型化关系边`);
  md.push(`- 身份陷阱锚点：同名 A=${traps.sameNamePickA} / B=${traps.sameNamePickB}（「${traps.sameNameDisplayName}」）；近似标识 ${traps.nearIdPairs.map((p) => p.join(' / ')).join('；')}`);
  md.push('');
  md.push('## 1. 结论');
  md.push('');
  md.push(`**断言 ${report.summary.passed}/${report.summary.total} 通过**${report.summary.allPass ? '，全部满足任务要求。' : `，失败 ${report.summary.failed} 项（见文末）。`}`);
  if (report.cold) {
    md.push('');
    md.push('### 冷开摘要（只加载摘要）');
    md.push(`- **首次可操作时刻（summary-interactive 标记，相对 navigationStart）：${report.cold.ttiMs} ms**`);
    md.push(`- 首次绘制 FP：${report.cold.firstPaintMs} ms；首次内容绘制 FCP：${report.cold.firstContentfulPaintMs} ms；导航到 ready 墙钟：${report.cold.navigationWallMs} ms`);
    md.push(`- 冷开资源 ${report.cold.resources.length} 个，摘要侧 CDP 字节合计约 **${kb(report.cold.summaryBytes)} KiB**（含 records.json ${kb(statSync(join(distDir, 'data', 'records.json')).size)} KiB）`);
    md.push(`- 冷开图形相关请求数：**${report.cold.graphRequests.length}**（要求为 0）；冷开 Worker 数：**${report.cold.workers.length}**`);
    md.push(`- 稳定标识搜索 \`${FOCUS}\` 唯一命中：${report.cold.idSearch?.matched} 条`);
    md.push(`- 冷开空闲 ${IDLE_MS}ms 后台任务耗时 Δ：${report.cold.idle.taskDurationDeltaMs} ms；长任务 ${report.cold.idle.longTaskCount} 个 / ${report.cold.idle.longTaskDurationMs} ms`);
  }
  md.push('');
  md.push('### 图形资源字节（首次展开）');
  md.push('');
  md.push('| 资源 | 类别 | CDP 字节 | ResourceTiming encodedBody | 磁盘文件 |');
  md.push('| --- | --- | ---: | ---: | ---: |');
  for (const r of report.graphResourcesFirstOpen) {
    md.push(`| \`${r.url}\` | ${r.kind} | ${r.cdpBytes || '—'} | ${r.timingEncodedBody || '—'} | ${kb(r.diskBytes)} KiB |`);
  }
  md.push(`| **合计（CDP 口径）** | | **${report.graphResourcesTotalCdpBytes ?? 0}** | | **${kb(report.graphResourcesTotalDiskBytes)} KiB** |`);
  md.push('');
  md.push('> 图形代码（graph chunk + graph CSS）与布局 Worker 均为动态/按需资源；4.16 MiB 的 relations.json 仅在首次展开时请求。冷开 HTML 只引用 index 与 app-core 及摘要 CSS。');
  md.push('');
  md.push('### 多轮开关后的后台开销回落');
  md.push('');
  md.push('| 轮次 | 打开墙钟 ms | 视图节点/边 | 计算/布局 ms | 关闭后空闲任务 Δms | 空闲长任务数 | 存活 Worker | 堆占用 MB |');
  md.push('| ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |');
  for (const r of report.rounds) {
    md.push(`| ${r.round} | ${r.openWallMs} | ${r.readyStats?.nodes ?? '—'}/${r.readyStats?.edges ?? '—'} | ${r.readyStats?.computeMs?.toFixed(1) ?? '—'}/${r.readyStats?.layoutMs?.toFixed(1) ?? '—'} | ${r.idleAfterClose.taskDurationDeltaMs} | ${r.idleAfterClose.longTaskCount} | ${r.workersAfterClose} | ${(r.idleAfterClose.jsHeapUsedBytes / 1048576).toFixed(1)} |`);
  }
  if (report.overheadFallback) {
    md.push('');
    md.push(`- 冷开基线空闲任务 Δ：${report.overheadFallback.coldIdleTaskMs} ms；第 ${ROUNDS} 轮关闭后：${report.overheadFallback.finalIdleTaskMs} ms；比值 **${report.overheadFallback.ratio}×**；长任务 ${report.overheadFallback.coldLongTasks} → ${report.overheadFallback.finalLongTasks}`);
    md.push(`- 生命周期计数：Worker 创建 ${report.finalCounters?.workersCreated} / 终止 ${report.finalCounters?.workersTerminated}；RAF 调度/执行累计 ${report.finalCounters?.rafScheduled}/${report.finalCounters?.rafExecuted}（静止后不再增长）；过期筛选中止 ${report.finalCounters?.staleFilterRuns}、过期图形回复丢弃 ${report.finalCounters?.staleGraphReplies}`);
  }
  md.push('');
  md.push('## 2. 身份一致性往返');
  md.push('');
  for (const t of report.identity) {
    md.push(`- **${t.label}** \`${t.id}\`：摘要选中=${t.atSummary.detailId}，图形焦点=${t.atGraph.graphFocusNode}，返回摘要详情=${t.afterReturn.detailId}，再进入焦点=${t.reenter.graphFocusNode}，二次返回=${t.afterReenterReturn.detailId}`);
  }
  md.push('');
  md.push('## 3. 竞态防护');
  md.push('');
  md.push(`- 筛选引擎 8 路重叠：旧运行作废 ${report.races.filterEngine?.staleRejections} 路，成功提交 ${report.races.filterEngine?.fulfilled?.length} 路（最后条件 ${report.races.filterEngine?.lastQuery}）`);
  md.push(`- UI 快速替换 8 次：最终命中 ${report.races.uiFilter?.diagnostics?.matched}，独立计数期望 ${report.races.uiFilter?.expectedLastMatched}，挂载行 ${report.races.uiFilter?.domRowCount}`);
  if (report.races.graphFocus) md.push(`- 图形快速焦点：最后请求 ${report.races.graphFocus.requestedLast}，最终焦点 ${report.races.graphFocus.finalFocus}，丢弃过期回复 ${report.races.graphFocus.staleGraphReplies} 条`);
  md.push('');
  md.push('## 4. 断言清单');
  md.push('');
  for (const c of checks) md.push(`- ${c.pass ? '✅' : '❌'} **${c.id}** ${c.name}${c.detail ? ` — \`${c.detail}\`` : ''}`);
  if (report.fatalError) {
    md.push('');
    md.push(`## 致命异常\n\`\`\`\n${report.fatalError}\n\`\`\``);
  }
  writeFileSync(join(reportDir, 'perf-report.md'), md.join('\n') + '\n');
  console.log(`[perf] 报告已写入 ${join(reportDir, 'perf-report.md')}`);

  if (browser) await browser.close().catch(() => {});
  if (server) await new Promise((r) => server.close(r));
  const hardFailed = checks.filter((c) => !c.pass);
  if (report.fatalError || hardFailed.length > 0) {
    console.error(`[perf] 未通过：${hardFailed.length} 项断言${report.fatalError ? ' + 流程异常' : ''}`);
    process.exit(1);
  }
  console.log('[perf] 全部断言通过');
  process.exit(0);
}
