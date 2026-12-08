#!/usr/bin/env node
/**
 * 49435 任务验收实测脚本：真实 Google Chrome + 两个标签页
 *
 * 流程：
 *  1. 标签页 O 打开概况页（首屏请求/指标/截图），并真实点击「进入回放」
 *     后立刻点「返回数据概况」，验证回放资源加载不挡住返回；
 *  2. 标签页 R 打开回放页，采集首屏请求瀑布（回放引擎/渲染模块/SVG 懒加载链）；
 *  3. 功能断言：同源数据、跳转精度与钳制、阶段跳转、倍速比、单实例；
 *  4. 1 个手动语义周期 + N 个自动恢复周期（默认 5）：
 *     用 bringToFront 在两个真实标签页间切换，触发真实 visibilitychange；
 *     每周期采集冻结证据、rAF 帧任务、LongTask、CDP 指标增量、切回首帧/长停顿；
 *  5. 写出 reports/metrics-<ts>.json 与 metrics-latest.json，全部断言通过则退出码 0。
 *
 * 运行：npm run eval   （需要先 npm install；默认有头 Chrome，会在桌面弹窗约 1.5 分钟）
 * 可调：CYCLES=5 HIDE_MS=6000 HEADLESS=0 node tools/eval/run-check.mjs
 */
import puppeteer from 'puppeteer-core';
import { startServer } from '../serve.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REPORTS_DIR = path.join(HERE, 'reports');
const SHOTS_DIR = path.join(REPORTS_DIR, 'shots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CYCLES = Number(process.env.CYCLES || 5);
const HIDE_MS = Number(process.env.HIDE_MS || 5000);
const CYCLE0_HIDE_MS = 4000;
const OBSERVE_MS = 2600;   // 切回后重点观察窗口（覆盖首帧 + 前 2s 帧隔统计）
const DWELL_MS = 2200;     // 观察后的可见停留

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const shortUrl = (u) => {
  try { return decodeURIComponent(new URL(u).pathname); } catch { return u; }
};

// puppeteer-core 26 移除了 page.fill / page.select；用原生赋值 + 真实事件，
// 按钮类操作仍走真实 page.click（包含命中检测与滚动）。
async function setInputValue(page, selector, value) {
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    el.value = String(val);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, { sel: selector, val: String(value) });
}
async function setSelectValue(page, selector, value) {
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    el.value = String(val);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel: selector, val: String(value) });
}

const report = {
  runId: stamp(),
  startedAt: new Date().toISOString(),
  environment: {},
  config: { cycles: CYCLES, hideMs: HIDE_MS, cycle0HideMs: CYCLE0_HIDE_MS, observeMs: OBSERVE_MS, chromePath: CHROME_PATH, headless: process.env.HEADLESS === '1' ? 'new' : false },
  files: {},
  staticChecks: [],
  firstScreen: { overview: null, replay: null },
  clickThroughRace: null,
  functional: {},
  cycles: [],
  crossTab: {},
  assertions: [],
  consoleErrors: [],
  pageErrors: [],
  networkFailures: [],
  screenshots: [],
  pass: false,
  finishedAt: null,
};

function assert(name, cond, detail = null) {
  const rec = { name, pass: Boolean(cond), detail: detail ?? null };
  report.assertions.push(rec);
  if (!cond) console.error(`  ✗ ASSERT FAIL: ${name}`, detail ?? '');
  else console.log(`  ✓ ${name}`);
  return rec;
}

/* 注入到每个标签页每个文档的独立探针（不依赖应用自报） */
function probeInstall() {
  if (window.__probe) return;
  const p = {
    visEvents: [],
    raf: { scheduled: 0, fired: 0, cancelled: 0, gaps: [], longFrames: [], _last: null },
    longTasks: [],
  };
  window.__probe = p;
  document.addEventListener('visibilitychange', () => {
    p.visEvents.push({ t: Math.round(performance.now() * 10) / 10, wall: Date.now(), state: document.visibilityState });
    if (document.visibilityState === 'visible') p.raf._last = null; // 跨后台间隔不计入恢复帧隔
  });
  const origRAF = window.requestAnimationFrame.bind(window);
  const origCAF = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = function (cb) {
    p.raf.scheduled++;
    const id = origRAF(function (ts) {
      p.raf.fired++;
      if (p.raf._last != null) {
        const gap = Math.round((ts - p.raf._last) * 10) / 10;
        p.raf.gaps.push(gap);
        if (gap > 50) p.raf.longFrames.push({ at: Math.round(ts), gap });
      }
      p.raf._last = ts;
      try { cb(ts); } catch (e) { window.__probeRafError = String(e && e.message || e); throw e; }
    });
    return id;
  };
  window.cancelAnimationFrame = function (id) { p.raf.cancelled++; return origCAF(id); };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        p.longTasks.push({ start: Math.round(e.startTime * 10) / 10, durationMs: Math.round(e.duration * 10) / 10, name: e.name });
      }
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* 老浏览器无 LongTask 时忽略 */ }
}

