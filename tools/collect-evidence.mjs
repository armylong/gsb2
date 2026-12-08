#!/usr/bin/env node
/* ============================================================
 * collect-evidence.mjs —— 用系统真实 Chrome 采集组件试验台证据
 *
 * 产出（evidence/）：
 *   har/compare-{before,after}-run{1..3}.har     初始加载资源瀑布 HAR
 *   har/slow-open.har / har/race-switch.har / har/bounce.har
 *   network-*.json                               CDP 原始网络/CSS 事件
 *   style-trace-slow.json / race-switch.json / bounce.json
 *   shots/*.png                                  真实 Chrome 截图序列
 *   waterfall.html + shots/waterfall.png         前后初始瀑布对照图
 *   style-trace.html + shots/style-trace.png     竞速样式轨迹图
 *   metrics.json / assertions.json               全部指标与断言结果
 *   REPORT.md                                    中文证据报告
 *
 * 用法：node tools/collect-evidence.mjs   （会自动拉起 tools/server.mjs）
 * 环境：CHROME_PATH 可指定 Chrome；BENCH_BASE_URL 可复用已在跑的服务；
 *       BENCH_RUNS 可改对比重复次数（默认 3）。
 * ============================================================ */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { renderReport } from './render-report.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EVID = join(ROOT, 'evidence');
const SHOTS = join(EVID, 'shots');
const HAR_DIR = join(EVID, 'har');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.BENCH_PORT || 8123);
const BASE = process.env.BENCH_BASE_URL || `http://127.0.0.1:${PORT}`;
const RUNS = Number(process.env.BENCH_RUNS || 3);
const THROTTLE = { latency: 250, downloadThroughput: 300 * 1024, uploadThroughput: 300 * 1024 }; // ~2.4Mbps + 250ms RTT

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (arr) => {
  const a = [...arr].filter((x) => typeof x === 'number').sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2 * 10) / 10;
};
const fmt = (n) => (n == null ? '—' : (Math.round(n * 10) / 10).toLocaleString('zh-CN'));
const shortUrl = (u) => {
  try { const x = new URL(u); return x.pathname.replace(/^\/(web\/)?/, '/') + (x.search ? '?' + x.searchParams.toString() : ''); } catch { return u; }
};
const fileBytes = async (p) => (await stat(p)).size;

await mkdir(SHOTS, { recursive: true });
await mkdir(HAR_DIR, { recursive: true });

/* ---------------- 服务器拉起/复用 ---------------- */
async function ensureServer() {
  if (process.env.BENCH_BASE_URL) return { child: null };
  try {
    const r = await fetch(BASE + '/favicon.svg');
    if (r.ok) { console.log('[collect] 复用已运行的服务器', BASE); return { child: null }; }
  } catch { /* 未运行则拉起 */ }
  const child = spawn(process.execPath, [join(ROOT, 'tools/server.mjs'), String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', (d) => process.stdout.write('[server] ' + d));
  child.stderr.on('data', (d) => process.stderr.write('[server-err] ' + d));
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/'); if (r.ok) { console.log('[collect] 已拉起服务器', BASE); return { child }; } } catch { /* wait */ }
    await sleep(100);
  }
  throw new Error('服务器启动超时');
}
const serverHandle = await ensureServer();
process.on('exit', () => serverHandle.child && serverHandle.child.kill());

/* ---------------- CDP 录制器：网络瀑布 + CSS 样式表挂载 ---------------- */
async function startRecording(page) {
  const client = await page.target().createCDPSession();
  await client.send('Network.enable');
  await client.send('DOM.enable'); // CSS 域依赖 DOM 域
  await client.send('CSS.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  const recs = new Map();
  const list = [];
  const cssEvents = [];
  const clock = { t0: null };
  const nodeT0 = performance.now();

  client.on('Network.requestWillBeSent', (e) => {
    if (clock.t0 === null) clock.t0 = e.timestamp;
    const rec = {
      requestId: e.requestId, url: e.request.url, method: e.request.method,
      type: e.type || 'Other',
      start: (e.timestamp - clock.t0) * 1000,
      wallTime: e.wallTime,
      status: null, mime: null, responseStart: null, finish: null,
      encoded: 0, failed: null, requestHeaders: e.request.headers || {}
    };
    recs.set(e.requestId, rec);
    list.push(rec);
  });
  client.on('Network.responseReceived', (e) => {
    const r = recs.get(e.requestId);
    if (!r) return;
    r.status = e.response.status;
    r.mime = e.response.mimeType;
    r.responseStart = (e.timestamp - clock.t0) * 1000;
    r.responseHeaders = e.response.headers || {};
  });
  client.on('Network.loadingFinished', (e) => {
    const r = recs.get(e.requestId);
    if (!r) return;
    r.finish = (e.timestamp - clock.t0) * 1000;
    r.encoded = e.encodedDataLength || 0;
  });
  client.on('Network.loadingFailed', (e) => {
    const r = recs.get(e.requestId);
    if (!r) return;
    r.failed = e.errorText || 'failed';
    r.finish = (e.timestamp - clock.t0) * 1000;
  });
  client.on('CSS.styleSheetAdded', (e) => cssEvents.push({
    nodeAtMs: Math.round((performance.now() - nodeT0) * 10) / 10,
    origin: e.header.origin, sourceURL: e.header.sourceURL || '',
    title: e.header.title || '', disabled: !!e.header.disabled, sheetId: e.header.styleSheetId
  }));
  client.on('CSS.styleSheetRemoved', (e) => cssEvents.push({
    nodeAtMs: Math.round((performance.now() - nodeT0) * 10) / 10, removed: true, sheetId: e.header && e.header.styleSheetId
  }));
  return { client, list, cssEvents };
}

function toHar(list, pageUrl) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'gsb2-49425-bench-evidence', version: '1.0' },
      pages: [{ startedDateTime: new Date().toISOString(), id: 'bench', title: pageUrl }],
      entries: list.map((r) => ({
        startedDateTime: r.wallTime ? new Date(r.wallTime * 1000).toISOString() : new Date().toISOString(),
        time: r.finish != null ? Math.max(0, Math.round(r.finish - r.start)) : null,
        request: {
          method: r.method, url: r.url, httpVersion: 'HTTP/1.1',
          headers: Object.entries(r.requestHeaders).map(([name, value]) => ({ name, value })),
          queryString: [], cookies: [], headersSize: -1, bodySize: 0
        },
        response: {
          status: r.status || 0, statusText: '', httpVersion: 'HTTP/1.1',
          headers: Object.entries(r.responseHeaders || {}).map(([name, value]) => ({ name, value })),
          cookies: [], content: { size: r.encoded, mimeType: r.mime || '' },
          redirectURL: '', headersSize: -1, bodySize: r.encoded
        },
        cache: {},
        timings: {
          send: 0,
          wait: r.responseStart != null ? Math.round(r.responseStart - r.start) : 0,
          receive: r.finish != null && r.responseStart != null ? Math.round(r.finish - r.responseStart) : 0
        },
        _resourceType: r.type,
        _bench: {
          startMs: Math.round(r.start * 100) / 100,
          responseStartMs: r.responseStart != null ? Math.round(r.responseStart * 100) / 100 : null,
          finishMs: r.finish != null ? Math.round(r.finish * 100) / 100 : null,
          encodedDataLength: r.encoded, failed: r.failed
        }
      }))
    }
  };
}

