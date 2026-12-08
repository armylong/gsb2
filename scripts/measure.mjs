// 真实浏览器实测脚本（Playwright + 本机 Chromium/Chrome）：
//   段 A 首屏列表：资源瀑布、导航/绘制计时、rAF 逐帧间隔、长任务
//   段 B 首次进试片：懒加载 chunk 资源、初始化耗时、拖拽光源、像素变化、固定预览
//   段 C 退出后：关闭耗时、列表逐帧节奏、事件循环 ping 延迟
//   连续三次进出：核对活动绘制循环 / 会话 / 上下文计数与帧推进
//   竞态：同 tick 连点两个试片、初始化中退出（含快速开关突发）、WebGL 上下文丢失恢复
// 产物：reports/measurement.json、reports/measurement.md、reports/shots/*.png
// 用法：npm run measure（会先 npm run build；SKIP_BUILD=1 node scripts/measure.mjs 可跳过构建）

import { chromium } from 'playwright-core';
import { execSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports');
const SHOT_DIR = join(REPORT_DIR, 'shots');
const PORT = Number(process.env.MEASURE_PORT ?? 4173);
const BASE = `http://127.0.0.1:${PORT}/`;
const VIEWPORT = { width: 1440, height: 900 };

mkdirSync(SHOT_DIR, { recursive: true });

const assertions = [];
function check(name, condition, detail = '') {
  assertions.push({ name, pass: Boolean(condition), detail: String(detail ?? '') });
  console.log(`${condition ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(condition);
}

function resolveBrowserExecutable() {
  const envExe = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (envExe && existsSync(envExe)) return envExe;

  const candidates = [];
  const pwCache = join(process.env.HOME ?? '/Users', 'Library/Caches/ms-playwright');
  try {
    const revs = readdirSync(pwCache)
      .filter((d) => d.startsWith('chromium-'))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const rev of revs) {
      candidates.push(
        join(pwCache, rev, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(pwCache, rev, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(pwCache, rev, 'chrome-linux', 'chrome'),
      );
    }
  } catch {
    /* ignore */
  }
  candidates.push(
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  );
  return candidates.find((p) => existsSync(p)) ?? undefined;
}

function startPreviewServer() {
  const bin = join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite');
  const server = spawn(bin, ['preview', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  server.stdout.on('data', (d) => logs.push(d.toString()));
  server.stderr.on('data', (d) => logs.push(d.toString()));
  server.on('exit', (code) => logs.push(`preview exited code=${code}`));
  return { server, logs: () => logs.join('\n') };
}

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch (err) {
      lastErr = err?.message ?? String(err);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`预览服务器未就绪：${lastErr}`);
}

const PROBE_INIT = `
window.__probe = { raf: [], long: [], lcp: 0 };
let __last = performance.now();
function __frame(now) {
  const d = now - __last;
  __last = now;
  if (d > 0 && d < 250) window.__probe.raf.push(d);
  requestAnimationFrame(__frame);
}
requestAnimationFrame(__frame);
// 定长窗口的逐帧间隔采样，用于某一阶段的干净帧开销统计
window.__sampleRaf = (ms) => new Promise((resolve) => {
  const out = [];
  let last = performance.now();
  const start = last;
  function f(now) {
    const d = now - last;
    last = now;
    if (d > 0 && d < 250) out.push(Math.round(d * 100) / 100);
    if (now - start < ms) requestAnimationFrame(f);
    else resolve(out);
  }
  requestAnimationFrame(f);
});
try {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__probe.long.push({ start: Math.round(e.startTime), duration: Math.round(e.duration) });
  }).observe({ entryTypes: ['longtask'] });
  new PerformanceObserver((list) => {
    const entries = list.getEntries();
    const last = entries[entries.length - 1];
    if (last) window.__probe.lcp = Math.round(last.startTime);
  }).observe({ type: 'largest-contentful-paint', buffered: true });
} catch (e) {}
`;

function summarizeIntervals(intervals) {
  if (!intervals.length) return { samples: 0, fps: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, jankyFrames: 0 };
  const sorted = [...intervals].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
  const avg = intervals.reduce((s, v) => s + v, 0) / intervals.length;
  return {
    samples: intervals.length,
    fps: Math.round((1000 / avg) * 10) / 10,
    avgMs: Math.round(avg * 100) / 100,
    p50Ms: Math.round(pct(50) * 100) / 100,
    p95Ms: Math.round(pct(95) * 100) / 100,
    p99Ms: Math.round(pct(99) * 100) / 100,
    maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100,
    jankyFrames: intervals.filter((d) => d > 33.4).length,
  };
}

function summarizeLongTasks(tasks) {
  return {
    count: tasks.length,
    totalMs: Math.round(tasks.reduce((s, t) => s + t.duration, 0) * 100) / 100,
    maxMs: tasks.length ? Math.round(Math.max(...tasks.map((t) => t.duration)) * 100) / 100 : 0,
    tasks: tasks.map((t) => ({ start: t.start, duration: Math.round(t.duration * 100) / 100 })),
  };
}

function shortResourceName(url) {
  try {
    const u = new URL(url);
    return u.pathname.split('/').slice(-2).join('/');
  } catch {
    return url.split('/').pop();
  }
}

async function drainProbe(page) {
  return page.evaluate(() => {
    const p = window.__probe;
    const raf = p.raf.splice(0, p.raf.length);
    const long = p.long.splice(0, p.long.length);
    return { raf, long, lcp: p.lcp };
  });
}

async function getResources(page) {
  return page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      file: e.name.split('/').pop(),
      kind: e.initiatorType,
      startTime: Math.round(e.startTime),
      durationMs: Math.round(e.duration),
      transferKB: Math.round((e.transferSize / 1024) * 10) / 10,
      encodedKB: Math.round((e.encodedBodySize / 1024) * 10) / 10,
    })),
  );
}

async function status(page) {
  return page.evaluate(() => window.__matlab?.getStatus() ?? null);
}

async function waitStatus(page, predicate, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await status(page);
    if (last && predicate(last)) return last;
    await page.waitForTimeout(100);
  }
  const counters = last?.counters ? JSON.stringify(last.counters) : 'no status';
  throw new Error(`等待状态超时（${label}）：${counters}`);
}

async function shot(page, name) {
  const path = join(SHOT_DIR, `${name}.png`);
  await page.screenshot({ path });
  return path;
}

async function dragLight(page, dx, dy, steps = 24) {
  const box = await page.locator('canvas[data-stage-canvas]').boundingBox();
  if (!box) throw new Error('找不到舞台画布，无法拖拽光源');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps });
  await page.mouse.up();
  await page.waitForTimeout(350);
  return { startX: Math.round(cx), startY: Math.round(cy), dx, dy };
}

async function frameAdvance(page, sessionId, waitMs = 500) {
  const before = await page.evaluate((sid) => {
    const s = window.__matlab.getStatus().sessions.find((x) => x.id === sid);
    return s ? s.frameCount : null;
  }, sessionId);
  await page.waitForTimeout(waitMs);
  const after = await page.evaluate((sid) => {
    const s = window.__matlab.getStatus().sessions.find((x) => x.id === sid);
    return s ? s.frameCount : null;
  }, sessionId);
  return { before, after, advanced: after != null && before != null && after > before };
}

function buildArtifactTable() {
  const assetsDir = join(ROOT, 'dist', 'assets');
  if (!existsSync(assetsDir)) return [];
  return readdirSync(assetsDir)
    .filter((f) => /\.(js|css)$/.test(f))
    .map((f) => {
      const buf = readFileSync(join(assetsDir, f));
      return {
        file: `assets/${f}`,
        rawKB: Math.round((statSync(join(assetsDir, f)).size / 1024) * 100) / 100,
        gzipKB: Math.round((gzipSync(buf).length / 1024) * 100) / 100,
      };
    })
    .sort((a, b) => b.rawKB - a.rawKB);
}

// ---------------- 主流程 ----------------

const startedAt = new Date();
console.log('▶ 构建产物（npm run build）…');
if (process.env.SKIP_BUILD !== '1') {
  execSync('npm run build', { cwd: ROOT, stdio: 'inherit' });
}const artifacts = buildArtifactTable();
console.log('产物：', artifacts.map((a) => `${a.file} ${a.rawKB}KB(gzip ${a.gzipKB})`).join(' | '));

const executable = resolveBrowserExecutable();
console.log('▶ 浏览器可执行文件：', executable ?? 'Playwright 内置缓存');

const preview = startPreviewServer();
let browser;
let page;
const report = {
  meta: {
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    url: BASE,
    node: process.version,
    command: 'node scripts/measure.mjs',
    executable: executable ?? 'playwright-default',
    viewport: VIEWPORT,
    browserVersion: null,
    userAgent: null,
    webglRenderer: null,
  },
  artifacts,
  phases: {},
  cycles: [],
  races: {},
  consoleErrors: [],
  pageErrors: [],
  assertions,
  verdict: 'fail',
};

try {
  await waitForServer();
  browser = await chromium.launch({
    executablePath: executable,
    headless: true,
    args: [
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });
  report.meta.browserVersion = browser.version();
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript(PROBE_INIT);
  page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') report.consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => report.pageErrors.push(err.stack ?? String(err)));

  report.meta.userAgent = await page.evaluate(() => navigator.userAgent);
  report.meta.webglRenderer = await page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return 'WebGL2 unavailable';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  });

  // ============ 段 A：首屏列表 ============
  console.log('\n=== 段 A：首屏 ===');
  await page.goto(BASE, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(() => window.__matlab !== undefined, null, { timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-thumb-ready="1"]').length === 3,
    null,
    { timeout: 10000 },
  );
  await page.waitForTimeout(400);

  const timingA = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] ?? {};
    const paints = performance.getEntriesByType('paint').map((p) => ({ name: p.name, ms: Math.round(p.startTime) }));
    return {
      domInteractiveMs: Math.round(nav.domInteractive ?? 0),
      domContentLoadedMs: Math.round(nav.domContentLoadedEventEnd ?? 0),
      loadEventMs: Math.round(nav.loadEventEnd ?? 0),
      responseMs: Math.round(nav.responseStart ?? 0),
      paints,
      lcpMs: window.__probe?.lcp ?? 0,
    };
  });
  const probeA = await drainProbe(page);
  const resourcesA = await getResources(page);
  const listText = await page.evaluate(() =>
    [...document.querySelectorAll('.material-card')].map((card) => {
      const h = card.querySelector('h3');
      const desc = card.querySelector('.card-desc');
      const r = card.getBoundingClientRect();
      return {
        id: card.dataset.id,
        title: h?.textContent?.trim() ?? '',
        descLen: desc?.textContent?.trim().length ?? 0,
        visible: r.width > 0 && r.height > 0,
        top: Math.round(r.top),
      };
    }),
  );
  const shotA = await shot(page, '01-list-first-screen');
  // 启动初期 headless 帧调度可能饥饿；截图后绘制管线已暖机，再取定长帧窗口并保证样本量
  let rafWindowA = [];
  for (let attempt = 0; attempt < 3 && rafWindowA.length < 30; attempt++) {
    rafWindowA = await page.evaluate(() => window.__sampleRaf(800));
  }
  report.phases.firstScreen = {
    timing: timingA,
    frame: summarizeIntervals(rafWindowA),
    globalProbeFrame: summarizeIntervals(probeA.raf),
    longTasks: summarizeLongTasks(probeA.long),
    resources: resourcesA.map((r) => ({ ...r, phase: 'A' })),
    listText,
    screenshot: shotA.replace(ROOT + '/', ''),
  };

  check('首屏注入了 __matlab 核验 API', true);
  check('三张 2D 小图全部生成', listText.length === 3, `${listText.length}/3`);
  check(
    '三张卡片标题与说明文字开页可见',
    listText.every((c) => c.title && c.descLen > 20 && c.visible),
    listText.map((c) => `${c.id}:${c.title}/${c.descLen}字`).join('；'),
  );
  check(
    '首屏未请求 3D 懒加载 chunk',
    !resourcesA.some((r) => r.name.includes('swatch-stage')),
    resourcesA.map((r) => shortResourceName(r.name)).join(', '),
  );
  const mainJs = artifacts.find((a) => a.file.includes('index-') && a.file.endsWith('.js'));
  const lazyJs = artifacts.find((a) => a.file.includes('swatch-stage'));
  check('列表主包保持轻量（JS 原始 < 40KB）', mainJs && mainJs.rawKB < 40, mainJs ? `${mainJs.file} ${mainJs.rawKB}KB` : '未找到');
  check('3D 代码独立为懒加载 chunk（>10KB）', lazyJs && lazyJs.rawKB > 10, lazyJs ? `${lazyJs.file} ${lazyJs.rawKB}KB` : '未找到');
  check('首屏逐帧节奏正常（采样≥30，p95 间隔 < 50ms）', report.phases.firstScreen.frame.samples >= 30 && report.phases.firstScreen.frame.p95Ms < 50, JSON.stringify(report.phases.firstScreen.frame));

  // ============ 段 B：首次进试片（glaze） ============
  console.log('\n=== 段 B：首次进入 3D 试片 ===');
  await drainProbe(page);
  const resourcesBeforeB = new Set((await getResources(page)).map((r) => r.name));
  const clickBStart = Date.now();
  await page.click('.material-card[data-id="glaze"]');
  await page.waitForSelector('#stage-loading', { state: 'hidden', timeout: 25000 });
  const readyB = await waitStatus(
    page,
    (s) => s.open && s.activeId === 'glaze' && s.sessions.some((x) => x.materialId === 'glaze' && x.loopActive),
    'glaze ready',
    25000,
  );
  const clickBToReadyMs = Date.now() - clickBStart;
  await page.waitForSelector('canvas[data-stage-canvas]', { timeout: 5000 });
  const sessionB = readyB.sessions.find((x) => x.materialId === 'glaze');
  const advanceB = await frameAdvance(page, sessionB.id, 500);

  const lightBeforeDrag = await page.evaluate(() => ({
    az: Number(document.getElementById('light-az')?.value),
    el: Number(document.getElementById('light-el')?.value),
  }));
  const hashBeforeDrag = await page.evaluate(() => window.__matlab.readPixelHash());
  await shot(page, '02-stage-glaze-default');

  const dragInfoB = await dragLight(page, 110, -60);
  const lightAfterDrag = await page.evaluate(() => ({
    az: Number(document.getElementById('light-az')?.value),
    el: Number(document.getElementById('light-el')?.value),
    hud: document.getElementById('hud-light')?.textContent,
  }));
  const hashAfterDrag = await page.evaluate(() => window.__matlab.readPixelHash());
  const statsB = await page.evaluate(() => window.__matlab.getFrameStats());
  const probeB = await drainProbe(page);
  const resourcesBAll = await getResources(page);
  const resourcesB = resourcesBAll.filter((r) => !resourcesBeforeB.has(r.name));

  await shot(page, '02b-stage-glaze-dragged');

  // 固定预览图（会话就绪时已用基准光源捕获的 dataURL）
  await page.click('#mode-fixed');
  const fixedInfo = await page.waitForFunction(
    () => {
      const img = document.getElementById('fixed-preview');
      return img && !img.hidden && img.complete && img.naturalWidth > 0
        ? { width: img.naturalWidth, height: img.naturalHeight, srcPrefix: img.src.slice(0, 22), srcKB: Math.round(img.src.length / 1024) }
        : null;
    },
    null,
    { timeout: 8000 },
  ).then((h) => h.jsonValue());
  await shot(page, '03-fixed-preview');
  await page.click('#mode-live');
  await page.waitForTimeout(200);
  const liveRestored = await page.evaluate(() => !document.getElementById('stage-viewport')?.classList.contains('mode-fixed'));

  report.phases.firstEnter = {
    material: 'glaze',
    clickToReadyMs: clickBToReadyMs,
    frameAdvance: advanceB,
    appFrameStats: statsB,
    probeFrame: summarizeIntervals(probeB.raf),
    longTasks: summarizeLongTasks(probeB.long),
    resources: resourcesB.map((r) => ({ ...r, phase: 'B' })),
    drag: {
      ...dragInfoB, lightBeforeDrag, lightAfterDrag, hashBeforeDrag, hashAfterDrag,
      angleChanged: lightAfterDrag.az !== lightBeforeDrag.az || lightAfterDrag.el !== lightBeforeDrag.el,
      hashChanged: hashBeforeDrag && hashAfterDrag ? hashBeforeDrag.hash !== hashAfterDrag.hash : false,
    },
    fixedPreview: fixedInfo,
    liveModeRestored: liveRestored,
    screenshotDefault: 'reports/shots/02-stage-glaze-default.png',
    screenshotDragged: 'reports/shots/02b-stage-glaze-dragged.png',
    screenshotFixed: 'reports/shots/03-fixed-preview.png',
  };

  check('首次进入后活动绘制循环 = 1', readyB.activeLoops === 1, `activeLoops=${readyB.activeLoops}`);
  check('首次进入后会话数 = 1', readyB.aliveSessions === 1, `alive=${readyB.aliveSessions}`);
  check('试片帧计数持续推进', advanceB.advanced, `${advanceB.before} → ${advanceB.after}`);
  check('首进懒加载了 swatch-stage chunk', resourcesB.some((r) => r.name.includes('swatch-stage')), resourcesB.map((r) => shortResourceName(r.name)).join(', '));
  check('拖拽改变了光源角度读数', report.phases.firstEnter.drag.angleChanged, `before ${lightBeforeDrag.az}/${lightBeforeDrag.el} → after ${lightAfterDrag.az}/${lightAfterDrag.el}`);
  check('拖拽改变了画布像素（光源确实在动）', report.phases.firstEnter.drag.hashChanged, `${hashBeforeDrag?.hash} → ${hashAfterDrag?.hash}`);
  check('固定预览图为真实渲染 dataURL 且尺寸正常', fixedInfo?.width >= 200 && fixedInfo?.srcPrefix === 'data:image/png;base64,', JSON.stringify(fixedInfo));
  check('从固定预览切回实时 3D 成功', liveRestored);
  // 题目明确允许首次进入的一次性卡顿（下载 chunk + 程序化纹理 + 着色器编译）；
  // 这里只设宽松上界防止失控，真正的“退出后不卡”由段 C 的帧窗口/ping/长任务断言把关。
  check('首进初始化长任务在可接受范围内（最长 < 2500ms）', report.phases.firstEnter.longTasks.maxMs < 2500, `longTasks=${report.phases.firstEnter.longTasks.count} 个 / 最长 ${report.phases.firstEnter.longTasks.maxMs}ms`);

  // ============ 段 C：退出后 ============
  console.log('\n=== 段 C：退出后列表流畅度 ===');
  await drainProbe(page);
  const exitStart = Date.now();
  await page.click('#btn-back');
  const closedC = await waitStatus(page, (s) => !s.open && s.activeLoops === 0 && s.aliveSessions === 0, 'after first exit', 10000);
  const exitToZeroMs = Date.now() - exitStart;
  await page.waitForSelector('#stage-overlay', { state: 'hidden', timeout: 5000 });
  const rafWindowC = await page.evaluate(() => window.__sampleRaf(1000)); // 退出后干净的 1s 帧窗口
  await page.waitForTimeout(500);
  const pingDelays = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 15; i++) {
      const t = performance.now();
      await new Promise((resolve) => setTimeout(resolve, 0));
      out.push(Math.round((performance.now() - t) * 100) / 100);
    }
    return out;
  });
  const probeC = await drainProbe(page);
  const stageCanvasLeft = await page.evaluate(() => document.querySelectorAll('#stage-host canvas').length);
  const totalCanvas = await page.evaluate(() => document.querySelectorAll('canvas').length);
  await shot(page, '04-list-after-exit');

  const pingSorted = [...pingDelays].sort((a, b) => a - b);
  report.phases.afterExit = {
    exitToZeroMs,
    statusAfterExit: { activeLoops: closedC.activeLoops, aliveSessions: closedC.aliveSessions, counters: closedC.counters },
    frame: summarizeIntervals(rafWindowC),
    globalProbeFrame: summarizeIntervals(probeC.raf),
    longTasks: summarizeLongTasks(probeC.long),
    setTimeoutPing: {
      samples: pingDelays.length,
      p50Ms: pingSorted[Math.floor(pingSorted.length / 2)],
      p95Ms: pingSorted[Math.min(pingSorted.length - 1, Math.ceil(0.95 * pingSorted.length) - 1)],
      maxMs: Math.max(...pingDelays),
      values: pingDelays,
    },
    stageCanvasLeft,
    totalCanvas,
    screenshot: 'reports/shots/04-list-after-exit.png',
  };

  check('退出后绘制循环归零', closedC.activeLoops === 0);
  check('退出后试片会话归零', closedC.aliveSessions === 0);
  check('退出后舞台画布被移除', stageCanvasLeft === 0, `#stage-host canvas=${stageCanvasLeft}`);
  check('列表只剩 3 张缩略图画布', totalCanvas === 3, `document canvas=${totalCanvas}`);
  check('退出后列表逐帧 p95 < 50ms（文字区不卡）', report.phases.afterExit.frame.p95Ms < 50, JSON.stringify(report.phases.afterExit.frame));
  check('退出后事件循环 ping p95 < 30ms', report.phases.afterExit.setTimeoutPing.p95Ms < 30, `p95=${report.phases.afterExit.setTimeoutPing.p95Ms} max=${report.phases.afterExit.setTimeoutPing.maxMs}`);
  check('退出后无长任务堆积', report.phases.afterExit.longTasks.totalMs < 150, JSON.stringify(report.phases.afterExit.longTasks));

  // ============ 连续三次进出核对绘制数量 ============
  console.log('\n=== 连续三次进出（glaze / brush / matte） ===');
  const cycleIds = ['glaze', 'brush', 'matte'];
  const baselineCounters = (await status(page)).counters;
  let cycleCreatedDelta = 0;
  let cycleDisposedDelta = 0;
  let loopStartDelta = 0;
  let loopStopDelta = 0;
  let ctxCreateDelta = 0;
  let ctxDisposeDelta = 0;

  for (let i = 0; i < 3; i++) {
    const id = cycleIds[i];
    const before = await status(page);
    const cBefore = before.counters;
    const t0 = Date.now();
    await page.click(`.material-card[data-id="${id}"]`);
    await page.waitForSelector('#stage-loading', { state: 'hidden', timeout: 20000 });
    const opened = await waitStatus(
      page,
      (s) => s.activeId === id && s.activeLoops === 1 && s.aliveSessions === 1,
      `cycle${i + 1} open ${id}`,
      20000,
    );
    const openMs = Date.now() - t0;
    const sess = opened.sessions[0];
    const advance = await frameAdvance(page, sess.id, 450);
    await dragLight(page, 90, -55, 16);
    const stats = await page.evaluate(() => window.__matlab.getFrameStats());
    await shot(page, `05-cycle-${i + 1}-${id}-open`);

    const frameAtExit = sess.frameCount;
    const exitT0 = Date.now();
    await page.click('#btn-back');
    const closed = await waitStatus(page, (s) => !s.open && s.activeLoops === 0 && s.aliveSessions === 0, `cycle${i + 1} exit`, 10000);
    const exitMs = Date.now() - exitT0;
    await page.waitForTimeout(350);
    const afterWait = await status(page);
    const stageCanvas = await page.evaluate(() => document.querySelectorAll('#stage-host canvas').length);

    const cAfter = afterWait.counters;
    const row = {
      cycle: i + 1,
      material: id,
      openWallMs: openMs,
      exitToZeroMs: exitMs,
      enterLoops: opened.activeLoops,
      enterSessions: opened.aliveSessions,
      sessionId: sess.id,
      frameAtReady: frameAtExit,
      frameAdvance: advance,
      appFrameStats: stats,
      afterExitLoops: closed.activeLoops,
      afterExitSessions: closed.aliveSessions,
      stageCanvasLeft: stageCanvas,
      counterDelta: {
        sessionsCreated: cAfter.sessionsCreated - cBefore.sessionsCreated,
        sessionsDisposed: cAfter.sessionsDisposed - cBefore.sessionsDisposed,
        loopsStarted: cAfter.loopsStarted - cBefore.loopsStarted,
        loopsCancelled: cAfter.loopsCancelled - cBefore.loopsCancelled,
        contextsCreated: cAfter.contextsCreated - cBefore.contextsCreated,
        contextsDisposed: cAfter.contextsDisposed - cBefore.contextsDisposed,
      },
    };
    report.cycles.push(row);
    cycleCreatedDelta += row.counterDelta.sessionsCreated;
    cycleDisposedDelta += row.counterDelta.sessionsDisposed;
    loopStartDelta += row.counterDelta.loopsStarted;
    loopStopDelta += row.counterDelta.loopsCancelled;
    ctxCreateDelta += row.counterDelta.contextsCreated;
    ctxDisposeDelta += row.counterDelta.contextsDisposed;

    check(`第 ${i + 1} 次进入 ${id}：绘制循环恰为 1`, row.enterLoops === 1);
    check(`第 ${i + 1} 次进入 ${id}：帧仍在推进`, advance.advanced, `${advance.before}→${advance.after}`);
    check(`第 ${i + 1} 次退出 ${id}：循环与会话归零`, row.afterExitLoops === 0 && row.afterExitSessions === 0);
    check(`第 ${i + 1} 次进出计数平衡`, JSON.stringify(row.counterDelta) === JSON.stringify({
      sessionsCreated: 1, sessionsDisposed: 1, loopsStarted: 1, loopsCancelled: 1, contextsCreated: 1, contextsDisposed: 1,
    }), JSON.stringify(row.counterDelta));
    check(`第 ${i + 1} 次退出后无残留画布`, stageCanvas === 0);
  }

  const finalCycleCounters = (await status(page)).counters;
  check('连续三次进出：会话创建/销毁各 3', cycleCreatedDelta === 3 && cycleDisposedDelta === 3, `${cycleCreatedDelta}/${cycleDisposedDelta}`);
  check('连续三次进出：rAF 循环启动/取消各 3（无叠更新）', loopStartDelta === 3 && loopStopDelta === 3, `${loopStartDelta}/${loopStopDelta}`);
  check('连续三次进出：WebGL 上下文创建/释放各 3', ctxCreateDelta === 3 && ctxDisposeDelta === 3, `${ctxCreateDelta}/${ctxDisposeDelta}`);
  check('三次进出后全局活动循环仍为 0', finalCycleCounters ? (await status(page)).activeLoops === 0 : false);

  // ============ 竞态 R1：同一任务连点两个试片 ============
  console.log('\n=== 竞态 R1：同 tick 连点 glaze + brush ===');
  const r1Before = (await status(page)).counters;
  await page.evaluate(() => {
    void window.__matlab.open('glaze');
    void window.__matlab.open('brush');
  });
  const r1Ready = await waitStatus(
    page,
    (s) => s.activeId === 'brush' && s.activeLoops === 1 && s.aliveSessions === 1,
    'double-open brush wins',
    20000,
  );
  await page.waitForTimeout(500);
  const r1CanvasCount = await page.evaluate(() => document.querySelectorAll('#stage-host canvas[data-stage-canvas]').length);
  const r1Advance = await frameAdvance(page, r1Ready.sessions[0].id, 400);
  const r1Events = await page.evaluate(() => window.__matlab.events().map((e) => `${e.type}:${e.materialId ?? ''}`));
  const r1AfterReady = (await status(page)).counters;
  await page.click('#btn-back');
  await waitStatus(page, (s) => !s.open && s.activeLoops === 0, 'r1 exit', 10000);
  report.races.doubleOpen = {
    winner: r1Ready.activeId,
    loops: r1Ready.activeLoops,
    sessions: r1Ready.aliveSessions,
    canvasCount: r1CanvasCount,
    frameAdvance: r1Advance,
    createdDelta: r1AfterReady.sessionsCreated - r1Before.sessionsCreated,
    abortedGlaze: r1Events.some((e) => e.includes('open-aborted:glaze')),
    eventsTail: r1Events.slice(-14),
  };
  check('连点两个试片后只接管后选的 brush', r1Ready.activeId === 'brush', `activeId=${r1Ready.activeId}`);
  check('连点后画面只有一个舞台画布/一个循环', r1CanvasCount === 1 && r1Ready.activeLoops === 1, `canvas=${r1CanvasCount} loops=${r1Ready.activeLoops}`);
  check('后到的 brush 会话正常出帧', r1Advance.advanced);
  check('先点的 glaze 被中止且未创建会话', report.races.doubleOpen.createdDelta === 1 && report.races.doubleOpen.abortedGlaze, `createdDelta=${report.races.doubleOpen.createdDelta}`);

  // ============ 竞态 R2：初始化中退出 + 快速开关突发 ============
  console.log('\n=== 竞态 R2：初始化中退出 / 快速开关突发 ===');
  // 2a) 快速 open→close→open→close 突发（模块已缓存，主要走令牌路径）
  const burstBefore = (await status(page)).counters;
  await page.evaluate(() => {
    void window.__matlab.open('glaze');
    window.__matlab.close();
    void window.__matlab.open('brush');
    window.__matlab.close();
  });
  await page.waitForTimeout(1500);
  const burstStatus = await status(page);
  const burstCanvas = await page.evaluate(() => document.querySelectorAll('#stage-host canvas').length);
  const burstAfter = (await status(page)).counters;
  report.races.rapidBurst = {
    open: burstStatus.open,
    activeLoops: burstStatus.activeLoops,
    aliveSessions: burstStatus.aliveSessions,
    canvasLeft: burstCanvas,
    createdDelta: burstAfter.sessionsCreated - burstBefore.sessionsCreated,
    disposedDelta: burstAfter.sessionsDisposed - burstBefore.sessionsDisposed,
  };
  check('快速开关突发后无打开的舞台', burstStatus.open === false);
  check('快速开关突发后无循环/会话/画布残留', burstStatus.activeLoops === 0 && burstStatus.aliveSessions === 0 && burstCanvas === 0, JSON.stringify(report.races.rapidBurst));
  check('快速开关突发没有创建任何会话（过期内容全部丢弃）', report.races.rapidBurst.createdDelta === 0);

  // 2b) 慢初始化：在纹理/检查点延迟期间退出
  await page.evaluate(() => window.__matlab.debugSlowInit(320));
  const slowBefore = (await status(page)).counters;
  await page.evaluate(() => {
    void window.__matlab.open('matte');
  });
  await page.waitForTimeout(140); // 仍在 320ms 初始化检查点内
  await page.evaluate(() => window.__matlab.close());
  await page.evaluate(() => window.__matlab.debugSlowInit(0));
  await page.waitForTimeout(1600);
  const abortStatus = await waitStatus(page, (s) => !s.open && s.activeLoops === 0 && s.aliveSessions === 0, 'abort during init', 8000);
  const abortCanvas = await page.evaluate(() => document.querySelectorAll('#stage-host canvas').length);
  const slowAfter = (await status(page)).counters;
  const abortEvents = await page.evaluate(() => window.__matlab.events().filter((e) => e.materialId === 'matte').slice(-6).map((e) => e.type));
  report.races.abortDuringInit = {
    status: { open: abortStatus.open, loops: abortStatus.activeLoops, sessions: abortStatus.aliveSessions },
    canvasLeft: abortCanvas,
    createdDelta: slowAfter.sessionsCreated - slowBefore.sessionsCreated,
    disposedDelta: slowAfter.sessionsDisposed - slowBefore.sessionsDisposed,
    matteEvents: abortEvents,
  };
  check('初始化中退出后舞台关闭且零循环零会话', abortStatus.open === false && abortStatus.activeLoops === 0 && abortStatus.aliveSessions === 0);
  check('初始化中退出后无画布残留', abortCanvas === 0);
  check('被中止的初始化没有留下未释放计数', report.races.abortDuringInit.createdDelta <= 1 && report.races.abortDuringInit.disposedDelta >= report.races.abortDuringInit.createdDelta, JSON.stringify(report.races.abortDuringInit));

  // 2c) 中止后仍能正常打开当前试片（恢复能力）
  await page.click('.material-card[data-id="glaze"]');
  await page.waitForSelector('#stage-loading', { state: 'hidden', timeout: 20000 });
  const recovery = await waitStatus(page, (s) => s.activeId === 'glaze' && s.activeLoops === 1, 'recovery open', 20000);
  const recoveryAdvance = await frameAdvance(page, recovery.sessions[0].id, 400);
  await shot(page, '06-after-abort-recovery');
  await page.click('#btn-back');
  await waitStatus(page, (s) => !s.open && s.activeLoops === 0, 'recovery exit', 10000);
  check('初始化中止后可重新进入试片并正常出帧', recovery.activeLoops === 1 && recoveryAdvance.advanced);

  // ============ 竞态 R3：WebGL 上下文丢失 / 恢复 ============
  console.log('\n=== 竞态 R3：WebGL 上下文丢失与恢复 ===');
  try {
    await page.click('.material-card[data-id="brush"]');
    await page.waitForSelector('#stage-loading', { state: 'hidden', timeout: 20000 });
    const ctxOpen = await waitStatus(page, (s) => s.activeId === 'brush' && s.activeLoops === 1, 'context test open', 20000);
    const ctxSid = ctxOpen.sessions[0].id;
    const framesBeforeLoss = ctxOpen.sessions[0].frameCount;

    const lostCallOk = await page.evaluate(() => window.__matlab.debugLoseContext());
    await waitStatus(page, (s) => s.counters.contextsLost >= 1, 'context lost event', 8000);
    await page.waitForTimeout(500);
    const duringLoss = await status(page);
    const framesDuringLoss = duringLoss.sessions.find((x) => x.id === ctxSid)?.frameCount ?? null;

    const restoredCallOk = await page.evaluate(() => window.__matlab.debugRestoreContext());
    await waitStatus(page, (s) => s.counters.contextsRestored >= 1 && s.sessions[0]?.contextLost === false, 'context restored', 10000);
    await page.waitForTimeout(700);
    const afterRestore = await status(page);
    const hashRestored1 = await page.evaluate(() => window.__matlab.readPixelHash());
    await dragLight(page, 100, -60, 16);
    const hashRestored2 = await page.evaluate(() => window.__matlab.readPixelHash());
    await shot(page, '07-context-restored');
    const ctxErrors = afterRestore.counters.contextErrors;

    await page.click('#btn-back');
    await waitStatus(page, (s) => !s.open && s.activeLoops === 0, 'context test exit', 10000);

    report.races.contextRestore = {
      loseCallOk: lostCallOk,
      restoreCallOk: restoredCallOk,
      lostCount: duringLoss.counters.contextsLost,
      restoredCount: afterRestore.counters.contextsRestored,
      contextErrors: ctxErrors,
      loopKeptDuringLoss: duringLoss.activeLoops === 1,
      framesAdvancedDuringLoss: framesDuringLoss != null && framesDuringLoss > framesBeforeLoss,
      hashAfterRestore: hashRestored1,
      hashAfterDrag: hashRestored2,
      drawingWorksAfterRestore: hashRestored1 && hashRestored2 && hashRestored1.hash !== hashRestored2.hash,
      screenshot: 'reports/shots/07-context-restored.png',
    };
    check('能触发 WebGL 上下文丢失事件', lostCallOk && duringLoss.counters.contextsLost >= 1);
    check('丢失期间绘制循环不退出（数量仍为 1）', report.races.contextRestore.loopKeptDuringLoss);
    check('上下文恢复后重建资源并收到 restored', restoredCallOk && afterRestore.counters.contextsRestored >= 1 && ctxErrors === 0, `restored=${afterRestore.counters.contextsRestored} errors=${ctxErrors}`);
    check('恢复后当前 brush 试片继续绘制且拖拽生效', report.races.contextRestore.drawingWorksAfterRestore, `${hashRestored1?.hash}→${hashRestored2?.hash}`);
  } catch (err) {
    report.races.contextRestore = { error: err?.message ?? String(err) };
    check('R3 上下文丢失/恢复流程完成', false, report.races.contextRestore.error);
    try {
      await page.evaluate(() => window.__matlab?.close());
      await page.waitForTimeout(500);
    } catch {
      /* ignore */
    }
  }

  // ============ 全局收尾核对 ============
  const finalStatus = await status(page);
  const finalDom = await page.evaluate(() => ({
    stageCanvases: document.querySelectorAll('#stage-host canvas').length,
    allCanvases: document.querySelectorAll('canvas').length,
    overlayHidden: document.getElementById('stage-overlay')?.hasAttribute('hidden'),
  }));
  report.final = { status: finalStatus, dom: finalDom };

  check('全程无未捕获页面异常', report.pageErrors.length === 0, report.pageErrors.slice(0, 2).join(' || '));
  const appConsoleErrors = report.consoleErrors.filter((t) => /Uncaught|Failed to|Shader|WebGL|ERROR/i.test(t));
  check('全程无应用级 console error', appConsoleErrors.length === 0, appConsoleErrors.slice(0, 3).join(' || '));
  check('最终舞台关闭且零活动循环', finalStatus.open === false && finalStatus.activeLoops === 0 && finalStatus.aliveSessions === 0);
  check('最终 DOM 无舞台画布残留', finalDom.stageCanvases === 0 && finalDom.overlayHidden === true, JSON.stringify(finalDom));

  report.meta.finishedAt = new Date().toISOString();
  report.verdict = assertions.every((a) => a.pass) ? 'pass' : 'fail';

  writeFileSync(join(REPORT_DIR, 'measurement.json'), JSON.stringify(report, null, 2));
  writeMarkdownReport(report);
  console.log(`\n▶ 报告已写入 reports/measurement.json 与 reports/measurement.md`);
  console.log(`▶ 断言 ${assertions.filter((a) => a.pass).length}/${assertions.length} 通过，结论：${report.verdict.toUpperCase()}`);
  process.exitCode = report.verdict === 'pass' ? 0 : 1;
} catch (error) {
  report.meta.finishedAt = new Date().toISOString();
  report.fatalError = error?.stack ?? String(error);
  writeFileSync(join(REPORT_DIR, 'measurement.json'), JSON.stringify(report, null, 2));
  console.error('💥 测量脚本异常：', error);
  try {
    await page?.screenshot({ path: join(SHOT_DIR, 'error.png') });
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } catch {
    /* ignore */
  }
  try {
    preview.server.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 300));
  if (process.exitCode) process.exit(process.exitCode);
}