function attachNetwork(page, label) {
  const records = [];
  const byReq = new Map();
  page.on('request', (req) => {
    const rec = { label, url: req.url(), method: req.method(), type: req.resourceType(), startWall: Date.now(), status: null, failed: null };
    byReq.set(req, rec);
    records.push(rec);
  });
  page.on('response', (res) => {
    const rec = byReq.get(res.request());
    if (rec) rec.status = res.status();
  });
  page.on('requestfailed', (req) => {
    const rec = byReq.get(req);
    if (rec) rec.failed = req.failure()?.errorText || 'failed';
  });
  return records;
}

async function resourceTiming(page, base) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation').map((e) => ({
      name: e.name, kind: 'navigation', startMs: 0, durationMs: Math.round(e.duration * 10) / 10,
      transfer: e.transferSize, encoded: e.encodedBodySize,
      domContentLoadedMs: Math.round(e.domContentLoadedEventEnd * 10) / 10,
      loadEventMs: Math.round(e.loadEventEnd * 10) / 10,
    }));
    const res = performance.getEntriesByType('resource').map((e) => ({
      name: e.name, kind: e.initiatorType, startMs: Math.round(e.startTime * 10) / 10,
      durationMs: Math.round(e.duration * 10) / 10, transfer: e.transferSize, encoded: e.encodedBodySize,
    }));
    return [...nav, ...res];
  }).then((entries) => entries.map((e) => ({ ...e, path: shortUrl(e.name) })));
}

const snap = (page) => page.evaluate(() => window.__replaySession.snapshot());
const probeState = (page) => page.evaluate(() => window.__probe);
async function waitVis(page, expected, timeout = 6000) {
  await page.waitForFunction((exp) => document.visibilityState === exp, { timeout, polling: 100 }, expected);
}
function pct(sorted, q) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
  return sorted[idx];
}
function gapStats(gaps) {
  if (!gaps.length) return { count: 0, max: 0, p95: 0, over50: 0, over100: 0, avg: 0 };
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    count: gaps.length,
    max: Math.max(...gaps),
    avg: Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10,
    p95: pct(sorted, 0.95),
    over50: gaps.filter((g) => g > 50).length,
    over100: gaps.filter((g) => g > 100).length,
  };
}
function metricDelta(before, after) {
  const out = {};
  for (const k of Object.keys(after)) {
    if (typeof after[k] === 'number' && typeof before[k] === 'number') {
      let d = after[k] - before[k];
      if (k.endsWith('Duration')) d = Math.round(d * 1000 * 10) / 10; // 秒 -> ms
      else d = Math.round(d * 1000) / 1000;
      out[k] = d;
    }
  }
  return out;
}
function screenshot(page, name) {
  const file = path.join(SHOTS_DIR, name);
  report.screenshots.push(path.relative(REPORTS_DIR, file));
  return page.screenshot({ path: file }).then(() => file);
}