async function dumpTrace(page) {
  return page.evaluate(() => JSON.parse(JSON.stringify(window.__BENCH_TRACE__ || null)));
}

async function auditCssScope(page, kind) {
  return page.evaluate((kind) => {
    const violations = [];
    const sheets = [];
    for (const sheet of Array.from(document.styleSheets)) {
      const href = sheet.href || '';
      if (!href.includes('/explain/' + kind + '/')) continue;
      sheets.push(href);
      let rules;
      try { rules = sheet.cssRules; } catch (e) { violations.push({ href, error: String(e) }); continue; }
      const walk = (ruleList) => {
        for (const rule of Array.from(ruleList)) {
          // 只审计普通样式规则（STYLE_RULE=1）；@media(4)/@supports(12) 递归；
          // @keyframes(7) 等规则的 from/to 不是元素选择器，跳过
          if (rule.type === 1 && rule.selectorText) {
            for (const sel of rule.selectorText.split(',')) {
              const s = sel.trim();
              if (!s.includes('[data-explain-panel="' + kind + '"]')) violations.push({ href, selector: s });
            }
          } else if ((rule.type === 4 || rule.type === 12) && rule.cssRules && rule.cssRules.length) {
            walk(rule.cssRules);
          }
        }
      };
      walk(rules);
    }
    return { kind, sheetCount: sheets.length, sheets, violations };
  }, kind);
}

/* ---------------- 竞速轨迹断言 ---------------- */
function assertRaceTrace(trace, opts = {}) {
  const violations = [];
  const base = trace.baseline || {};
  const events = trace.events || [];
  const openThermal = events.find((e) => e.type === 'open' && e.kind === 'thermal');
  const raceStart = openThermal ? openThermal.t : 0;
  const lightToggleEvt = events.find((e) => e.type === 'light-note:toggle');
  const lightT = lightToggleEvt ? lightToggleEvt.t : -1;

  const titleStyles = new Set();
  const chipStyles = new Set();
  const borderStyles = new Set();
  let samplesUsed = 0;
  let lightBadSamples = 0;

  for (const s of trace.samples || []) {
    if (s.t < raceStart - 60) continue;
    samplesUsed++;
    if (s.sumThermalTitle && base.sumThermalTitle) {
      const got = s.sumThermalTitle; const exp = base.sumThermalTitle;
      titleStyles.add(JSON.stringify(got));
      for (const k of ['font-size', 'font-weight', 'color', 'letter-spacing']) {
        if (got[k] !== exp[k]) violations.push({ check: 'summary-thermal-title:' + k, expected: exp[k], actual: got[k], t: s.t });
      }
    }
    if (s.sumThermalChip && base.sumThermalChip) {
      chipStyles.add(JSON.stringify(s.sumThermalChip));
      for (const k of ['font-size', 'color', 'background-color', 'border-radius']) {
        // 基线未采集的键不参与比对（避免 undefined 误报）
        if (base.sumThermalChip[k] == null) continue;
        if (s.sumThermalChip[k] !== base.sumThermalChip[k]) {
          // hover 不改 chip；任何差异都算串样式
          violations.push({ check: 'summary-thermal-chip:' + k, expected: base.sumThermalChip[k], actual: s.sumThermalChip[k], t: s.t });
        }
      }
    }
    if (s.sumThermalRow && base.sumThermalRow) {
      borderStyles.add(JSON.stringify({ w: s.sumThermalRow['border-left-width'], c: s.sumThermalRow['border-left-color'] }));
      if (s.sumThermalRow['border-left-width'] !== base.sumThermalRow['border-left-width'])
        violations.push({ check: 'summary-thermal-row:border-left-width', expected: base.sumThermalRow['border-left-width'], actual: s.sumThermalRow['border-left-width'], t: s.t });
      if (s.sumThermalRow['border-left-color'] !== base.sumThermalRow['border-left-color'])
        violations.push({ check: 'summary-thermal-row:border-left-color', expected: base.sumThermalRow['border-left-color'], actual: s.sumThermalRow['border-left-color'], t: s.t });
    }
    if (lightT >= 0 && s.t >= lightT - 30 && !s.lightOpen) lightBadSamples++;
  }
  if (lightBadSamples > 0) violations.push({ check: 'light-note-stayed-open', badSamples: lightBadSamples });

  const closeEvt = events.filter((e) => e.type === 'close').pop();
  const thermalCssLoad = events.find((e) => e.type === 'css:load' && e.kind === 'thermal');
  const thermalJsLoad = events.find((e) => e.type === 'js:load' && e.kind === 'thermal');
  const staleDiscards = events.filter((e) => e.type === 'mount:discarded-stale');
  const mounts = events.filter((e) => e.type === 'mount:complete').map((e) => ({ kind: e.kind, seq: e.seq, t: e.t }));

  return {
    scenario: opts.name || 'race',
    sampleCount: samplesUsed,
    distinctSummaryTitleStyles: [...titleStyles],
    distinctChipStyles: [...chipStyles],
    distinctRowBorderStyles: [...borderStyles],
    lightNoteRemainedOpen: lightBadSamples === 0 && lightT >= 0,
    lateThermalCssAfterClose: thermalCssLoad && closeEvt ? { cssLoadT: thermalCssLoad.t, closeT: closeEvt.t, lateByMs: Math.round((thermalCssLoad.t - closeEvt.t) * 10) / 10 } : null,
    lateThermalJsAfterClose: thermalJsLoad && closeEvt ? Math.round((thermalJsLoad.t - closeEvt.t) * 10) / 10 : null,
    staleDiscards: staleDiscards.map((e) => ({ kind: e.kind, seq: e.seq, currentSeq: e.currentSeq, activeKind: e.activeKind, t: e.t })),
    mounts,
    violations,
    pass: violations.length === 0 && staleDiscards.length >= (opts.expectStale || 1)
  };
}