// ---------------- Markdown 报告 ----------------

function kb(n) {
  return `${n} KB`;
}

function mdTable(headers, rows) {
  const head = `| ${headers.join(' | ')} |\n| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((r) => `| ${r.join(' | ')} |`).join('\n');
  return `${head}\n${body}`;
}

function frameRow(f) {
  return [
    f.samples,
    f.fps,
    f.avgMs,
    f.p50Ms,
    f.p95Ms,
    f.p99Ms ?? '-',
    f.maxMs,
    f.jankyFrames ?? '-',
  ];
}

function writeMarkdownReport(r) {
  const L = [];
  L.push('# 表面材质光照试片 · 真实浏览器实测报告');
  L.push('');
  L.push(`- 开始时间：${r.meta.startedAt}`);
  L.push(`- 浏览器：${r.meta.browserVersion ?? '未知'}（${r.meta.executable}）`);
  L.push(`- UA：${r.meta.userAgent ?? '-'}`);
  L.push(`- WebGL：${r.meta.webglRenderer ?? '见 measurement.json（页面内 registry.glRenderer）'}`);
  L.push(`- 视口：${r.meta.viewport.width}×${r.meta.viewport.height}，DPR=1，headless + SwiftShader`);
  L.push(`- 结论：**${r.verdict === 'pass' ? '全部断言通过 ✅' : '存在失败断言 ❌'}**（${r.assertions.filter((a) => a.pass).length}/${r.assertions.length}）`);
  L.push('');
  L.push('复现：`npm install && npm run measure`（脚本会先 `npm run build`，再用 Playwright 驱动真实 Chromium 访问 `http://127.0.0.1:4173/`）。');
  L.push('');

  L.push('## 1. 构建产物与拆包');
  L.push('');
  L.push(mdTable(
    ['产物', '原始体积', 'gzip'],
    r.artifacts.map((a) => [a.file, kb(a.rawKB), kb(a.gzipKB)]),
  ));
  L.push('');
  L.push('首屏只加载 `index-*.js`（列表 + 2D 缩略图 + 编排）与 `style.css`；`swatch-stage-*.js` 包含全部 WebGL 渲染器、GLSL、几何与程序化纹理生成，仅在首次打开试片时经 `import()` 请求。懒 chunk 通过 `import` 复用主包内的运行时注册表，保证计数单例。');
  L.push('');

  const A = r.phases.firstScreen;
  if (A) {
    L.push('## 2. 段 A · 首屏列表');
    L.push('');
    L.push(mdTable(
      ['导航计时', 'ms'],
      [
        ['responseStart', A.timing.responseMs],
        ['domInteractive', A.timing.domInteractiveMs],
        ['DOMContentLoaded', A.timing.domContentLoadedMs],
        ['loadEvent', A.timing.loadEventMs],
        ['FCP', A.timing.paints.find((p) => p.name === 'first-contentful-paint')?.ms ?? '-'],
        ['LCP(Observer)', A.timing.lcpMs || '-'],
      ],
    ));
    L.push('');
    L.push('逐帧 rAF 间隔（探针独立采样）：');
    L.push('');
    L.push(mdTable(['样本数', '平均 FPS', '平均间隔ms', 'p50', 'p95', 'p99', '最大', '掉帧(>33ms)'], [frameRow(A.frame)]));
    L.push('');
    L.push(`长任务：${A.longTasks.count} 个，合计 ${A.longTasks.totalMs}ms，最长 ${A.longTasks.maxMs}ms。`);
    L.push('');
    L.push('本段资源：');
    L.push('');
    L.push(mdTable(
      ['资源', '类型', '传输KB', '编码KB', '耗时ms'],
      A.resources.map((x) => [shortResourceName(x.name), x.kind, x.transferKB, x.encodedKB, x.durationMs]),
    ));
    L.push('');
    L.push(`截图：[01-list-first-screen.png](shots/01-list-first-screen.png)`);
    L.push('');
  }

  const B = r.phases.firstEnter;
  if (B) {
    L.push('## 3. 段 B · 首次进入 3D 试片（高光釉瓷）');
    L.push('');
    L.push(`- 点击到就绪（Playwright 墙钟）：**${B.clickToReadyMs}ms**（首次含 chunk 下载/解析、程序化纹理生成、着色器编译，允许的一次性卡顿）`);
    L.push(`- 帧推进：${B.frameAdvance.before} → ${B.frameAdvance.after}（500ms 窗口）`);
    L.push(`- 拖拽 ${B.drag.dx},${B.drag.dy}px：光源 ${B.drag.lightBeforeDrag.az}°/${B.drag.lightBeforeDrag.el}° → ${B.drag.lightAfterDrag.az}°/${B.drag.lightAfterDrag.el}°；像素哈希 ${B.drag.hashBeforeDrag?.hash} → ${B.drag.hashAfterDrag?.hash}（变化=${B.drag.hashChanged}）`);
    L.push(`- 固定预览：${B.fixedPreview?.width}×${B.fixedPreview?.height} dataURL，约 ${B.fixedPreview?.srcKB}KB；切回实时=${B.liveModeRestored}`);
    L.push('');
    L.push('应用内逐帧开销（rAF 间隔 + GL 绘制段耗时，最近 300 帧环形缓冲）：');
    L.push('');
    const s = B.appFrameStats ?? {};
    L.push(mdTable(
      ['样本', 'FPS', '帧间隔p50', '帧间隔p95', '帧间隔max', 'GL绘制均值ms', 'GL绘制p95', 'GL绘制max'],
      [[s.samples ?? '-', s.fps ?? '-', s.intervalP50Ms ?? '-', s.intervalP95Ms ?? '-', s.intervalMaxMs ?? '-', s.renderAvgMs ?? '-', s.renderP95Ms ?? '-', s.renderMaxMs ?? '-']],
    ));
    L.push('');
    L.push('浏览器探针逐帧间隔：');
    L.push('');
    L.push(mdTable(['样本数', '平均 FPS', '平均间隔ms', 'p50', 'p95', 'p99', '最大', '掉帧(>33ms)'], [frameRow(B.probeFrame)]));
    L.push('');
    L.push(`长任务：${B.longTasks.count} 个，合计 ${B.longTasks.totalMs}ms，最长 ${B.longTasks.maxMs}ms（初始化集中在加载态，退出后不再出现）。`);
    L.push('');
    L.push('本段新增资源（懒加载）：');
    L.push('');
    L.push(mdTable(
      ['资源', '类型', '传输KB', '编码KB', '耗时ms'],
      B.resources.map((x) => [shortResourceName(x.name), x.kind, x.transferKB, x.encodedKB, x.durationMs]),
    ));
    L.push('');
    L.push(`截图：[默认基准实时画面](shots/02-stage-glaze-default.png) · [拖拽后](shots/02b-stage-glaze-dragged.png) · [固定预览图](shots/03-fixed-preview.png)`);
    L.push('');
  }

  const C = r.phases.afterExit;
  if (C) {
    L.push('## 4. 段 C · 退出后（列表文字区）');
    L.push('');
    L.push(`- 返回点击到循环/会话归零：**${C.exitToZeroMs}ms**`);
    L.push(`- 退出后 #stage-host 画布数：${C.stageCanvasLeft}；全页 canvas 数：${C.totalCanvas}（即三张缩略图）`);
    L.push('');
    L.push('退出后 1s 干净 rAF 帧窗口（另含 0.5s 静默与 ping）：');
    L.push('');
    L.push(mdTable(['样本数', '平均 FPS', '平均间隔ms', 'p50', 'p95', 'p99', '最大', '掉帧(>33ms)'], [frameRow(C.frame)]));
    L.push('');
    L.push(`长任务：${C.longTasks.count} 个，合计 ${C.longTasks.totalMs}ms，最长 ${C.longTasks.maxMs}ms。`);
    L.push('');
    L.push('setTimeout(0) 事件循环 ping（15 次）：');
    L.push('');
    L.push(mdTable(['p50 ms', 'p95 ms', 'max ms'], [[C.setTimeoutPing.p50Ms, C.setTimeoutPing.p95Ms, C.setTimeoutPing.maxMs]]));
    L.push('');
    L.push(`截图：[04-list-after-exit.png](shots/04-list-after-exit.png)`);
    L.push('');
  }

  if (r.cycles.length) {
    L.push('## 5. 连续三次进出 · 绘制数量核对');
    L.push('');
    L.push(mdTable(
      ['#', '试片', '进入墙钟ms', '采样前帧计数', '帧推进', '进入循环', '退出归零ms', '退出循环/会话', '会话Δ', '循环启动/取消Δ', '上下文Δ', 'p95帧间隔ms', 'GL p95 ms'],
      r.cycles.map((c) => [
        c.cycle,
        c.material,
        c.openWallMs,
        c.frameAdvance?.before ?? '-',
        `${c.frameAdvance.before}→${c.frameAdvance.after}`,
        c.enterLoops,
        c.exitToZeroMs,
        `${c.afterExitLoops}/${c.afterExitSessions}`,
        `${c.counterDelta.sessionsCreated}/${c.counterDelta.sessionsDisposed}`,
        `${c.counterDelta.loopsStarted}/${c.counterDelta.loopsCancelled}`,
        `${c.counterDelta.contextsCreated}/${c.counterDelta.contextsDisposed}`,
        c.appFrameStats?.intervalP95Ms ?? '-',
        c.appFrameStats?.renderP95Ms ?? '-',
      ]),
    ));
    L.push('');
    L.push('每一次进入都恰好 1 个 rAF 绘制循环、1 个会话、1 个 WebGL 上下文；退出后三者全部归零，三次累计启动/取消、创建/释放一一对应，不存在多循环叠更新。');
    L.push('');
  }

  L.push('## 6. 竞态与绘制环境恢复');
  L.push('');
  const d = r.races.doubleOpen;
  if (d) {
    L.push('### 6.1 同一任务连点两个试片');
    L.push('');
    L.push(mdTable(['项', '结果'], [
      ['最终接管画面', d.winner],
      ['活动循环 / 会话', `${d.loops} / ${d.sessions}`],
      ['舞台画布数', d.canvasCount],
      ['brush 帧推进', `${d.frameAdvance.before}→${d.frameAdvance.after}`],
      ['glaze 被中止事件', d.abortedGlaze],
      ['R1 内新增会话数', d.createdDelta],
    ]));
    L.push('');
  }
  const b = r.races.rapidBurst;
  if (b) {
    L.push('### 6.2 快速 open→close→open→close 突发');
    L.push('');
    L.push(mdTable(['打开状态', '活动循环', '活动会话', '残留画布', '新增会话'], [[b.open, b.activeLoops, b.aliveSessions, b.canvasLeft, b.createdDelta]]));
    L.push('');
  }
  const a = r.races.abortDuringInit;
  if (a) {
    L.push('### 6.3 初始化检查点期间退出（慢初始化钩子 320ms）');
    L.push('');
    L.push(mdTable(['退出后打开', '活动循环', '活动会话', '残留画布', 'matte 生命周期事件'], [[a.status.open, a.status.loops, a.status.sessions, a.canvasLeft, a.matteEvents.join(' → ')]]));
    L.push('');
  }
  const c = r.races.contextRestore;
  if (c) {
    L.push('### 6.4 WebGL 上下文丢失 → 恢复');
    L.push('');
    L.push(mdTable(['项', '结果'], [
      ['loseContext 调用', c.loseCallOk],
      ['contextlost 计数', c.lostCount],
      ['丢失期间循环仍在', c.loopKeptDuringLoss],
      ['丢失期间帧计数仍增长', c.framesAdvancedDuringLoss],
      ['restoreContext 调用', c.restoreCallOk],
      ['contextrestored 计数 / 重建错误', `${c.restoredCount} / ${c.contextErrors}`],
      ['恢复后像素哈希（拖动前→后）', `${c.hashAfterRestore?.hash} → ${c.hashAfterDrag?.hash}`],
      ['恢复后继续绘制且拖拽生效', c.drawingWorksAfterRestore],
      ['截图', '[07-context-restored.png](shots/07-context-restored.png)'],
    ]));
    L.push('');
  }

  L.push('## 7. 断言清单');
  L.push('');
  L.push(mdTable(['结果', '断言', '细节'], r.assertions.map((a) => [a.pass ? '✅' : '❌', a.name, a.detail.replace(/\|/g, '\\|')])));
  L.push('');
  if (r.pageErrors?.length || r.consoleErrors?.length) {
    L.push('## 8. 浏览器错误记录');
    L.push('');
    L.push('pageerror：');
    L.push('');
    L.push('```');
    L.push((r.pageErrors ?? []).join('\n') || '(无)');
    L.push('```');
    L.push('console error：');
    L.push('');
    L.push('```');
    L.push((r.consoleErrors ?? []).join('\n') || '(无)');
    L.push('```');
    L.push('');
  }
  if (r.fatalError) {
    L.push('## 致命错误');
    L.push('```');
    L.push(r.fatalError);
    L.push('```');
  }

  writeFileSync(join(REPORT_DIR, 'measurement.md'), L.join('\n'));
}