async function main() {
  // ---- 本地服务（评测自启，随机端口，不依赖手工起服务） ----
  const server = await startServer(0, '127.0.0.1');
  const BASE = server.url;
  report.environment.server = BASE;

  // ---- 产物文件指纹与静态约束 ----
  const dataPath = path.join(ROOT, 'data', 'flight-session.json');
  const svgPath = path.join(ROOT, 'replay', 'assets', 'profile-backdrop.svg');
  const dataBuf = fs.readFileSync(dataPath);
  const dataJson = JSON.parse(dataBuf.toString('utf8'));
  report.files.data = {
    path: path.relative(ROOT, dataPath), bytes: dataBuf.length,
    sha256: createHash('sha256').update(dataBuf).digest('hex'),
    samples: dataJson.samples.length, durationSec: dataJson.meta.durationSec,
    phases: dataJson.phases.length, seed: dataJson.meta.seed,
  };
  const svgBuf = fs.readFileSync(svgPath);
  report.files.backdropSvg = { path: path.relative(ROOT, svgPath), bytes: svgBuf.length, sha256: createHash('sha256').update(svgBuf).digest('hex') };

  const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const replayHtml = fs.readFileSync(path.join(ROOT, 'replay.html'), 'utf8');
  report.staticChecks = [
    { name: 'index.html 不引用 replay 引擎模块', pass: !/replay\/(replay|session|clock|render)\.js/.test(indexHtml) },
    { name: 'index.html 只通过 replay.html 进入回放', pass: /href="\.\/replay\.html"/.test(indexHtml) },
    { name: 'replay.html 含静态返回概况链接', pass: /href="\.\/index\.html"[^>]*id="back-link"|id="back-link"[^>]*href="\.\/index\.html"/.test(replayHtml) || /id="back-link"[\s\S]*?href="\.\/index\.html"|href="\.\/index\.html"[\s\S]*?id="back-link"/.test(replayHtml) },
    { name: 'replay.html 动态 import replay.js', pass: /import\('\.\/replay\/replay\.js'\)/.test(replayHtml) },
    { name: '数据样本等间隔且覆盖全程', pass: dataJson.samples.every((s, i) => Math.abs(s[0] - i / dataJson.meta.sampleHz) < 1e-6) && dataJson.samples.at(-1)[0] === dataJson.meta.durationSec },
  ];
  for (const c of report.staticChecks) assert(c.name, c.pass, c);

  // ---- 启动真实 Chrome（有头，两个标签页） ----
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: report.config.headless,
    defaultViewport: null,
    protocolTimeout: 60000,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-popup-blocking',
      '--window-size=1440,900',
      '--window-position=60,30',
    ],
  });
  report.environment.chrome = await browser.version();
  report.environment.node = process.version;
  report.environment.platform = process.platform;
  console.log(`[eval] ${report.environment.chrome} | ${BASE} | cycles=${CYCLES}`);

  const initialPages = await browser.pages();
  const tabO = initialPages[0];            // 标签页 O：概况（切走时的前台目标）
  const tabR = await browser.newPage();    // 标签页 R：回放（被测）
  const netO = attachNetwork(tabO, 'overview-tab');
  const netR = attachNetwork(tabR, 'replay-tab');

  for (const [name, page] of [['O', tabO], ['R', tabR]]) {
    await page.evaluateOnNewDocument(probeInstall);
    page.on('console', (msg) => {
      if (msg.type() === 'error') report.consoleErrors.push({ tab: name, text: msg.text() });
    });
    page.on('pageerror', (err) => report.pageErrors.push({ tab: name, message: String(err?.message || err), stack: String(err?.stack || '').slice(0, 500) }));
  }

  // 概况流程（含真实点击往返）在 O 标签页前台完成
  await tabO.bringToFront();

  try {
    /* ============ 1) 概况页首屏 ============ */
    console.log('[eval] 1. overview first screen');
    await tabO.goto(`${BASE}index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await tabO.waitForFunction('window.__overviewReady === true', { timeout: 20000 });
    await sleep(900);
    const overviewTiming = await resourceTiming(tabO, BASE);
    const overviewDom = await tabO.evaluate(() => ({
      ready: window.__overviewReady === true,
      kpiDuration: document.getElementById('kpi-duration')?.textContent,
      kpiSamples: document.getElementById('kpi-samples')?.textContent,
      kpiMaxAlt: document.getElementById('kpi-max-alt')?.textContent,
      phaseRows: document.querySelectorAll('#phase-table tbody tr').length,
      profilePaths: document.querySelectorAll('#overview-profile path').length,
      histBars: document.querySelectorAll('#alt-hist rect').length,
      dataSamples: window.__overviewData?.samples?.length,
      sessionId: window.__overviewData?.meta?.sessionId,
    }));
    await screenshot(tabO, '01-overview.png');
    report.firstScreen.overview = { timing: overviewTiming, dom: overviewDom, requests: netO.map(netRec) };
    assert('概况页渲染完成且 KPI/表格/图表有内容',
      overviewDom.ready && Number(overviewDom.kpiSamples.replace(/,/g, '')) === 3001 &&
      overviewDom.phaseRows === 12 && overviewDom.profilePaths >= 2 && overviewDom.histBars === 9,
      overviewDom);
    assert('概况首屏不请求任何 replay/ 资源',
      !overviewTiming.some((e) => e.path.includes('/replay/')),
      overviewTiming.map((e) => e.path).filter((p) => p.includes('replay')));
    assert('概况与回放使用同一数据文件 URL',
      overviewTiming.some((e) => e.path.endsWith('/data/flight-session.json')),
      'data/flight-session.json');

    /* ============ 2) 真实点击：概况 → 回放 → 立刻返回（不被加载挡住） ============ */
    console.log('[eval] 2. click-through race: enter replay then immediately back');
    const raceNetStart = netO.length;
    const tEnter0 = Date.now();
    await Promise.all([
      tabO.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }),
      tabO.click('#enter-replay', { timeout: 5000 }),
    ]);
    const tReplayDom = Date.now();
    const raceImmediate = await tabO.evaluate(() => {
      const link = document.getElementById('back-link');
      const r = link?.getBoundingClientRect();
      return {
        path: location.pathname,
        backExists: !!link,
        backHref: link?.getAttribute('href'),
        backVisible: !!r && r.width > 0 && r.height > 0,
        replayReady: !!(window.__replaySession && window.__replaySession.ready),
        loadingLayerPresent: !!document.getElementById('loading-layer'),
        probeInstalled: !!window.__probe,
      };
    });
    const tBackClick0 = Date.now();
    await Promise.all([
      tabO.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }),
      tabO.click('#back-link', { timeout: 5000 }),
    ]);
    const tBackDom = Date.now();
    await tabO.waitForFunction('window.__overviewReady === true', { timeout: 20000 });
    const tOverviewReady = Date.now();
    await sleep(500);
    await screenshot(tabO, '06-overview-after-race.png');
    const raceNet = netO.slice(raceNetStart).map(netRec);
    report.clickThroughRace = {
      replayDomMs: tReplayDom - tEnter0,
      immediate: raceImmediate,
      backNavigationMs: tBackDom - tBackClick0,
      backToOverviewReadyMs: tOverviewReady - tBackClick0,
      replayRequestsStartedDuringBriefVisit: raceNet.filter((r) => r.path.includes('/replay/')).map((r) => ({ path: r.path, status: r.status, failed: r.failed })),
    };
    assert('回放 DOM 刚出现时返回链接已存在且可见（无需等引擎加载）',
      raceImmediate.backExists && raceImmediate.backVisible && raceImmediate.backHref === './index.html',
      raceImmediate);
    assert('立即点返回能回到概况并重新渲染',
      (await tabO.evaluate(() => location.pathname)).endsWith('/index.html') &&
      (await tabO.evaluate(() => window.__overviewReady === true)),
      report.clickThroughRace);
    assert('短暂访问回放期间确实发起了回放场景请求（懒加载触发）',
      raceNet.some((r) => r.path.includes('/replay/replay.html') || r.path.endsWith('/replay.html')) &&
      report.clickThroughRace.replayRequestsStartedDuringBriefVisit);

    /* ============ 3) 回放页首屏与懒加载拆包 ============ */
    console.log('[eval] 3. replay first screen + lazy chunks');
    await tabR.bringToFront(); // 回放首屏在前台加载，rAF 正常 60fps
    await tabR.goto(`${BASE}replay.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await tabR.waitForFunction('window.__replaySession && window.__replaySession.ready', { timeout: 20000 });
    await sleep(1200);
    const replayTiming = await resourceTiming(tabR, BASE);
    const replaySnap0 = await snap(tabR);
    await screenshot(tabR, '02-replay-playing.png');
    report.firstScreen.replay = { timing: replayTiming, snap: publicSnap(replaySnap0), requests: netR.map(netRec) };

    const pathOf = (suffix) => replayTiming.find((e) => e.path.endsWith(suffix));
    const engine = pathOf('/replay/replay.js');
    const sessionMod = pathOf('/replay/session.js');
    const rendererMod = pathOf('/replay/render/canvas-renderer.js');
    const svgAsset = pathOf('/replay/assets/profile-backdrop.svg');
    const dataReq = pathOf('/data/flight-session.json');
    assert('回放首屏包含同源数据', !!dataReq, dataReq && dataReq.path);
    assert('回放首屏加载回放引擎 replay.js', !!engine, engine);
    assert('回放首屏加载会话/时钟模块', !!sessionMod && pathOf('/replay/clock.js'), null);
    assert('画布渲染模块作为动态 chunk 加载', !!rendererMod, rendererMod);
    assert('画布辅助资源 SVG 底图随回放场景加载', !!svgAsset && svgAsset.transfer > 0, svgAsset);
    assert('懒加载时序：渲染模块晚于引擎启动',
      engine && rendererMod && rendererMod.startMs >= engine.startMs - 5,
      { engineStart: engine?.startMs, rendererStart: rendererMod?.startMs, svgStart: svgAsset?.startMs });
    assert('懒加载时序：SVG 底图晚于渲染模块',
      rendererMod && svgAsset && svgAsset.startMs >= rendererMod.startMs - 5,
      { rendererStart: rendererMod?.startMs, svgStart: svgAsset?.startMs });
    assert('回放资源全部 HTTP 200（无失败请求）',
      netR.every((r) => r.status === 200 && !r.failed),
      netR.map((r) => ({ path: r.path, status: r.status, failed: r.failed })));
    report.networkFailures.push(...netR.filter((r) => r.status !== 200 || r.failed).map((r) => ({ tab: 'R', ...r })));

    /* ============ 4) 功能：跳转 / 钳制 / 阶段 / 倍速 / 单实例 ============ */
    console.log('[eval] 4. functional checks');
    // 暂停后精确跳转
    await tabR.click('#play-toggle');
    await sleep(200);
    await setInputValue(tabR, '#seek-input', '750');
    await tabR.click('#seek-go');
    await sleep(300);
    const seekExact = await snap(tabR);
    assert('输入 750s 精确跳到该时刻（暂停态误差<0.01s）',
      Math.abs(seekExact.t - 750) < 0.01 && seekExact.lastSeek?.actual === 750 && !seekExact.lastSeek.clamped,
      { t: seekExact.t, lastSeek: seekExact.lastSeek });

    await setInputValue(tabR, '#seek-input', '99999');
    await tabR.click('#seek-go');
    await sleep(200);
    const seekClamp = await snap(tabR);
    assert('超范围跳转 99999 被钳制到终点 1500 且标记 clamped',
      seekClamp.t === 1500 && seekClamp.lastSeek?.clamped === true && seekClamp.lastSeek.actual === 1500,
      { t: seekClamp.t, lastSeek: seekClamp.lastSeek });
    await setInputValue(tabR, '#seek-input', 'abc');
    await tabR.click('#seek-go');
    await sleep(100);
    const invalidAfter = await tabR.evaluate(() => document.getElementById('seek-input').classList.contains('invalid'));
    const seekAfterInvalid = await snap(tabR);
    assert('非法时刻输入被拒绝并标红，且不覆盖最近一次跳转记录',
      invalidAfter === true && seekAfterInvalid.lastSeek?.requested === 99999,
      { invalidAfter, lastSeek: seekAfterInvalid.lastSeek });

    // 阶段 chips 跳转（真实点击）
    await tabR.click('[data-phase-id="final"]');
    await sleep(350);
    const phaseJump = await snap(tabR);
    assert('点击阶段 chip 跳到「进近着陆」起点 1060s 并续播',
      phaseJump.lastSeek?.source === 'phase-chip' && phaseJump.lastSeek?.actual === 1060 &&
      phaseJump.state === 'playing' && Math.abs(phaseJump.t - 1060) < 2,
      { t: phaseJump.t, lastSeek: phaseJump.lastSeek, state: phaseJump.state });

    // 倍速实测：4× 下 1.5s 墙钟应推进约 6s 数据时间
    await setSelectValue(tabR, '#speed-select', '4');
    await sleep(150);
    const spA = await snap(tabR);
    const wallA = await tabR.evaluate(() => performance.now());
    await sleep(1500);
    const spB = await snap(tabR);
    const wallB = await tabR.evaluate(() => performance.now());
    const speedRatio = (spB.t - spA.t) / ((wallB - wallA) / 1000);
    await setSelectValue(tabR, '#speed-select', '1');
    await sleep(150);
    assert('4× 倍速实测推进比在 [3.5, 4.5]', speedRatio > 3.5 && speedRatio < 4.5,
      { tA: spA.t, tB: spB.t, wallMs: Math.round(wallB - wallA), ratio: Math.round(speedRatio * 100) / 100 });
    report.functional.speedRatio4x = { ratio: Math.round(speedRatio * 100) / 100, tA: spA.t, tB: spB.t };

    // 单实例守卫
    const instanceInfo = await tabR.evaluate(() => ({
      hasSession: !!window.__replaySession,
      instanceId: window.__replaySession?.instanceId,
      bootCount: window.__replaySession?.counters.bootCount,
      ready: window.__replaySession?.ready,
      rafWrapped: window.requestAnimationFrame.toString().includes('native code') === false,
    }));
    assert('回放页只有一个会话实例且探针 rAF 已包裹', instanceInfo.hasSession && instanceInfo.bootCount === 1 && instanceInfo.rafWrapped, instanceInfo);
    report.functional.instance = instanceInfo;

    // 规整到周期场景起点
    await tabR.click('#play-toggle'); // 暂停
    await sleep(150);
    await setInputValue(tabR, '#seek-input', '120');
    await tabR.click('#seek-go');
    await sleep(150);
    await tabR.click('#play-toggle'); // 播放
    await sleep(300);
    const preCycle = await snap(tabR);
    assert('周期场景起始：1× 播放中、t≈120', preCycle.state === 'playing' && preCycle.speed === 1 && Math.abs(preCycle.t - 120) < 2, preCycle.t);

    /* ============ 5) 前后台多周期切换（真实两标签页） ============ */
    console.log(`[eval] 5. visibility cycles (manual + ${CYCLES} auto)`);

    // ---- 周期 0：默认不自动续播，验证「冻结 + 可解释暂停 + 手动继续」 ----
    const m0Before = await tabR.metrics();
    await tabO.bringToFront();
    await waitVis(tabR, 'hidden');
    const visR0Hidden = (await probeState(tabR)).visEvents.at(-1);
    const freeze0a = await snap(tabR);
    const probe0a = await probeState(tabR);
    await sleep(1200);
    const freeze0b = await snap(tabR);
    const probe0b = await probeState(tabR);
    await sleep(CYCLE0_HIDE_MS);
    const cycle0PreReturn = await snap(tabR);
    await tabR.bringToFront();
    await waitVis(tabR, 'visible');
    const visR0Visible = (await probeState(tabR)).visEvents.at(-1);
    await sleep(700);
    const cycle0Restored = await snap(tabR);
    const appCycle0 = cycle0Restored.cycles.at(-1);
    await screenshot(tabR, '03-cycle0-background-paused.png');
    await tabR.click('#play-toggle'); // 主持人手动继续
    await sleep(500);
    const cycle0Manual = await snap(tabR);
    const appCycle0AfterManual = cycle0Manual.cycles.at(-1);
    const m0After = await tabR.metrics();

    assert('周期0 后台期间 rAF 帧计数零增长',
      freeze0a.counters.frameTicks === freeze0b.counters.frameTicks &&
      probe0a.raf.fired === probe0b.raf.fired,
      { appFrames: [freeze0a.counters.frameTicks, freeze0b.counters.frameTicks], probeFired: [probe0a.raf.fired, probe0b.raf.fired] });
    assert('周期0 后台期间逻辑时间冻结', Math.abs(freeze0b.t - freeze0a.t) < 0.01, { tA: freeze0a.t, tB: freeze0b.t });
    assert('周期0 恢复后保持 background-paused 且时间未推进、rAF 已停',
      cycle0Restored.state === 'background-paused' && cycle0Restored.activeLoop === 0 &&
      appCycle0?.tAtRestore === appCycle0?.tAtHide && appCycle0.firstFrameAfterRestoreMs == null,
      { state: cycle0Restored.state, activeLoop: cycle0Restored.activeLoop, cycle: appCycle0 });
    assert('周期0 真实 visibilitychange 事件成对且后台时长>3.5s',
      visR0Hidden.state === 'hidden' && visR0Visible.state === 'visible' && appCycle0.hideDurationMs > 3500,
      { hidden: visR0Hidden, visible: visR0Visible, hideDurationMs: appCycle0?.hideDurationMs });
    assert('周期0 手动点播放后恢复单循环更新且周期记录手动恢复时刻',
      cycle0Manual.state === 'playing' && cycle0Manual.activeLoop === 1 &&
      appCycle0AfterManual?.manualResumeAtPerf != null,
      { state: cycle0Manual.state, activeLoop: cycle0Manual.activeLoop, manualResumeAtPerf: appCycle0AfterManual?.manualResumeAtPerf });

    // 开启「切回自动继续」
    await tabR.click('#auto-resume');
    await sleep(200);
    const autoOn = await tabR.evaluate(() => document.getElementById('auto-resume').checked);
    assert('自动继续开关可勾选且会话状态同步', autoOn === true && (await snap(tabR)).autoResume === true, autoOn);
    // 再把时刻规整到 120 附近，避免后续倍速/跳转互相干扰
    await setInputValue(tabR, '#seek-input', '120');
    await tabR.click('#seek-go');
    await sleep(300);

    // ---- 周期 1..N：自动恢复，逐周期采集 ----
    for (let i = 1; i <= CYCLES; i++) {
      console.log(`[eval]   cycle ${i}/${CYCLES}`);
      const before = await snap(tabR);
      const mBefore = await tabR.metrics();
      const gapMarkAtStart = (await probeState(tabR)).raf.gaps.length;
      let speedRatioCycle = null;
      let seekInfo = null;

      // 周期内可见阶段的操作编排
      if (i === 2) {
        await setSelectValue(tabR, '#speed-select', '0.5');
        await sleep(200);
      } else if (i === 3) {
        await setSelectValue(tabR, '#speed-select', '4');
        await sleep(150);
        const a = await snap(tabR);
        const wa = await tabR.evaluate(() => performance.now());
        await sleep(1400);
        const b = await snap(tabR);
        const wb = await tabR.evaluate(() => performance.now());
        speedRatioCycle = Math.round(((b.t - a.t) / ((wb - wa) / 1000)) * 100) / 100;
        await setSelectValue(tabR, '#speed-select', '1');
        await sleep(150);
      } else if (i === 4) {
        await setInputValue(tabR, '#seek-input', '800');
        await tabR.click('#seek-go');
        await sleep(250);
        const s = await snap(tabR);
        seekInfo = s.lastSeek;
      }

      // 切到标签页 O（回放页进入真实后台）
      await tabO.bringToFront();
      await waitVis(tabR, 'hidden');
      const hiddenVis = (await probeState(tabR)).visEvents.at(-1);
      const freezeA = await snap(tabR);
      const probeFA = await probeState(tabR);
      await sleep(1000);
      const freezeB = await snap(tabR);
      const probeFB = await probeState(tabR);
      await sleep(HIDE_MS);
      const preReturn = await snap(tabR);

      // 切回回放标签页
      await tabR.bringToFront();
      await waitVis(tabR, 'visible');
      const visibleVis = (await probeState(tabR)).visEvents.at(-1);
      const gapMarkReturn = (await probeState(tabR)).raf.gaps.length;
      const longMarkReturn = (await probeState(tabR)).longTasks.length;
      const firedMarkReturn = (await probeState(tabR)).raf.fired;

      await sleep(OBSERVE_MS);
      const afterObserve = await snap(tabR);
      const probeMid = await probeState(tabR);
      await screenshot(tabR, `04-cycle-${i}.png`);
      await sleep(DWELL_MS);
      const afterDwell = await snap(tabR);
      const probeEnd = await probeState(tabR);
      const mAfter = await tabR.metrics();

      const appCycle = afterDwell.cycles.at(-1);
      const postGaps = probeEnd.raf.gaps.slice(gapMarkReturn);
      const postLong = probeEnd.longTasks.slice(longMarkReturn);
      const rec = {
        driverCycle: i,
        appCycleIndex: appCycle?.index,
        startedAt: new Date().toISOString(),
        setup: { speedAtStart: before.speed, speedRatioCycle, seekInfo },
        visibility: {
          hiddenEvent: hiddenVis, visibleEvent: visibleVis,
          appHideDurationMs: appCycle?.hideDurationMs,
          driverHideApproxMs: null,
        },
        freeze: {
          tA: freezeA.t, tB: freezeB.t,
          appFramesA: freezeA.counters.frameTicks, appFramesB: freezeB.counters.frameTicks,
          probeFiredA: probeFA.raf.fired, probeFiredB: probeFB.raf.fired,
          preReturnState: preReturn.state, preReturnT: preReturn.t,
        },
        restore: {
          stateAfterObserve: afterObserve.state,
          activeLoopAfterObserve: afterObserve.activeLoop,
          autoResumed: appCycle?.autoResumed,
          tAtHide: appCycle?.tAtHide, tAtRestore: appCycle?.tAtRestore,
          firstFrameAfterRestoreMs: appCycle?.firstFrameAfterRestoreMs,
          maxGapFirst2sMs: appCycle?.maxGapFirst2sMs,
          maxGapAllMs: appCycle?.maxGapMs,
          appFrames: appCycle?.frames,
          longGaps: appCycle?.longGaps,
          sessionLongTasks: appCycle?.longTasks,
        },
        probePostReturn: {
          rafFiredDelta: probeEnd.raf.fired - firedMarkReturn,
          gapStats: gapStats(postGaps),
          longTasks: postLong,
          rafTotal: { scheduled: probeEnd.raf.scheduled, fired: probeEnd.raf.fired, cancelled: probeEnd.raf.cancelled },
        },
        cdpMetricsDelta: metricDelta(mBefore, mAfter),
        tAtEnd: afterDwell.t,
        countersEnd: afterDwell.counters,
      };
      report.cycles.push(rec);

      // 周期级断言
      assert(`周期${i}: 后台冻结（帧/时间零增长）`,
        freezeA.counters.frameTicks === freezeB.counters.frameTicks && Math.abs(freezeB.t - freezeA.t) < 0.01,
        { frames: [freezeA.counters.frameTicks, freezeB.counters.frameTicks], t: [freezeA.t, freezeB.t] });
      assert(`周期${i}: 隐藏时长真实（≥${HIDE_MS - 400}ms）`, appCycle?.hideDurationMs >= HIDE_MS - 400, appCycle?.hideDurationMs);
      assert(`周期${i}: 切回后自动续播且只有一个循环`,
        afterObserve.state === 'playing' && afterObserve.activeLoop === 1 && appCycle?.autoResumed === true,
        { state: afterObserve.state, activeLoop: afterObserve.activeLoop, autoResumed: appCycle?.autoResumed });
      assert(`周期${i}: 切回首帧延迟 < 500ms`,
        appCycle?.firstFrameAfterRestoreMs != null && appCycle.firstFrameAfterRestoreMs < 500,
        appCycle?.firstFrameAfterRestoreMs);
      assert(`周期${i}: 切回后前2s 最大帧隔 < 500ms（无长停顿/无积压 burst）`,
        (appCycle?.maxGapFirst2sMs ?? Infinity) < 500,
        appCycle?.maxGapFirst2sMs);
      assert(`周期${i}: 切回后帧任务持续产出（可见帧>120）`, appCycle?.frames > 120, appCycle?.frames);
      if (i === 3) {
        assert('周期3: 4× 调速实测比在 [3.5,4.5]', speedRatioCycle > 3.5 && speedRatioCycle < 4.5, speedRatioCycle);
      }
      if (i === 4) {
        assert('周期4: 周期中跳转 800s 被记录且实际值一致', seekInfo?.actual === 800 && seekInfo?.source === 'input', seekInfo);
      }
    }

    /* ============ 6) 收尾：单循环总账、跨标签页证据、最终截图 ============ */
    console.log('[eval] 6. final accounting');
    await sleep(500);
    const finalSnap = await snap(tabR);
    const finalProbe = await probeState(tabR);
    await screenshot(tabR, '05-final-viewport.png');
    await tabR.screenshot({ path: path.join(SHOTS_DIR, '05-final-fullpage.png'), fullPage: true });
    report.screenshots.push('shots/05-final-fullpage.png');

    const visO = await tabO.evaluate(() => window.__probe.visEvents);
    const visR = await tabR.evaluate(() => window.__probe.visEvents);
    report.crossTab = {
      overviewTabVisEvents: visO,
      replayTabVisEvents: visR,
      overviewHiddenCount: visO.filter((e) => e.state === 'hidden').length,
      overviewVisibleCount: visO.filter((e) => e.state === 'visible').length,
      replayHiddenCount: visR.filter((e) => e.state === 'hidden').length,
      replayVisibleCount: visR.filter((e) => e.state === 'visible').length,
    };
    report.functional.finalSnapshot = publicSnap(finalSnap);
    report.functional.finalProbe = {
      raf: finalProbe.raf,
      longTasksTotal: finalProbe.longTasks.length,
    };

    const c = finalSnap.counters;
    assert('全程只有一个回放会话（bootCount=1）', c.bootCount === 1, c.bootCount);
    assert('rAF 循环启停账平衡：starts-stops=1（结束时仍有一个活动循环）',
      c.loopStarts - c.loopStops === 1 && finalSnap.activeLoop === 1,
      { loopStarts: c.loopStarts, loopStops: c.loopStops, activeLoop: finalSnap.activeLoop });
    assert('渲染数与帧回调数基本一致（每帧一次绘制，无积压渲染）',
      c.renders >= c.frameTicks && c.renders - c.frameTicks <= 12,
      { frameTicks: c.frameTicks, renders: c.renders, renderErrors: c.renderErrors });
    assert('应用层记录 6 次隐藏/6 次恢复（周期0 + 5 周期）',
      c.hideCount === CYCLES + 1 && c.showCount === CYCLES + 1,
      { hideCount: c.hideCount, showCount: c.showCount });
    assert('两个真实标签页都观测到成对 visibilitychange',
      report.crossTab.replayHiddenCount === CYCLES + 1 && report.crossTab.replayVisibleCount === CYCLES + 1 &&
      report.crossTab.overviewHiddenCount >= CYCLES && report.crossTab.overviewVisibleCount >= CYCLES,
      report.crossTab);
    assert('全程无渲染错误', c.renderErrors === 0, c.renderErrors);

    // 网络失败（持久回放页 + 概况首屏）
    const overviewBad = netO.slice(0, raceNetStart).filter((r) => r.status !== 200 || r.failed);
    assert('概况首屏请求全部成功', overviewBad.length === 0, overviewBad.map(netRec));
    assert('回放页无未捕获页面异常', report.pageErrors.length === 0, report.pageErrors);
    const consoleErrFiltered = report.consoleErrors.filter(
      (e) => !/favicon|Failed to load resource|ERR_ABORTED|ERR_FAILED|net::ERR/i.test(e.text),
    );
    assert('两页无 JS console error（导航取消/资源噪音除外）', consoleErrFiltered.length === 0, consoleErrFiltered);
  } catch (err) {
    report.fatal = { message: String(err?.message || err), stack: String(err?.stack || '').slice(0, 2000) };
    console.error('[eval] FATAL:', err);
    try { await tabR.screenshot({ path: path.join(SHOTS_DIR, '99-fatal.png') }); } catch { /* noop */ }
  } finally {
    report.finishedAt = new Date().toISOString();
    report.pass = report.assertions.length > 0 && report.assertions.every((a) => a.pass) && !report.fatal;
    const json = JSON.stringify(report, null, 2);
    const ts = report.runId;
    fs.writeFileSync(path.join(REPORTS_DIR, `metrics-${ts}.json`), json);
    fs.writeFileSync(path.join(REPORTS_DIR, 'metrics-latest.json'), json);
    console.log(`\n[eval] report -> tools/eval/reports/metrics-${ts}.json`);
    console.log(`[eval] assertions: ${report.assertions.filter((a) => a.pass).length}/${report.assertions.length} passed`);
    if (report.cycles.length) {
      console.log('\ncycle | hideMs | firstFrameMs | gap2sMaxMs | frames | probeMaxGap | longTasks | taskMsΔ');
      for (const cy of report.cycles) {
        console.log(
          `  #${cy.driverCycle} (app ${cy.appCycleIndex}) | ${cy.visibility.appHideDurationMs} | ` +
          `${cy.restore.firstFrameAfterRestoreMs} | ${cy.restore.maxGapFirst2sMs} | ${cy.restore.appFrames} | ` +
          `${cy.probePostReturn.gapStats.max} | ${cy.probePostReturn.longTasks.length} | ` +
          `${cy.cdpMetricsDelta.TaskDuration ?? '-'}`,
        );
      }
    }
    await browser.close().catch(() => {});
    await server.close().catch(() => {});
    process.exit(report.pass ? 0 : 2);
  }
}

function netRec(r) {
  let path = r.url;
  try { path = decodeURIComponent(new URL(r.url).pathname); } catch { /* keep */ }
  return { path, type: r.type, method: r.method, status: r.status, failed: r.failed, startWall: r.startWall };
}
function publicSnap(s) {
  return {
    instanceId: s.instanceId, ready: s.ready, state: s.state, visibility: s.visibility,
    t: s.t, duration: s.duration, speed: s.speed, driftMs: s.driftMs, fps: s.fps,
    activeLoop: s.activeLoop, assetLoaded: s.assetLoaded, counters: s.counters,
    lastSeek: s.lastSeek, cyclesCount: s.cycles.length,
  };
}

main().catch((err) => {
  console.error('[eval] main crashed:', err);
  process.exit(1);
});