/* ---------------- 浏览器启动 ---------------- */
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-features=AcceptCHFrame']
});
const chromeVersion = await browser.version();
console.log('[collect] 真实 Chrome：', chromeVersion, CHROME);

const metrics = {
  generatedAt: new Date().toISOString(),
  chrome: { version: chromeVersion, path: CHROME, headless: true },
  node: process.version,
  baseUrl: BASE,
  throttle: THROTTLE,
  runs: RUNS,
  compare: { before: [], after: [] },
  scenarios: {},
  cssScopeAudit: [],
  assertions: []
};

/* ---------------- 1) 前后初始加载对比（弱网，各 N 次） ---------------- */
async function compareRun(variant, i) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900, deviceScaleFactor: 1 });
  const rec = await startRecording(page);
  await rec.client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: THROTTLE.latency,
    downloadThroughput: THROTTLE.downloadThroughput,
    uploadThroughput: THROTTLE.uploadThroughput
  });
  const url = variant === 'before' ? BASE + '/legacy/' : BASE + '/';
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(url, { waitUntil: 'load', timeout: 90000 });
  await sleep(1500);
  const trace = await dumpTrace(page);
  const paints = await page.evaluate(() => performance.getEntriesByType('paint').map((e) => ({ name: e.name, t: Math.round(e.startTime * 100) / 100 })));
  await page.screenshot({ path: join(SHOTS, `compare-${variant}-run${i + 1}.png`) });

  await writeFile(join(HAR_DIR, `compare-${variant}-run${i + 1}.har`), JSON.stringify(toHar(rec.list, url), null, 2));
  await writeFile(join(EVID, `network-compare-${variant}-run${i + 1}.json`), JSON.stringify({ url, throttle: THROTTLE, list: rec.list, cssEvents: rec.cssEvents }, null, 2));

  const cssReqs = rec.list.filter((r) => r.type === 'Stylesheet' && !r.url.includes('favicon'));
  const cssDisk = variant === 'before' ? await fileBytes(join(ROOT, 'legacy/assets/all.css')) : await fileBytes(join(ROOT, 'web/assets/base.css'));
  const fcp = paints.find((p) => p.name === 'first-contentful-paint')?.t ?? null;
  const fp = paints.find((p) => p.name === 'first-paint')?.t ?? null;
  const result = {
    variant, run: i + 1, url,
    fcpMs: fcp, firstPaintMs: fp,
    summaryStyledVisibleMs: trace?.marks?.['summary-styled-visible'] ?? null,
    summaryVisibleMs: trace?.marks?.['summary-visible'] ?? null,
    windowLoadMs: trace?.marks?.['window-load'] ?? null,
    earlyMarkEvents: (trace?.events || []).filter((e) => e.type.startsWith('mark:')).map((e) => ({ type: e.type, t: e.t })),
    cssRequests: cssReqs.map((r) => ({ url: shortUrl(r.url), status: r.status, encodedBytes: r.encoded, startMs: Math.round(r.start * 10) / 10, finishMs: r.finish != null ? Math.round(r.finish * 10) / 10 : null })),
    cssDiskBytes: cssDisk,
    cssEncodedTotal: cssReqs.reduce((a, r) => a + (r.encoded || 0), 0),
    totalRequests: rec.list.length,
    totalEncodedBytes: rec.list.reduce((a, r) => a + (r.encoded || 0), 0),
    failedRequests: rec.list.filter((r) => r.failed).map((r) => ({ url: shortUrl(r.url), error: r.failed })),
    cssSheetAdded: rec.cssEvents.filter((e) => e.sourceURL.includes('.css')).map((e) => ({ source: shortUrl(e.sourceURL), atNodeMs: e.nodeAtMs })),
    pageErrors
  };
  await page.close();
  console.log(`[compare] ${variant} run${i + 1}: FCP=${fmt(fcp)}ms 摘要样式可见=${fmt(result.summaryStyledVisibleMs)}ms CSS磁盘=${cssDisk}B CDP编码=${result.cssEncodedTotal}B`);
  return result;
}

for (let i = 0; i < RUNS; i++) {
  metrics.compare.before.push(await compareRun('before', i));
  metrics.compare.after.push(await compareRun('after', i));
}
const summarize = (arr, key) => ({ values: arr.map((r) => r[key]), median: median(arr.map((r) => r[key])) });
metrics.compareSummary = {
  before: {
    firstPaint: summarize(metrics.compare.before, 'firstPaintMs'),
    fcp: summarize(metrics.compare.before, 'fcpMs'),
    summaryStyledVisible: summarize(metrics.compare.before, 'summaryStyledVisibleMs'),
    summaryVisible: summarize(metrics.compare.before, 'summaryVisibleMs'),
    cssDiskBytes: metrics.compare.before[0].cssDiskBytes,
    cssEncodedMedian: median(metrics.compare.before.map((r) => r.cssEncodedTotal))
  },
  after: {
    firstPaint: summarize(metrics.compare.after, 'firstPaintMs'),
    fcp: summarize(metrics.compare.after, 'fcpMs'),
    summaryStyledVisible: summarize(metrics.compare.after, 'summaryStyledVisibleMs'),
    summaryVisible: summarize(metrics.compare.after, 'summaryVisibleMs'),
    cssDiskBytes: metrics.compare.after[0].cssDiskBytes,
    cssEncodedMedian: median(metrics.compare.after.map((r) => r.cssEncodedTotal))
  }
};

/* ---------------- 2) 慢网打开解释：背景摘要可读 + 完整样式到达 ---------------- */
async function runSlowScenario() {
  const name = 'slow-open';
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900 });
  const rec = await startRecording(page);
  await page.evaluateOnNewDocument(() => { window.__BENCH_CONFIG__ = { delays: { thermal: 2600, insulation: 0 } }; });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__BENCH_TRACE__ && window.__BENCH_TRACE__.events.some((e) => e.type === 'app:ready'), { timeout: 10000 });
  await sleep(400);
  await page.screenshot({ path: join(SHOTS, `${name}-0-summary.png`) });

  await page.click('[data-open="thermal"]');
  await sleep(1100); // 资源延迟 2600ms，此刻应处于加载态
  const background = await page.evaluate(() => {
    const scrim = document.getElementById('drawerScrim');
    const scrimCs = getComputedStyle(scrim);
    const title = document.querySelector('.sum-row[data-item="thermal"] .sum-row__title');
    const titleCs = getComputedStyle(title);
    const row = document.querySelector('.sum-row[data-item="thermal"]');
    const rowCs = getComputedStyle(row);
    return {
      scrimBackground: scrimCs.backgroundColor,
      scrimOpacity: scrimCs.opacity,
      scrimDisplay: scrimCs.display,
      summaryTitleText: title.textContent.trim(),
      summaryTitleColor: titleCs.color,
      summaryTitleFontSize: titleCs.fontSize,
      summaryRowBorderLeft: `${rowCs.borderLeftWidth} ${rowCs.borderLeftColor}`,
      loadingVisible: !!document.querySelector('.loading-panel[data-loading-for="thermal"]'),
      drawerHidden: document.getElementById('explainDrawer').hidden
    };
  });
  await page.screenshot({ path: join(SHOTS, `${name}-1-loading-background-readable.png`) });

  await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'mount:complete' && e.kind === 'thermal'), { timeout: 15000 });
  await sleep(400);
  const complete = await page.evaluate(() => {
    const p = document.querySelector('[data-explain-panel="thermal"]');
    const cs = getComputedStyle(p);
    const badge = p.querySelector('.ex-thermal__severity-badge');
    const chartBars = p.querySelectorAll('.ex-thermal__bar').length;
    const steps = p.querySelectorAll('.ex-thermal__step').length;
    return {
      scope: p.getAttribute('data-explain-panel'),
      accent: cs.getPropertyValue('--ex-thermal-accent').trim(),
      animation: cs.animationName,
      badgeBackground: getComputedStyle(badge).backgroundImage.slice(0, 60),
      chartBars, steps,
      loadingGone: !document.querySelector('.loading-panel')
    };
  });
  await page.screenshot({ path: join(SHOTS, `${name}-2-thermal-top.png`) });
  await page.evaluate(() => { const b = document.getElementById('drawerBody'); b.scrollTop = b.scrollHeight; });
  await sleep(500);
  await page.screenshot({ path: join(SHOTS, `${name}-3-thermal-bottom.png`) });

  // 真实交互：点图表柱 + 勾选处置步骤，证明逻辑包已生效
  await page.evaluate(() => { document.getElementById('drawerBody').scrollTop = 0; });
  await sleep(200);
  await page.click('[data-explain-panel="thermal"] .ex-thermal__bar[data-idx="2"]');
  await page.click('[data-explain-panel="thermal"] .ex-thermal__step[data-step="0"]');
  await sleep(300);
  const interaction = await page.evaluate(() => ({
    chartSelected: !!document.querySelector('.ex-thermal__bar.is-selected[data-idx="2"]'),
    detailText: document.getElementById('thermalChartDetail').textContent.slice(0, 80),
    stepDone: document.querySelector('.ex-thermal__step[data-step="0"]').classList.contains('is-done'),
    progressText: document.getElementById('thermalProgressText').textContent
  }));

  const trace = await dumpTrace(page);
  const audit = await auditCssScope(page, 'thermal');
  await writeFile(join(EVID, `style-trace-${name}.json`), JSON.stringify(trace, null, 2));
  await writeFile(join(HAR_DIR, `${name}.har`), JSON.stringify(toHar(rec.list, BASE + '/'), null, 2));
  await writeFile(join(EVID, `network-${name}.json`), JSON.stringify({ list: rec.list, cssEvents: rec.cssEvents }, null, 2));
  await page.close();

  const keyEvents = (trace.events || []).filter((e) => ['open', 'css:request', 'css:load', 'js:request', 'js:load', 'mount:start', 'mount:complete'].includes(e.type) && (e.kind === 'thermal' || e.type === 'open')).map((e) => ({ type: e.type, kind: e.kind, t: e.t, delay: e.delay }));
  console.log(`[scenario] ${name}: 加载态背景摘要=${background.summaryTitleColor}/${background.summaryTitleFontSize} 完整挂载=${complete.scope} 交互=${JSON.stringify(interaction)}`);
  return { name, config: { delays: { thermal: 2600, insulation: 0 } }, background, complete, interaction, keyEvents, cssAudit: audit, pageErrors, network: rec.list.map((r) => ({ url: shortUrl(r.url), type: r.type, startMs: Math.round(r.start * 10) / 10, finishMs: r.finish != null ? Math.round(r.finish * 10) / 10 : null, encoded: r.encoded, status: r.status })) };
}
metrics.scenarios.slowOpen = await runSlowScenario();
metrics.cssScopeAudit.push(metrics.scenarios.slowOpen.cssAudit);

/* ---------------- 3) 竞速切换：A 慢 -> 切 B 快 -> 退回摘要，等 A 晚到 ---------------- */
async function runRaceScenario() {
  const name = 'race-switch';
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900 });
  const rec = await startRecording(page);
  await page.evaluateOnNewDocument(() => { window.__BENCH_CONFIG__ = { delays: { thermal: 2800, insulation: 450 } }; });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__BENCH_TRACE__ && window.__BENCH_TRACE__.events.some((e) => e.type === 'app:ready'), { timeout: 10000 });
  await sleep(300);

  // 先展开摘要区轻量说明，并在整个竞速过程中保持展开
  await page.click('#lightToggle');
  await sleep(250);

  await page.click('[data-open="thermal"]');                 // t0 打开慢的 A
  await sleep(420);
  await page.screenshot({ path: join(SHOTS, `${name}-1-thermal-loading.png`) });

  await page.click('[data-switch="insulation"]');           // 快速切到快的 B
  await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'mount:complete' && e.kind === 'insulation'), { timeout: 10000 });
  await sleep(350);
  const bStyle = await page.evaluate(() => {
    const p = document.querySelector('[data-explain-panel="insulation"]');
    const th = p.querySelector('.ex-ins__table th');
    return {
      scope: p.getAttribute('data-explain-panel'),
      accent: getComputedStyle(p).getPropertyValue('--ex-ins-accent').trim(),
      thBg: getComputedStyle(th).backgroundImage.slice(0, 50),
      rows: p.querySelectorAll('.ex-ins__table tbody tr').length
    };
  });
  await page.screenshot({ path: join(SHOTS, `${name}-2-insulation-mounted.png`) });

  await page.click('#drawerClose');                          // 退回摘要
  await sleep(280);
  const summaryAtReturn = await page.evaluate(() => {
    const t = document.querySelector('.sum-row[data-item="thermal"] .sum-row__title');
    const note = document.getElementById('lightNote');
    return {
      drawerHidden: document.getElementById('explainDrawer').hidden,
      lightNoteOpen: !note.hidden,
      titleFs: getComputedStyle(t).fontSize, titleColor: getComputedStyle(t).color,
      panelInDom: !!document.querySelector('[data-explain-panel]')
    };
  });
  await page.screenshot({ path: join(SHOTS, `${name}-3-back-to-summary.png`) });

  // 等慢 A 的 CSS/JS 晚到并被令牌丢弃
  await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'mount:discarded-stale' && e.kind === 'thermal'), { timeout: 12000 });
  await sleep(800);
  const afterLate = await page.evaluate(() => {
    const t = document.querySelector('.sum-row[data-item="thermal"] .sum-row__title');
    const i = document.querySelector('.sum-row[data-item="insulation"] .sum-row__title');
    return {
      drawerHidden: document.getElementById('explainDrawer').hidden,
      lightNoteOpen: !document.getElementById('lightNote').hidden,
      thermalTitle: { fs: getComputedStyle(t).fontSize, fw: getComputedStyle(t).fontWeight, color: getComputedStyle(t).color },
      insulationTitle: { fs: getComputedStyle(i).fontSize, color: getComputedStyle(i).color },
      panelInDom: !!document.querySelector('[data-explain-panel]'),
      explainSheets: Array.from(document.styleSheets).filter((s) => (s.href || '').includes('/explain/')).map((s) => ({ href: s.href, rules: (() => { try { return s.cssRules.length; } catch { return -1; } })() }))
    };
  });
  afterLate.explainSheets = afterLate.explainSheets.map((s) => ({ ...s, href: shortUrl(s.href) }));
  await page.screenshot({ path: join(SHOTS, `${name}-4-after-late-thermal.png`) });

  const trace = await dumpTrace(page);
  const assertion = assertRaceTrace(trace, { name, expectStale: 1 });
  const auditThermal = await auditCssScope(page, 'thermal');
  const auditInsulation = await auditCssScope(page, 'insulation');
  await writeFile(join(EVID, `style-trace-${name}.json`), JSON.stringify(trace, null, 2));
  await writeFile(join(EVID, `assertions-${name}.json`), JSON.stringify(assertion, null, 2));
  await writeFile(join(HAR_DIR, `${name}.har`), JSON.stringify(toHar(rec.list, BASE + '/'), null, 2));
  await writeFile(join(EVID, `network-${name}.json`), JSON.stringify({ list: rec.list, cssEvents: rec.cssEvents }, null, 2));
  await page.close();

  console.log(`[scenario] ${name}: B完整=${bStyle.scope}/${bStyle.accent} 退回摘要=${JSON.stringify(summaryAtReturn)} 断言${assertion.pass ? 'PASS' : 'FAIL'} 违规=${assertion.violations.length}`);
  return { name, config: { delays: { thermal: 2800, insulation: 450 } }, bStyle, summaryAtReturn, afterLate, assertion, cssAudit: [auditThermal, auditInsulation], pageErrors,
    network: rec.list.map((r) => ({ url: shortUrl(r.url), type: r.type, startMs: Math.round(r.start * 10) / 10, responseMs: r.responseStart != null ? Math.round(r.responseStart * 10) / 10 : null, finishMs: r.finish != null ? Math.round(r.finish * 10) / 10 : null, encoded: r.encoded, status: r.status })) };
}
metrics.scenarios.raceSwitch = await runRaceScenario();
metrics.assertions.push(metrics.scenarios.raceSwitch.assertion);
metrics.cssScopeAudit.push(...metrics.scenarios.raceSwitch.cssAudit);

/* ---------------- 4) 极速来回弹：A/B 都慢，打开->切->退，资源双双晚到 ---------------- */
async function runBounceScenario() {
  const name = 'bounce';
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900 });
  const rec = await startRecording(page);
  await page.evaluateOnNewDocument(() => { window.__BENCH_CONFIG__ = { delays: { thermal: 1700, insulation: 1400 } }; });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__BENCH_TRACE__.events.some((e) => e.type === 'app:ready'), { timeout: 10000 });
  await sleep(300);

  await page.click('[data-open="thermal"]');
  await sleep(260);
  await page.click('[data-switch="insulation"]');
  await sleep(260);
  await page.click('#drawerClose');
  // 两个包的资源都应在退回后才到达并被丢弃
  await page.waitForFunction(() => window.__BENCH_TRACE__.events.filter((e) => e.type === 'mount:discarded-stale').length >= 2, { timeout: 10000 });
  await sleep(700);
  await page.screenshot({ path: join(SHOTS, `${name}-final-summary.png`) });

  const trace = await dumpTrace(page);
  const assertion = assertRaceTrace(trace, { name, expectStale: 2 });
  await writeFile(join(EVID, `style-trace-${name}.json`), JSON.stringify(trace, null, 2));
  await writeFile(join(EVID, `assertions-${name}.json`), JSON.stringify(assertion, null, 2));
  await writeFile(join(HAR_DIR, `${name}.har`), JSON.stringify(toHar(rec.list, BASE + '/'), null, 2));
  await writeFile(join(EVID, `network-${name}.json`), JSON.stringify({ list: rec.list, cssEvents: rec.cssEvents }, null, 2));
  await page.close();
  console.log(`[scenario] ${name}: 过期丢弃=${assertion.staleDiscards.length} 断言${assertion.pass ? 'PASS' : 'FAIL'} 违规=${assertion.violations.length}`);
  return { name, config: { delays: { thermal: 1700, insulation: 1400 } }, assertion, pageErrors,
    network: rec.list.map((r) => ({ url: shortUrl(r.url), type: r.type, startMs: Math.round(r.start * 10) / 10, finishMs: r.finish != null ? Math.round(r.finish * 10) / 10 : null, encoded: r.encoded, status: r.status })) };
}
metrics.scenarios.bounce = await runBounceScenario();
metrics.assertions.push(metrics.scenarios.bounce.assertion);

/* ---------------- 5) 生成瀑布对照图 HTML 并用真实 Chrome 截图 ---------------- */
function waterfallPanelHtml(title, result, accent) {
  const rows = result.cssRequests.length ? result.cssRequests : [{ url: '(无样式请求)', startMs: 0, finishMs: 1, encodedBytes: 0, status: 200 }];
  const domain = Math.max(...rows.map((r) => r.finishMs || 0), 1);
  const bars = rows.map((r) => {
    const left = (r.startMs / domain) * 100;
    const width = Math.max(0.8, ((r.finishMs ?? r.startMs) - r.startMs) / domain * 100);
    return `<div class="wf-row">
      <div class="wf-label" title="${r.url}">${r.url}</div>
      <div class="wf-track">
        <div class="wf-bar" style="left:${left}%;width:${width}%;background:${accent}">
          <span class="wf-tip">${r.status || ''} · ${fmt(r.encodedBytes)}B · ${fmt(r.startMs)}–${fmt(r.finishMs)}ms</span>
        </div>
      </div>
      <div class="wf-ms">${fmt(r.finishMs)}ms</div>
    </div>`;
  }).join('');
  return `<section class="wf-panel">
    <h2>${title} <span class="wf-tag">CSS ${fmt(result.cssDiskBytes)}B 磁盘 / CDP ${fmt(result.cssEncodedTotal)}B</span></h2>
    <div class="wf-axis"><span>0ms</span><span>${fmt(domain)}ms</span></div>
    ${bars}
  </section>`;
}

// 取可见时刻中位数对应的那一次运行作为瀑布代表
const pickMedianRun = (arr, key) => {
  const sorted = [...arr].sort((a, b) => (a[key] ?? 1e9) - (b[key] ?? 1e9));
  return sorted[Math.floor(sorted.length / 2)];
};
const beforeMed = pickMedianRun(metrics.compare.before, 'summaryStyledVisibleMs');
const afterMed = pickMedianRun(metrics.compare.after, 'summaryStyledVisibleMs');

const waterfallHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>资源瀑布对照 · 拆分前后</title>
<style>
  body{margin:0;padding:28px 34px;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f4f6fa;color:#16202e}
  h1{font-size:22px;margin:0 0 4px}.sub{color:#5b6b80;font-size:13px;margin-bottom:20px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}
  .wf-panel{background:#fff;border:1px solid #dce4f0;border-radius:14px;padding:18px 20px;box-shadow:0 8px 24px -16px rgba(16,24,40,.3)}
  .wf-panel h2{font-size:16px;margin:0 0 14px;display:flex;justify-content:space-between;align-items:baseline;gap:10px}
  .wf-tag{font-size:12px;font-weight:700;color:#1d4ed8;background:#e8efff;border-radius:999px;padding:2px 10px;white-space:nowrap}
  .wf-axis{display:flex;justify-content:space-between;font-size:11px;color:#8494ab;margin:0 0 6px 230px}
  .wf-row{display:grid;grid-template-columns:220px 1fr 64px;align-items:center;gap:10px;margin-bottom:9px}
  .wf-label{font-size:12px;font-family:ui-monospace,Menlo,monospace;color:#33415c;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .wf-track{position:relative;height:22px;background:#f0f3f9;border-radius:6px}
  .wf-bar{position:absolute;top:3px;height:16px;border-radius:5px;min-width:4px}
  .wf-tip{position:absolute;left:8px;top:2px;font-size:10.5px;color:#fff;font-weight:700;white-space:nowrap;text-shadow:0 1px 1px rgba(0,0,0,.25)}
  .wf-ms{font-size:11.5px;font-variant-numeric:tabular-nums;color:#46566b;text-align:right}
  .note{margin-top:18px;font-size:12.5px;color:#5b6b80;line-height:1.7}
  .kpi{display:flex;gap:14px;margin-bottom:18px}
  .kpi div{background:#101828;color:#e8eefc;border-radius:12px;padding:10px 16px;font-size:13px}
  .kpi b{font-size:20px;display:block}
</style></head><body>
  <h1>配电柜巡检卡 · 初始资源瀑布对照（真实 Chrome ${chromeVersion.split(' ')[1] || ''}，弱网 ${THROTTLE.latency}ms RTT / ${THROTTLE.downloadThroughput / 1024}KB·s⁻¹）</h1>
  <p class="sub">每次加载均经 CDP Network 域录制；条带位置=请求发出相对时刻，长度=到 loadingFinished。代表运行取「摘要样式可见时刻」中位数那次。完整数据见 evidence/har/*.har 与 network-*.json。</p>
  <div class="kpi">
    <div>拆分前首屏 CSS<b>${fmt(metrics.compareSummary.before.cssDiskBytes)} B</b></div>
    <div>拆分后首屏 CSS<b>${fmt(metrics.compareSummary.after.cssDiskBytes)} B</b></div>
    <div>CSS 体积下降<b>${Math.round((1 - metrics.compareSummary.after.cssDiskBytes / metrics.compareSummary.before.cssDiskBytes) * 100)}%</b></div>
    <div>摘要可见中位 · 前<b>${fmt(metrics.compareSummary.before.summaryStyledVisible.median)} ms</b></div>
    <div>摘要可见中位 · 后<b>${fmt(metrics.compareSummary.after.summaryStyledVisible.median)} ms</b></div>
  </div>
  <div class="grid">
    ${waterfallPanelHtml('拆分前 /legacy/（all.css 单体首屏）', beforeMed, '#b91c1c')}
    ${waterfallPanelHtml('拆分后 /（仅 base.css，解释包按需）', afterMed, '#1d4ed8')}
  </div>
  <p class="note">注：拆分后首次打开「故障解释」时才会出现 /explain/thermal/* 与 /explain/insulation/* 瀑布（见 slow-open.har、race-switch.har）；拆分前 all.css 已包含两套解释的全部样式（46,962B）。</p>
</body></html>`;
await writeFile(join(EVID, 'waterfall.html'), waterfallHtml);

/* ---------------- 6) 生成竞速样式轨迹图 HTML ---------------- */
const race = metrics.scenarios.raceSwitch;
const rt = JSON.parse(await readFile(join(EVID, `style-trace-${race.name}.json`), 'utf8'));
const keyEvtTypes = new Set(['open', 'close', 'css:request', 'css:load', 'js:load', 'mount:complete', 'mount:discarded-stale', 'light-note:toggle', 'race:start']);
const evtRows = (rt.events || []).filter((e) => keyEvtTypes.has(e.type)).map((e) =>
  `<tr><td class="mono">${fmt(e.t)}</td><td>${e.type}</td><td>${e.kind || ''}</td><td>${e.seq ?? ''}</td><td>${e.delay != null ? e.delay : ''}</td></tr>`).join('');
const sampleRows = (rt.samples || []).filter((_, i) => i % 2 === 0).slice(-30).map((s) => {
  const t = s.sumThermalTitle ? `${s.sumThermalTitle['font-size']}/${s.sumThermalTitle['font-weight']}/${s.sumThermalTitle.color.replace('rgb(', '').replace(')', '')}` : '—';
  const chip = s.sumThermalChip ? s.sumThermalChip['font-size'] : '—';
  const border = s.sumThermalRow ? `${s.sumThermalRow['border-left-width']} ${s.sumThermalRow['border-left-color']}` : '—';
  const panel = s.panelThermal ? 'T' : s.panelInsulation ? 'I' : (s.drawerOpen ? '…' : '—');
  return `<tr><td class="mono">${fmt(s.t)}</td><td>${s.active || '—'}</td><td>${s.drawerOpen ? '开' : '关'}</td><td>${s.lightOpen ? '开' : '关'}</td><td class="mono">${t}</td><td class="mono">${chip}</td><td class="mono">${border}</td><td>${panel}</td></tr>`;
}).join('');
const pass = race.assertion.pass;
const styleTraceHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>竞速样式轨迹证据</title>
<style>
 body{margin:0;padding:28px 34px;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#f4f6fa;color:#16202e}
 h1{font-size:22px;margin:0 0 6px}.sub{color:#5b6b80;font-size:13px;margin-bottom:18px;line-height:1.7}
 .banner{border-radius:12px;padding:14px 18px;font-weight:800;font-size:16px;margin-bottom:18px}
 .pass{background:#dcfce7;color:#166534;border:1px solid #86efac}
 .fail{background:#fee2e2;color:#991b1b;border:1px solid #fca5a5}
 .grid{display:grid;grid-template-columns:1fr 1fr;gap:18px}
 .card{background:#fff;border:1px solid #dce4f0;border-radius:14px;padding:16px 18px;box-shadow:0 8px 24px -16px rgba(16,24,40,.3)}
 h2{font-size:15px;margin:0 0 10px}
 table{width:100%;border-collapse:collapse;font-size:12px}
 th{background:#101828;color:#dbe6f5;text-align:left;padding:6px 8px;font-size:11.5px}
 td{padding:5px 8px;border-bottom:1px solid #eef2f8;vertical-align:top}
 tr:nth-child(even) td{background:#f8fafc}
 .mono{font-family:ui-monospace,Menlo,monospace;font-size:11.5px}
 .viol{color:#991b1b;font-weight:700}
 code{background:#eef2f8;border-radius:4px;padding:0 4px}
</style></head><body>
 <h1>快速切项 + 退回摘要 · 样式轨迹证据（race-switch）</h1>
 <p class="sub">剧本：t0 打开慢包 thermal（CSS/JS 均人为延迟 2800ms）→ 420ms 切到快包 insulation（延迟 450ms，完整挂载）→ 约 1.3s 退回摘要（轻量说明全程保持展开）→ 等待 thermal 资源晚到并被会话令牌丢弃。
 下方表格来自页面内 100ms 周期探针 <code>window.__BENCH_TRACE__.samples</code> 与事件流；断言由采集器在 Node 侧逐条比对基线计算样式。</p>
 <div class="banner ${pass ? 'pass' : 'fail'}">${pass ? '✅ 断言通过：摘要标题/标签/行边框在全部采样中与基线一致；晚到 thermal 被丢弃；轻量说明未受影响' : '❌ 发现样式串改：' + race.assertion.violations.length + ' 条违规'}</div>
 <div class="grid">
   <div class="card"><h2>关键事件时间线（页面 performance.now 毫秒）</h2>
     <table><thead><tr><th>t(ms)</th><th>事件</th><th>项</th><th>seq</th><th>delay</th></tr></thead>
     <tbody>${evtRows}</tbody></table>
   </div>
   <div class="card"><h2>摘要计算样式采样（每 2 条取 1，末 30 条）</h2>
     <table><thead><tr><th>t</th><th>active</th><th>抽屉</th><th>轻说明</th><th>摘要标题 fs/fw/color</th><th>chip fs</th><th>行左边框</th><th>面板</th></tr></thead>
     <tbody>${sampleRows}</tbody></table>
     <p class="sub" style="margin-top:10px">右侧「面板」列：T/I 表示对应作用域面板在 DOM 中；退回后应为 —（关闭即卸载）。两套解释 CSS 经 Chrome CSSOM 审计，每条选择器均含各自作用域根：
     thermal 违规 ${metrics.scenarios.raceSwitch.cssAudit[0].violations.length} 条，insulation 违规 ${metrics.scenarios.raceSwitch.cssAudit[1].violations.length} 条。</p>
   </div>
 </div>
 ${race.assertion.violations.length ? `<div class="card" style="margin-top:18px"><h2>违规明细</h2><pre class="viol">${JSON.stringify(race.assertion.violations,null,2)}</pre></div>` : ''}
</body></html>`;
await writeFile(join(EVID, 'style-trace.html'), styleTraceHtml);

/* 用真实 Chrome 把两张证据图也渲染成 PNG */
const chartPage = await browser.newPage();
// 瀑布图内容较短：用贴近内容的视口直接截图，避免 fullPage 保留 1000px 空白
await chartPage.setViewport({ width: 1440, height: 560 });
await chartPage.goto('file://' + join(EVID, 'waterfall.html'), { waitUntil: 'load' });
await sleep(300);
await chartPage.screenshot({ path: join(SHOTS, 'waterfall.png') });
// 样式轨迹图较长：标准视口 + fullPage
await chartPage.setViewport({ width: 1440, height: 1000 });
await chartPage.goto('file://' + join(EVID, 'style-trace.html'), { waitUntil: 'load' });
await sleep(300);
await chartPage.screenshot({ path: join(SHOTS, 'style-trace.png'), fullPage: true });
await chartPage.close();

/* ---------------- 7) 汇总 JSON ---------------- */
const allPass = metrics.assertions.every((a) => a.pass)
  && metrics.scenarios.raceSwitch.cssAudit.every((a) => a.violations.length === 0)
  && metrics.scenarios.slowOpen.cssAudit.violations.length === 0
  && metrics.compare.before.every((r) => r.fcpMs != null)
  && metrics.compare.after.every((r) => r.fcpMs != null);
metrics.overallPass = allPass;
await writeFile(join(EVID, 'metrics.json'), JSON.stringify(metrics, null, 2));
await writeFile(join(EVID, 'assertions.json'), JSON.stringify(metrics.assertions, null, 2));

/* ---------------- 8) 生成 REPORT.md（独立渲染模块） ---------------- */
const { readdir } = await import('node:fs/promises');
const shotsList = (await readdir(SHOTS)).filter((f) => f.endsWith('.png')).sort();
const reportMd = renderReport({ metrics, chromeVersion, CHROME, THROTTLE, RUNS, shots: shotsList, fmt });
await writeFile(join(EVID, 'REPORT.md'), reportMd);
console.log('[collect] 已写入 evidence/REPORT.md 与全部证据；overallPass =', allPass);

await browser.close();
serverHandle.child && serverHandle.child.kill();
process.exit(allPass ? 0 : 2);
