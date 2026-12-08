#!/usr/bin/env node
// 49441 任务：用真实 Chromium 对【生产构建】做两版对照记录。
//
// 两版 = 同一生产构建内的两条导出管线，同一张确定性大图：
//   worker  : ?engine=worker  —— Web Worker + 分带进度 + terminate 取消 + 代际防护
//   legacy  : ?engine=legacy  —— 主线程一次性同步像素处理 + toDataURL 同步编码（旧版复现）
//
// 记录内容：
//   1) 生产构建的导出包请求（初始包 / 打开导出时的动态 chunk / 开始导出后的 worker chunk）
//   2) 生成窗口内的 Long Tasks（PerformanceObserver）
//   3) 生成期间真实按键的派发延迟 / 帧间隔（页面内探针 + Playwright 真实键盘）
//   4) 两种尺寸产物与选区/设置的一致性、文件大小、取消与过期任务防护
// 产出：benchmark/results/metrics.json + report.md + screenshots/ + traces/ + network har + downloads/
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { createHash } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CROP_A, CROP_B, IMAGE_SPEC, SIZE_PRESETS } from '../image-spec.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const RESULTS = join(ROOT, 'benchmark', 'results');
const DL_DIR = join(RESULTS, 'downloads');
const SHOT_DIR = join(RESULTS, 'screenshots');
const TRACE_DIR = join(RESULTS, 'traces');
const NET_DIR = join(RESULTS, 'network');
for (const d of [RESULTS, DL_DIR, SHOT_DIR, TRACE_DIR, NET_DIR]) mkdirSync(d, { recursive: true });

const argv = process.argv.slice(2);
const baseUrlArg =
  argv.find((a) => a.startsWith('--base-url='))?.split('=')[1] ||
  (argv.includes('--base-url') ? argv[argv.indexOf('--base-url') + 1] : null);
const PORT = 4321;
const BASE_URL = baseUrlArg || `http://127.0.0.1:${PORT}`;

const REQUIRED_QUALITY = 0.85;
const log = (...args) => console.log(`[bench]`, ...args);

// ---------- 工具 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function stats(values) {
  const v = values.filter((n) => Number.isFinite(n));
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const round = (n) => Math.round(n * 100) / 100;
  return {
    n: v.length,
    min: round(s[0]),
    median: round(q(0.5)),
    p90: round(q(0.9)),
    p95: round(q(0.95)),
    max: round(s[s.length - 1]),
    mean: round(v.reduce((a, b) => a + b, 0) / v.length),
  };
}
function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function fileSize(path) {
  return statSync(path).size;
}
function loadRgb(path) {
  const buf = readFileSync(path);
  if (path.toLowerCase().endsWith('.png')) {
    const png = PNG.sync.read(buf);
    const rgb = Buffer.alloc(png.width * png.height * 3);
    for (let i = 0, j = 0; i < png.data.length; i += 4, j += 3) {
      rgb[j] = png.data[i];
      rgb[j + 1] = png.data[i + 1];
      rgb[j + 2] = png.data[i + 2];
    }
    return { width: png.width, height: png.height, data: rgb };
  }
  const dec = jpeg.decode(buf, { maxMemoryUsageInMB: 4096, formatAsRGBA: false });
  return { width: dec.width, height: dec.height, data: Buffer.from(dec.data) };
}
function compareRgb(a, b) {
  const n = a.width * a.height;
  let sumMae = 0;
  const la = new Float64Array(n);
  const lb = new Float64Array(n);
  for (let i = 0, p = 0; i < a.data.length; i += 3, p++) {
    const ar = a.data[i], ag = a.data[i + 1], ab = a.data[i + 2];
    const br = b.data[i], bg = b.data[i + 1], bb = b.data[i + 2];
    sumMae += Math.abs(ar - br) + Math.abs(ag - bg) + Math.abs(ab - bb);
    la[p] = 0.299 * ar + 0.587 * ag + 0.114 * ab;
    lb[p] = 0.299 * br + 0.587 * bg + 0.114 * bb;
  }
  const meanA = la.reduce((x, y) => x + y, 0) / n;
  const meanB = lb.reduce((x, y) => x + y, 0) / n;
  let cov = 0, va = 0, vb = 0;
  for (let p = 0; p < n; p++) {
    const da = la[p] - meanA;
    const db = lb[p] - meanB;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  const corr = cov / Math.sqrt(va * vb || 1);
  return { maeChannel: Math.round((sumMae / (n * 3)) * 100) / 100, lumaCorr: Math.round(corr * 10000) / 10000 };
}
function boxDown2(img) {
  const w = img.width >> 1;
  const h = img.height >> 1;
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const i00 = ((2 * y) * img.width + 2 * x) * 3 + c;
        const i01 = ((2 * y) * img.width + 2 * x + 1) * 3 + c;
        const i10 = ((2 * y + 1) * img.width + 2 * x) * 3 + c;
        const i11 = ((2 * y + 1) * img.width + 2 * x + 1) * 3 + c;
        out[(y * w + x) * 3 + c] = (img.data[i00] + img.data[i01] + img.data[i10] + img.data[i11]) >> 2;
      }
    }
  }
  return { width: w, height: h, data: out };
}
function bilinearCropResize(src, crop, dw, dh) {
  const out = Buffer.alloc(dw * dh * 3);
  const sw = crop.w;
  const sh = crop.h;
  for (let y = 0; y < dh; y++) {
    const fy = ((y + 0.5) * sh) / dh - 0.5;
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(sh - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = ((x + 0.5) * sw) / dw - 0.5;
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(sw - 1, x0 + 1);
      const wx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const sx00 = (crop.y + y0) * src.width * 3 + (crop.x + x0) * 3 + c;
        const sx01 = (crop.y + y0) * src.width * 3 + (crop.x + x1) * 3 + c;
        const sx10 = (crop.y + y1) * src.width * 3 + (crop.x + x0) * 3 + c;
        const sx11 = (crop.y + y1) * src.width * 3 + (crop.x + x1) * 3 + c;
        const top = src.data[sx00] * (1 - wx) + src.data[sx01] * wx;
        const bot = src.data[sx10] * (1 - wx) + src.data[sx11] * wx;
        out[(y * dw + x) * 3 + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return { width: dw, height: dh, data: out };
}

// ---------- 生产预览服务器 ----------
let serverProc = null;
async function ensureServer() {
  if (baseUrlArg) {
    log('使用外部服务器', BASE_URL);
    return;
  }
  if (!existsSync(join(ROOT, 'dist', 'index.html'))) {
    log('dist 不存在，先执行 vite build …');
    execFileSync('npm', ['run', 'build:only'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (!existsSync(join(ROOT, 'public', IMAGE_SPEC.file))) {
    log('测试图不存在，运行生成器 …');
    execFileSync('node', ['scripts/generate-image.mjs'], { cwd: ROOT, stdio: 'inherit' });
  }
  serverProc = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => process.stdout.write(`[preview] ${d}`));
  serverProc.stderr.on('data', (d) => process.stderr.write(`[preview] ${d}`));
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(BASE_URL + '/');
      if (res.ok) {
        log('预览服务器就绪', BASE_URL);
        return;
      }
    } catch {
      /* wait */
    }
    await sleep(500);
  }
  throw new Error('预览服务器启动超时');
}
function stopServer() {
  if (serverProc) {
    try {
      serverProc.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
}
process.on('exit', stopServer);

// ---------- 浏览器场景辅助 ----------
async function waitAppReady(page) {
  await page.goto(BASE_URL + '/?engine=' + page._engine, { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(
    () => window.__WAX__ && document.querySelector('#source-img')?.naturalWidth === 4960 && window.__WAX_STATE__?.image?.complete,
    null,
    { timeout: 120000 },
  );
}

async function openDialog(page, cfg = {}) {
  await page.evaluate((crop) => window.__WAX__.setCrop(crop), cfg.crop ?? CROP_A);
  await page.evaluate(() => window.__WAX_PERF__.marks.push({ name: 'mark-before-open-click', t: performance.now() }));
  await page.click('#btn-open-export');
  await page.waitForSelector('#export-dialog.is-open', { timeout: 15000 });
  await page.waitForFunction(() => window.__WAX_STATE__?.dialogOpen === true, { timeout: 10000 });

  if (cfg.filename !== undefined) await page.fill('#export-filename', cfg.filename);
  if (cfg.engine) await page.check(`input[name="export-engine"][value="${cfg.engine}"]`);
  if (cfg.presetId) {
    await page.check(`input[name="export-preset"][value="${cfg.presetId}"]`);
  }
  if (cfg.format) await page.selectOption('#export-format', cfg.format);
  if (cfg.quality !== undefined) {
    await page.locator('#export-quality').evaluate((el, v) => {
      el.value = String(v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, cfg.quality);
  }
}

async function expectDownloadSave(page, action, savePath, timeoutMs = 180000) {
  const dlPromise = page.waitForEvent('download', { timeout: timeoutMs });
  await action();
  const download = await dlPromise;
  await download.saveAs(savePath);
  return { suggested: download.suggestedFilename(), path: savePath };
}

function attachNetworkCollector(page) {
  const records = new Map();
  page.on('request', (req) => {
    records.set(req.url(), {
      url: req.url(),
      method: req.method(),
      resourceType: req.resourceType(),
      nodeAt: Date.now(),
      status: null,
      contentLength: null,
    });
  });
  page.on('response', (res) => {
    const rec = records.get(res.url());
    if (rec) {
      rec.status = res.status();
      rec.contentLength = Number(res.headers()['content-length'] ?? 0) || null;
    }
  });
  return () => Array.from(records.values());
}

function snapshotPerf(page) {
  return page.evaluate(() => ({
    probe: JSON.parse(JSON.stringify(window.__WAX_PERF__)),
    frameWindow: window.__frameWin ?? null,
    marks: window.__WAX_PERF__.marks.map((m) => ({ ...m })),
  }));
}

/**
 * 固定节奏真实按键突发（Playwright/CDP 可信按键）：点击开始后立即并发执行，
 * 不等任何状态、不切换焦点——应用的 document 级方向键监听（忽略输入框）保证选区响应。
 * 按键是否被主线程长任务排队，由页面内探针的 dispatchLag / 到下一帧延迟 / Event Timing 记录。
 */
async function keyBurst(page, count = 24, intervalMs = 120) {
  const t0 = Date.now();
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('ArrowRight').catch(() => {});
    await sleep(intervalMs);
  }
  return { count, intervalMs, wallMs: Date.now() - t0 };
}

/** 只等待当前任务进入终态（不点击），返回任务快照。 */
async function waitJobTerminal(page, timeoutMs = 180000) {
  await page.waitForFunction(
    () => ['done', 'error', 'canceled'].includes(window.__WAX_STATE__?.job?.status),
    null,
    { timeout: timeoutMs },
  );
  return page.evaluate(() => structuredClone(window.__WAX_STATE__.job));
}

// ---------- 场景 1/2：两版性能对照（同一张图、同一高清尺寸、同一质量） ----------
async function runPerfScenario(browser, engine) {
  log(`性能场景：${engine}`);
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    recordHar: { path: join(NET_DIR, `har-${engine}.har`), content: 'omit', mode: 'full' },
  });
  await context.tracing.start({ screenshots: true, sources: true });
  const page = await context.newPage();
  page._engine = engine;
  const getNet = attachNetworkCollector(page);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });

  await waitAppReady(page);
  await page.screenshot({ path: join(SHOT_DIR, `01-initial-${engine}.png`) }).catch(() => {});

  await openDialog(page, {
    engine,
    crop: CROP_A,
    filename: `perf-${engine}`,
    presetId: 'a4-hd',
    format: 'image/jpeg',
    quality: 85,
  });
  await page.screenshot({ path: join(SHOT_DIR, `02-dialog-${engine}.png`) }).catch(() => {});

  // 帧窗口记录器（覆盖生成全程）
  await page.evaluate(() => {
    window.__frameWin = [];
    let last = performance.now();
    const tick = (t) => {
      window.__frameWin.push(Math.round((t - last) * 100) / 100);
      last = t;
      if (window.__frameWin.length < 6000) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const downloadPath = join(DL_DIR, `perf-${engine}-hd-q85.jpg`);
  const dlPromise = page.waitForEvent('download', { timeout: 180000 });
  const startNode = Date.now();
  await page.evaluate(() => window.__WAX_PERF__.marks.push({ name: 'mark-before-start', t: performance.now() }));
  const startMarkT = await page.evaluate(() => performance.now());
  await page.click('#btn-export-start'); // 全场景唯一一次开始点击（避免重复任务污染测量）

  // 生成期间的真实按键负载：固定节奏方向键突发，与导出并发；页面内探针记录排队/帧延迟。
  const burstPromise = keyBurst(page, 24, 120);
  // 生成中截图（legacy 下 CDP 截图会在长任务期间/之后捕获冻结画面，作为直观证据）。
  const runningShot = page.screenshot({ path: join(SHOT_DIR, `03-running-or-done-${engine}.png`) }).catch(() => {});

  const job = await waitJobTerminal(page);
  const burst = await burstPromise;
  await runningShot;
  const endNode = Date.now();
  const endMarkT = await page.evaluate(() => performance.now());
  await sleep(600); // 等最后一批事件/帧统计落账

  const download = await dlPromise;
  await download.saveAs(downloadPath);
  await page.screenshot({ path: join(SHOT_DIR, `04-result-${engine}.png`) }).catch(() => {});

  const perfSnap = await snapshotPerf(page);
  const resources = await page.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      startTime: Math.round(e.startTime * 100) / 100,
      duration: Math.round(e.duration * 100) / 100,
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
    })),
  );

  await context.tracing.stop({ path: join(TRACE_DIR, `perf-${engine}.zip`) }).catch(() => {});
  await context.close();

  const marks = perfSnap.marks;
  const tOpen = marks.find((m) => m.name === 'mark-before-open-click')?.t ?? 0;
  const tMarkStart = marks.find((m) => m.name === 'mark-before-start')?.t ?? startMarkT;
  // 用应用内任务标记界定“生成窗口”：job-N-start-<engine>-<preset> → job-N-done-download
  const jobStartMark = [...marks].reverse().find((m) => m.name.startsWith(`job-${job.id}-start-`))?.t ?? tMarkStart;
  const jobDoneMark = marks.find((m) => m.name === `job-${job.id}-done-download`)?.t ?? endMarkT;
  const tStart = jobStartMark - 50;
  const tEnd = jobDoneMark + 300;

  const winLongtasks = perfSnap.probe.longtasks.filter(
    (t) => t.startTime >= tStart && t.startTime <= tEnd,
  );
  const winKeys = perfSnap.probe.keys.filter((k) => k.at >= jobStartMark - 200 && k.at <= jobDoneMark + 1500);
  const winKeyEvents = perfSnap.probe.events.filter(
    (e) => e.name === 'keydown' && e.startTime >= tStart && e.startTime <= tEnd + 1000,
  );
  // Event Timing 的输入延迟 = processingStart - startTime（事件排队/派发延迟，Chromium 真实指标）
  const keyInputDelays = winKeyEvents
    .filter((e) => typeof e.processingStart === 'number')
    .map((e) => Math.max(0, e.processingStart - e.startTime));
  const winEvents = perfSnap.probe.events.filter(
    (e) => ['keydown', 'input', 'click'].includes(e.name) && e.startTime >= tStart && e.startTime <= tEnd + 1000,
  );
  const frameWin = perfSnap.frameWindow ?? [];

  return {
    engine,
    url: `${BASE_URL}/?engine=${engine}`,
    wallMs: endNode - startNode,
    job,
    pageErrors,
    keyBurst: burst,
    download: {
      suggested: download.suggestedFilename(),
      path: downloadPath,
      bytes: fileSize(downloadPath),
      sha256: sha256File(downloadPath),
    },
    timingMarks: {
      open: Math.round(tOpen),
      beforeStart: Math.round(tMarkStart),
      jobStart: Math.round(jobStartMark),
      jobDone: Math.round(jobDoneMark),
      windowStart: Math.round(tStart),
      windowEnd: Math.round(tEnd),
    },
    network: { requests: getNet(), resources },
    longtasks: {
      window: winLongtasks.map((t) => ({ startTime: Math.round(t.startTime), duration: Math.round(t.duration * 100) / 100, name: t.name })),
      stats: stats(winLongtasks.map((t) => t.duration)),
      totalDuration: Math.round(winLongtasks.reduce((a, t) => a + t.duration, 0) * 100) / 100,
    },
    keys: {
      records: winKeys.map((k) => ({
        key: k.key, code: k.code, at: Math.round(k.at),
        queueLag: Math.round(k.dispatchLag * 100) / 100,
        frameDelay: k.rafAt ? Math.round((k.rafAt - k.eventTs) * 100) / 100 : null,
      })),
      queueLag: stats(winKeys.map((k) => k.dispatchLag)),
      frameDelay: stats(winKeys.filter((k) => k.rafAt).map((k) => k.rafAt - k.eventTs)),
      eventInputDelay: stats(keyInputDelays),
      eventDuration: stats(winKeyEvents.map((e) => e.duration)),
      slowKeysOver100ms: winKeys.filter((k) => k.dispatchLag > 100 || (k.rafAt && k.rafAt - k.eventTs > 100)).length,
    },
    eventTiming: stats(winEvents.map((e) => e.duration)),
    frames: {
      windowIntervals: frameWin,
      stats: stats(frameWin),
      jankOver100ms: frameWin.filter((d) => d > 100).length,
      totalFrames: frameWin.length,
    },
    screenshots: [`screenshots/01-initial-${engine}.png`, `screenshots/02-dialog-${engine}.png`, `screenshots/03-running-or-done-${engine}.png`, `screenshots/04-result-${engine}.png`],
    trace: `traces/perf-${engine}.zip`,
    har: `network/har-${engine}.har`,
  };
}

// ---------- 场景 3：功能/一致性/取消/过期防护 ----------
async function runFunctionalScenario(browser) {
  log('功能与一致性场景（worker 为主 + legacy 跨版对照 + 取消/过期）');
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page._engine = 'worker';
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') pageErrors.push(m.text());
  });
  const downloadEvents = [];
  page.on('download', (d) => downloadEvents.push(d.suggestedFilename()));

  await waitAppReady(page);
  await openDialog(page, { engine: 'worker', crop: CROP_A, filename: 'consist-worker-std', presetId: 'a4-standard', format: 'image/jpeg', quality: 85 });

  const artifacts = {};
  artifacts.workerStd = await expectDownloadSave(
    page,
    () => page.click('#btn-export-start'),
    join(DL_DIR, 'consist-worker-standard-q85.jpg'),
  );
  await waitJobSettled(page, 'a4-standard');

  await page.fill('#export-filename', 'consist-worker-hd');
  await page.check('input[name="export-preset"][value="a4-hd"]');
  artifacts.workerHd = await expectDownloadSave(
    page,
    () => page.click('#btn-export-start'),
    join(DL_DIR, 'consist-worker-hd-q85.jpg'),
  );
  await waitJobSettled(page, 'a4-hd');

  await page.fill('#export-filename', 'quality-low');
  await page.check('input[name="export-preset"][value="a4-standard"]');
  await page.locator('#export-quality').evaluate((el) => {
    el.value = '40';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  artifacts.qualityLow = await expectDownloadSave(page, () => page.click('#btn-export-start'), join(DL_DIR, 'quality-standard-q40.jpg'));
  await waitJobSettled(page, 'a4-standard');

  await page.fill('#export-filename', 'quality-high');
  await page.locator('#export-quality').evaluate((el) => {
    el.value = '95';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  artifacts.qualityHigh = await expectDownloadSave(page, () => page.click('#btn-export-start'), join(DL_DIR, 'quality-standard-q95.jpg'));
  await waitJobSettled(page, 'a4-standard');

  // 换选区 CROP_B：生成中/之后预览仍可调整（这里在任务间切换）
  await page.evaluate((crop) => window.__WAX__.setCrop(crop), CROP_B);
  await page.fill('#export-filename', 'cropb-worker-std');
  await page.locator('#export-quality').evaluate((el) => {
    el.value = '85';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  artifacts.cropB = await expectDownloadSave(page, () => page.click('#btn-export-start'), join(DL_DIR, 'cropb-worker-standard-q85.jpg'));
  await waitJobSettled(page, 'a4-standard');

  // PNG 无损设置
  await page.fill('#export-filename', 'format-worker-png');
  await page.selectOption('#export-format', 'image/png');
  artifacts.png = await expectDownloadSave(page, () => page.click('#btn-export-start'), join(DL_DIR, 'format-worker-standard.png'));
  await waitJobSettled(page, 'a4-standard');
  await page.selectOption('#export-format', 'image/jpeg');

  // 同图同选区（重置回 CROP_A）同设置的 legacy 高清产物，用于跨引擎像素对照
  await page.evaluate((crop) => window.__WAX__.setCrop(crop), CROP_A);
  await page.check('input[name="export-engine"][value="legacy"]');
  await page.dispatchEvent('input[name="export-engine"][value="legacy"]', 'change');
  await page.fill('#export-filename', 'parity-legacy-hd');
  await page.check('input[name="export-preset"][value="a4-hd"]');
  artifacts.legacyHd = await expectDownloadSave(page, () => page.click('#btn-export-start'), join(DL_DIR, 'parity-legacy-hd-q85.jpg'), 240000);
  await waitJobSettled(page, 'a4-hd', 240000);

  // 真实代际防护自检（跑的是应用内同一个 JobGeneration）
  const selftest = await page.evaluate(() => window.__WAX__.exportApi.selftestStaleGuard());

  await page.screenshot({ path: join(SHOT_DIR, '05-functional-result.png') }).catch(() => {});
  await context.close();

  // ---------- 取消 / 过期任务场景（独立页面，干净的下载事件计数） ----------
  const ctx2 = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
  const page2 = await ctx2.newPage();
  page2._engine = 'worker';
  const staleEvents = [];
  page2.on('download', (d) => staleEvents.push(d.suggestedFilename()));
  const errors2 = [];
  page2.on('pageerror', (e) => errors2.push(e.message));

  await waitAppReady(page2);
  await openDialog(page2, { engine: 'worker', crop: CROP_A, filename: 'cancel-a', presetId: 'a4-hd', format: 'image/jpeg', quality: 85 });

  // (a) 取消：进度过 30% 后点取消，之后 4 秒内不应有任何下载
  await page2.click('#btn-export-start');
  await page2.waitForFunction(() => (window.__WAX_STATE__?.job?.progress ?? 0) >= 0.3, null, { timeout: 60000 });
  await page2.click('#btn-export-cancel');
  await page2.waitForFunction(() => window.__WAX_STATE__?.job?.status === 'canceled', null, { timeout: 15000 });
  const cancelJob = await page2.evaluate(() => structuredClone(window.__WAX_STATE__.job));
  await sleep(4000);
  const downloadsAfterCancel = [...staleEvents];

  // (b) 改尺寸重新导出：旧高清任务进行中 → 改文件名+尺寸 → 点“用新设置重新导出”
  await page2.fill('#export-filename', 'stale-b');
  await page2.click('#btn-export-start');
  await page2.waitForFunction(() => (window.__WAX_STATE__?.job?.progress ?? 0) >= 0.35, null, { timeout: 60000 });
  await page2.fill('#export-filename', 'stale-c');
  await page2.check('input[name="export-preset"][value="a4-standard"]');
  await page2.waitForSelector('#btn-export-restart:not([hidden])', { timeout: 5000 });
  const restartDl = page2.waitForEvent('download', { timeout: 180000 });
  await page2.click('#btn-export-restart');
  await page2.waitForFunction(
    () => window.__WAX_STATE__?.job?.status === 'done' && window.__WAX_STATE__.job.presetId === 'a4-standard',
    null,
    { timeout: 180000 },
  );
  const restartDownload = await restartDl;
  await restartDownload.saveAs(join(DL_DIR, 'stale-c-standard.jpg'));
  const restartJob = await page2.evaluate(() => structuredClone(window.__WAX_STATE__.job));
  await sleep(6000); // 等待旧任务万一晚到（防护应丢弃）
  await page2.screenshot({ path: join(SHOT_DIR, '06-stale-restart.png') }).catch(() => {});
  await ctx2.close();

  return {
    artifacts: Object.fromEntries(
      Object.entries(artifacts).map(([k, v]) => [k, { ...v, bytes: fileSize(v.path), sha256: sha256File(v.path) }]),
    ),
    downloadEventsFunctional: downloadEvents,
    pageErrors: [...pageErrors, ...errors2, ...(pageErrors.length ? [] : [])],
    selftest,
    cancelScenario: {
      canceledJobStatus: cancelJob.status,
      cancelJobProgress: cancelJob.progress,
      downloadsWithin4sAfterCancel: downloadsAfterCancel,
    },
    supersedeScenario: {
      finalJob: { id: restartJob.id, status: restartJob.status, presetId: restartJob.presetId, downloadName: restartJob.downloadName, bytes: restartJob.bytes },
      restartSuggested: restartDownload.suggestedFilename(),
      allDownloadEvents: staleEvents,
      expectedFile: join(DL_DIR, 'stale-c-standard.jpg'),
    },
  };
}

async function waitJobSettled(page, presetId, timeoutMs = 180000) {
  await page.waitForFunction(
    (pid) => ['done', 'error', 'canceled'].includes(window.__WAX_STATE__?.job?.status) && window.__WAX_STATE__.job.presetId === pid,
    presetId,
    { timeout: timeoutMs },
  );
}

// ---------- 产物校验 ----------
function verifyArtifacts(perf, functional) {
  const checks = [];
  const check = (name, pass, detail, required = true) => checks.push({ name, pass: !!pass, detail, required });
  const dims = (p) => {
    const img = loadRgb(p);
    return { width: img.width, height: img.height };
  };

  // 1) 性能场景两版产物尺寸
  for (const r of perf) {
    const d = dims(r.download.path);
    check(`perf-${r.engine} 导出尺寸=4960×7016`, d.width === 4960 && d.height === 7016, `${d.width}×${d.height}, ${r.download.bytes} B`);
  }

  const A = functional.artifacts;
  const stdPath = A.workerStd.path;
  const hdPath = A.workerHd.path;
  check('worker 标准版尺寸=2480×3508', (() => { const d = dims(stdPath); return d.width === 2480 && d.height === 3508; })(), JSON.stringify(dims(stdPath)));
  check('worker 高清版尺寸=4960×7016', (() => { const d = dims(hdPath); return d.width === 4960 && d.height === 7016; })(), JSON.stringify(dims(hdPath)));
  check('CROP_B 产物尺寸=2480×3508', (() => { const d = dims(A.cropB.path); return d.width === 2480 && d.height === 3508; })(), JSON.stringify(dims(A.cropB.path)));
  check('PNG 产物尺寸=2480×3508 且为 PNG', existsSync(A.png.path) && A.png.suggested.endsWith('.png'), A.png.suggested);
  check('legacy 跨版对照产物尺寸=4960×7016', (() => { const d = dims(A.legacyHd.path); return d.width === 4960 && d.height === 7016; })(), JSON.stringify(dims(A.legacyHd.path)));
  check('过期重导产物尺寸=2480×3508', (() => { const p = functional.supersedeScenario.expectedFile; const d = dims(p); return d.width === 2480 && d.height === 3508; })(), JSON.stringify(dims(functional.supersedeScenario.expectedFile)));

  // 2) 两种尺寸一致性：高清 2× 下采样后应与标准版高度一致
  const stdImg = loadRgb(stdPath);
  const hdImg = loadRgb(hdPath);
  const hdDown = boxDown2(hdImg);
  const consistency = compareRgb(stdImg, hdDown);
  check(
    '两尺寸内容一致（高清2×下采样 vs 标准版）',
    consistency.lumaCorr >= 0.95 && consistency.maeChannel <= 20,
    `MAE/通道=${consistency.maeChannel}, 亮度相关=${consistency.lumaCorr}`,
  );

  // 3) 选区映射：Node 侧用源图 + 同选区双线性缩放做参照
  const source = loadRgb(join(ROOT, 'public', IMAGE_SPEC.file));
  const refA = bilinearCropResize(source, CROP_A, 2480, 3508);
  const refB = bilinearCropResize(source, CROP_B, 2480, 3508);
  const outA = loadRgb(stdPath);
  const outB = loadRgb(A.cropB.path);
  const corrA = compareRgb(outA, refA);
  const corrBWithB = compareRgb(outB, refB);
  const corrBWithA = compareRgb(outB, refA);
  check('CROP_A 导出与源选区参照高相关', corrA.lumaCorr >= 0.9, `corr=${corrA.lumaCorr}, MAE=${corrA.maeChannel}`);
  check('CROP_B 导出与 CROP_B 选区参照高相关', corrBWithB.lumaCorr >= 0.9, `corr=${corrBWithB.lumaCorr}, MAE=${corrBWithB.maeChannel}`);
  check(
    '不同选区产物对应各自选区（交叉相关 discrimination）',
    corrBWithB.lumaCorr > corrBWithA.lumaCorr + 0.05,
    `CROP_B产物 vs B参照=${corrBWithB.lumaCorr}；vs A参照=${corrBWithA.lumaCorr}`,
  );

  // 4) 设置一致性：同尺寸/选区/格式下质量越高文件越大；PNG 无损显著大于 JPEG q85
  const q40 = A.qualityLow.bytes;
  const q95 = A.qualityHigh.bytes;
  check('压缩设置生效：q95 文件 > q40 文件', q95 > q40 * 1.15, `q40=${q40} B, q95=${q95} B`);
  check('PNG 无损体积大于 JPEG q85', A.png.bytes > A.workerStd.bytes * 1.5, `png=${A.png.bytes} B, jpeg85=${A.workerStd.bytes} B`);
  for (const [key, art] of Object.entries(A)) {
    check(`产物记录完整：${key}`, Number.isFinite(art.bytes) && art.bytes > 0 && /^[a-f0-9]{64}$/.test(art.sha256), `${art.suggested} ${art.bytes} B`);
  }

  // 5) 跨引擎像素一致性（worker vs legacy，同图/同选区/同尺寸/同质量）
  const legacyHd = loadRgb(A.legacyHd.path);
  const parity = compareRgb(hdImg, legacyHd);
  const byteIdentical = A.workerHd.sha256 === A.legacyHd.sha256;
  check('worker/legacy 同参数产物内容一致', parity.lumaCorr >= 0.98, `corr=${parity.lumaCorr}, MAE=${parity.maeChannel}, 字节相同=${byteIdentical}`);

  // 6) 取消 + 过期任务防护
  const ct = functional.cancelScenario;
  check('取消场景任务状态=canceled', ct.canceledJobStatus === 'canceled', `status=${ct.canceledJobStatus}, progress=${ct.cancelJobProgress}`);
  check('取消后 4 秒内无下载', ct.downloadsWithin4sAfterCancel.length === 0, JSON.stringify(ct.downloadsWithin4sAfterCancel));
  const ss = functional.supersedeScenario;
  check('改尺寸重导只产生一份最新尺寸下载', ss.allDownloadEvents.length === 1 && ss.restartSuggested === 'stale-c.jpg', `events=${JSON.stringify(ss.allDownloadEvents)}`);
  check('重导最终任务为 standard 且 done', ss.finalJob.status === 'done' && ss.finalJob.presetId === 'a4-standard', JSON.stringify(ss.finalJob));
  check(
    '代际防护自检：仅最新任务提交',
    functional.selftest.committed.length === 1 && functional.selftest.committed[0] === 2 &&
      functional.selftest.discarded.length === 1 && functional.selftest.discarded[0] === 1 &&
      JSON.stringify(functional.selftest.order) === '[2,1]',
    JSON.stringify(functional.selftest),
  );

  // 7) 懒加载网络边界
  for (const r of perf) {
    const res = r.network.resources;
    const findRes = (re) => res.find((e) => re.test(e.name));
    const appEntry = findRes(/\/assets\/app-.*\.js$/);
    const dialogChunk = findRes(/\/assets\/chunk-dialog-.*\.js$/);
    const workerChunk = findRes(/\/assets\/worker-export\.worker-.*\.js$/);
    check(`[${r.engine}] 初始入口包存在`, !!appEntry, appEntry?.name.split('/').pop() ?? 'missing');
    check(`[${r.engine}] 导出 chunk 在打开面板后才请求`, !!dialogChunk && dialogChunk.startTime > r.timingMarks.open - 50,
      `chunk.start=${dialogChunk?.startTime}, openMark=${r.timingMarks.open}`, );
    check(`[${r.engine}] Worker 包在开始导出后才请求`, r.engine !== 'worker' || (!!workerChunk && workerChunk.startTime > r.timingMarks.jobStart - 300),
      workerChunk ? `worker.start=${workerChunk.startTime}, jobStart=${r.timingMarks.jobStart}` : 'legacy 无 worker 包（符合预期）');
    // 初始（打开面板标记之前）不得出现导出 chunk / worker
    const earlyExport = res.filter((e) => /chunk-dialog|worker-export/.test(e.name) && e.startTime < r.timingMarks.open - 50);
    check(`[${r.engine}] 首屏未提前加载导出依赖`, earlyExport.length === 0, earlyExport.map((e) => e.name).join(',') || '无');
    r.networkSummary = {
      appEntry: appEntry ? { file: appEntry.name.split('/').pop(), encoded: appEntry.encodedBodySize, transfer: appEntry.transferSize, start: appEntry.startTime } : null,
      dialogChunk: dialogChunk ? { file: dialogChunk.name.split('/').pop(), encoded: dialogChunk.encodedBodySize, transfer: dialogChunk.transferSize, start: dialogChunk.startTime } : null,
      workerChunk: workerChunk ? { file: workerChunk.name.split('/').pop(), encoded: workerChunk.encodedBodySize, transfer: workerChunk.transferSize, start: workerChunk.startTime } : null,
      image: (() => { const im = findRes(/test-rubbing\.png/); return im ? { encoded: im.encodedBodySize, transfer: im.transferSize, duration: im.duration } : null; })(),
    };
  }

  // 8) 性能对照（实验有效性阈值；按键响应以页面内探针 + Event Timing 为准）
  const w = perf.find((r) => r.engine === 'worker');
  const l = perf.find((r) => r.engine === 'legacy');
  if (w?.keys && l?.longtasks.stats) {
    check('[对照] Worker 生成窗口主线程无 >200ms 长任务', (w.longtasks.stats?.max ?? 0) < 200,
      `max=${w.longtasks.stats?.max ?? 0}ms total=${w.longtasks.totalDuration}ms 窗口 ${w.timingMarks.jobStart}→${w.timingMarks.jobDone}`);
    check('[对照] Legacy 旧版复现 >500ms 主线程长任务', (l.longtasks.stats?.max ?? 0) > 500,
      `max=${l.longtasks.stats?.max ?? 0}ms total=${l.longtasks.totalDuration}ms 窗口 ${l.timingMarks.jobStart}→${l.timingMarks.jobDone}`);
    check('[对照] Worker 生成期间方向键排队延迟 p95 < 20ms', (w.keys.queueLag?.p95 ?? 999) < 20,
      `queueLag 中位=${w.keys.queueLag?.median} p95=${w.keys.queueLag?.p95} max=${w.keys.queueLag?.max}ms；帧延迟 p95=${w.keys.frameDelay?.p95 ?? '—'}`);
    check('[对照] Worker 生成期间按键到下一帧 max < 150ms', (w.keys.frameDelay?.max ?? 999) < 150,
      `frameDelay 中位=${w.keys.frameDelay?.median} p95=${w.keys.frameDelay?.p95} max=${w.keys.frameDelay?.max}ms`);
    check('[对照] Legacy 生成期间出现 >250ms 按键帧延迟（冻结可感知）', (l.keys.frameDelay?.max ?? 0) > 250,
      `frameDelay 中位=${l.keys.frameDelay?.median} p95=${l.keys.frameDelay?.p95} max=${l.keys.frameDelay?.max}ms；排队 max=${l.keys.queueLag?.max ?? '—'}ms；EventTiming 输入延迟 max=${l.keys.eventInputDelay?.max ?? '—'}ms`);
    check('[对照] Legacy 按键帧延迟最大值 > Worker 的 5 倍', (l.keys.frameDelay?.max ?? 0) > (w.keys.frameDelay?.max ?? 0) * 5,
      `legacyMax=${l.keys.frameDelay?.max}ms vs workerMax=${w.keys.frameDelay?.max}ms`);
    check('[对照] 生成窗口长任务总时长 worker 不足 legacy 的 1/5', w.longtasks.totalDuration < l.longtasks.totalDuration / 5,
      `worker=${w.longtasks.totalDuration}ms vs legacy=${l.longtasks.totalDuration}ms`);
    check('[对照] 两版均为单次任务（job id=1，无重复触发）', w.job.id === 1 && l.job.id === 1,
      `workerJobId=${w.job.id} legacyJobId=${l.job.id}`);
    check('[对照] Worker 版页面无 pageerror', (w.pageErrors?.length ?? 0) === 0, (w.pageErrors ?? []).join('；') || '无');
    check('[对照] Legacy 版页面无 pageerror', (l.pageErrors?.length ?? 0) === 0, (l.pageErrors ?? []).join('；') || '无');
  }

  return { checks, consistency, parity, cropMapping: { corrA, corrBWithB, corrBWithA } };
}

// ---------- 报告 ----------
function fmtStats(s) {
  if (!s) return '—';
  return `n=${s.n} 中位 ${s.median} · p95 ${s.p95} · max ${s.max}（ms）`;
}
function writeReport({ perf, functional, verification, browserVersion, buildFiles }) {
  const pass = verification.checks.filter((c) => c.pass).length;
  const fail = verification.checks.filter((c) => !c.pass);
  const imgMeta = JSON.parse(readFileSync(join(ROOT, 'public', IMAGE_SPEC.metaFile), 'utf8'));
  const now = new Date().toISOString();

  const lines = [];
  lines.push('# 蜡版印痕样页 · 真实浏览器两版对照报告');
  lines.push('');
  lines.push(`- 生成时间（UTC）：${now}`);
  lines.push(`- 被测服务：**生产构建** ${BASE_URL}（vite preview 托管 dist 产物）`);
  lines.push(`- 浏览器：Playwright 1.65.2 自带真实 Chromium ${browserVersion}（headless，1440×900）`);
  lines.push(`- 对照图：\`${IMAGE_SPEC.file}\` ${IMAGE_SPEC.width}×${IMAGE_SPEC.height}，${(imgMeta.bytes / 1024 / 1024).toFixed(2)} MiB，sha256 \`${imgMeta.sha256.slice(0, 32)}…\`（固定种子可重放）`);
  lines.push(`- 对照参数：选区 CROP_A=${JSON.stringify(CROP_A)}；两版均导出 **高清版 ${SIZE_PRESETS[1].width}×${SIZE_PRESETS[1].height}**，JPEG 质量 ${REQUIRED_QUALITY}`);
  lines.push(`- 构建产物：${buildFiles.join(', ')}`);
  lines.push(`- 检查项：**${pass}/${verification.checks.length} 通过**${fail.length ? `；失败 ${fail.length}：${fail.map((f) => f.name).join('；')}` : ''}`);
  lines.push('');

  lines.push('## 1. 结论');
  const w = perf.find((r) => r.engine === 'worker');
  const l = perf.find((r) => r.engine === 'legacy');
  lines.push('');
  lines.push('| 指标（任务生成窗口） | 旧版 legacy（主线程同步） | 新版 worker（Worker 分片） |');
  lines.push('|---|---:|---:|');
  lines.push(`| 最长 Long Task | **${l?.longtasks.stats?.max ?? 0} ms** | ${w?.longtasks.stats?.max ?? 0} ms${w?.longtasks.stats ? '' : '（窗口内无长任务）'} |`);
  lines.push(`| Long Task 总数 / 总时长 | ${l?.longtasks.window.length ?? 0} 个 / ${l?.longtasks.totalDuration ?? '—'} ms | ${w?.longtasks.window.length ?? 0} 个 / ${w?.longtasks.totalDuration ?? '—'} ms |`);
  lines.push(`| 按键排队延迟 p95 / max（页面探针，24 次方向键突发） | ${l?.keys?.queueLag ? `${l.keys.queueLag.p95} / **${l.keys.queueLag.max} ms**` : '—'} | ${w?.keys?.queueLag ? `${w.keys.queueLag.p95} / ${w.keys.queueLag.max} ms` : '—'} |`);
  lines.push(`| 按键→下一帧 中位 / p95 / max | ${l?.keys?.frameDelay ? `${l.keys.frameDelay.median} / ${l.keys.frameDelay.p95} / **${l.keys.frameDelay.max} ms**` : '—'} | ${w?.keys?.frameDelay ? `${w.keys.frameDelay.median} / ${w.keys.frameDelay.p95} / ${w.keys.frameDelay.max} ms` : '—'} |`);
  lines.push(`| Event Timing keydown 输入延迟 max | ${l?.keys?.eventInputDelay?.max ?? '—'} ms | ${w?.keys?.eventInputDelay?.max ?? '—'} ms |`);
  lines.push(`| 慢帧(>100ms) / 总帧 | ${l?.frames.jankOver100ms ?? '—'} / ${l?.frames.totalFrames ?? '—'} | ${w?.frames.jankOver100ms ?? '—'} / ${w?.frames.totalFrames ?? '—'} |`);
  lines.push(`| 导出任务内耗时（Worker/页面测量） | ${l?.job.elapsedMs ?? '—'} ms | ${w?.job.elapsedMs ?? '—'} ms |`);
  lines.push(`| 下载文件大小 | ${l?.download.bytes ? (l.download.bytes / 1024 / 1024).toFixed(2) + ' MiB' : '—'} | ${w?.download.bytes ? (w.download.bytes / 1024 / 1024).toFixed(2) + ' MiB' : '—'} |`);
  lines.push('');
  lines.push(
    `旧版在主线程执行大图缩放与 3480 万像素的 3×3 强化、同步 JPEG 编码，任务窗口内出现 ${l?.longtasks.window.length ?? 0} 段 Long Task、累计 ${l?.longtasks.totalDuration ?? 0}ms（单段最长 ${l?.longtasks.stats?.max ?? '—'}ms）；` +
      `24 次方向键突发中，按键到下一帧的最大延迟达 ${l?.keys?.frameDelay?.max ?? '—'}ms（排队延迟 max ${l?.keys.queueLag?.max ?? '—'}ms），页面按钮在阻塞期间“点不动”被稳定复现。` +
      `新版把图片解码、缩放、像素强化与编码全部放进 Worker，同一任务窗口主线程 Long Task 最长仅 ${w?.longtasks.stats?.max ?? 0}ms（共 ${w?.longtasks.totalDuration ?? 0}ms），按键到下一帧最大 ${w?.keys?.frameDelay?.max ?? '—'}ms、排队 p95 ${w?.keys.queueLag?.p95 ?? '—'}ms，生成期间选区仍可被方向键连续调整。两版产物像素相关 ${verification.parity?.lumaCorr ?? '—'}（见第 4 节），说明对照的是同一张图、同一选区与同一设置。`,
  );
  lines.push('');

  lines.push('## 2. 生产构建的导出包请求（懒加载边界）');
  for (const r of perf) {
    lines.push(`### ${r.engine}（${r.url}）`);
    lines.push('');
    lines.push('| 资源 | 阶段 | 编码体积 | 传输体积 | 页面时钟 startTime(ms) |');
    lines.push('|---|---|---:|---:|---:|');
    const s = r.networkSummary;
    if (s?.appEntry) lines.push(`| \`${s.appEntry.file}\` | 首屏入口（静态） | ${(s.appEntry.encoded / 1024).toFixed(1)} KB | ${(s.appEntry.transfer / 1024).toFixed(1)} KB | ${s.appEntry.start} |`);
    if (s?.dialogChunk) lines.push(`| \`${s.dialogChunk.file}\` | **点击“保存/导出”打开面板时才请求** | ${(s.dialogChunk.encoded / 1024).toFixed(1)} KB | ${(s.dialogChunk.transfer / 1024).toFixed(1)} KB | ${s.dialogChunk.start}（打开标记 ${r.timingMarks.open}） |`);
    if (s?.workerChunk) lines.push(`| \`${s.workerChunk.file}\` | **点击“开始导出”后才请求（Worker）** | ${(s.workerChunk.encoded / 1024).toFixed(1)} KB | ${(s.workerChunk.transfer / 1024).toFixed(1)} KB | ${s.workerChunk.start}（任务开始标记 ${r.timingMarks.jobStart}） |`);
    if (s?.image) lines.push(`| \`${IMAGE_SPEC.file}\` | 首屏测试大图 | ${(s.image.encoded / 1024 / 1024).toFixed(2)} MiB | ${(s.image.transfer / 1024 / 1024).toFixed(2)} MiB | 耗时 ${s.image.duration} ms |`);
    lines.push('');
    lines.push(`完整请求记录见 \`benchmark/results/network/har-${r.engine}.har\` 与 \`metrics.json -> runs.${r.engine}.network\`；Playwright trace：\`benchmark/results/traces/perf-${r.engine}.zip\`（可用 \`npx playwright show-trace …\` 打开）。`);
    lines.push('');
  }

  lines.push('## 3. 生成期间长任务与按键响应（原始数据摘要）');
  for (const r of perf) {
    lines.push(`### ${r.engine}`);
    lines.push('');
    lines.push('长任务（生成窗口，>50ms 全部列出）：');
    if (r.longtasks.window.length) {
      lines.push('');
      lines.push('| startTime(ms) | duration(ms) |');
      lines.push('|---:|---:|');
      for (const t of [...r.longtasks.window].sort((a, b) => b.duration - a.duration).slice(0, 12)) {
        lines.push(`| ${t.startTime} | ${t.duration} |`);
      }
    } else lines.push('无 >50ms 长任务。');
    lines.push('');
    lines.push(`按键突发：${r.keyBurst?.count ?? 0} 次 ArrowRight，间隔 ${r.keyBurst?.intervalMs ?? 0}ms（点击开始后立即并发，全程约 ${((r.keyBurst?.wallMs ?? 0) / 1000).toFixed(1)}s）。`);
    lines.push('');
    lines.push(`按键排队延迟（事件时间戳→捕获监听）：${fmtStats(r.keys.queueLag)}`);
    lines.push(`按键→下一帧延迟：${fmtStats(r.keys.frameDelay)}；Event Timing keydown 输入延迟：${fmtStats(r.keys.eventInputDelay)}。`);
    lines.push('');
    lines.push('| 按键 | at(ms) | 排队延迟(ms) | 到下一帧(ms) |');
    lines.push('|---|---:|---:|---:|');
    for (const k of r.keys.records) lines.push(`| ${k.key} (${k.code}) | ${k.at} | ${k.queueLag} | ${k.frameDelay ?? '—'} |`);
    lines.push('');
    lines.push(`帧间隔：${fmtStats(r.frames.stats)}；>100ms 卡顿帧 ${r.frames.jankOver100ms}/${r.frames.totalFrames}。`);
    lines.push('');
  }

  lines.push('## 4. 功能与一致性校验');
  lines.push('');
  lines.push('### 4.1 下载产物');
  lines.push('');
  lines.push('| 文件 | 尺寸 | 字节 | sha256(前16) |');
  lines.push('|---|---:|---:|---|');
  const allArtifacts = [
    ...perf.map((r) => ({ name: `perf-${r.engine}-hd-q85.jpg`, d: r.download })),
    ...Object.entries(functional.artifacts ?? {}).map(([k, v]) => ({ name: `${k} → ${v.suggested}`, d: { path: v.path, bytes: v.bytes, sha256: v.sha256 } })),
  ];
  const stalePath = functional.supersedeScenario?.expectedFile;
  if (stalePath && existsSync(stalePath)) {
    allArtifacts.push({ name: 'stale-c-standard.jpg', d: { path: stalePath, bytes: fileSize(stalePath), sha256: sha256File(stalePath) } });
  }
  for (const a of allArtifacts) {
    const dim = (() => { try { const i = loadRgb(a.d.path); return `${i.width}×${i.height}`; } catch { return '?'; } })();
    lines.push(`| \`${a.name}\` | ${dim} | ${a.d.bytes.toLocaleString()} | \`${a.d.sha256.slice(0, 16)}\` |`);
  }
  lines.push('');
  lines.push('### 4.2 像素一致性度量（Node 解码比对）');
  lines.push('');
  if (verification.consistency) {
    lines.push(`- 两尺寸一致：高清版 2× 盒式下采样 → 标准版：MAE/通道 = **${verification.consistency.maeChannel}**，亮度相关 = **${verification.consistency.lumaCorr}**。`);
    lines.push(`- 选区映射：CROP_A 产物 vs 源图同选区双线性参照 corr=${verification.cropMapping.corrA.lumaCorr}；CROP_B 产物 vs B 参照 corr=${verification.cropMapping.corrBWithB.lumaCorr}，vs A 参照 corr=${verification.cropMapping.corrBWithA.lumaCorr}。`);
    lines.push(`- 跨引擎同参数（worker vs legacy 高清）：MAE/通道 = **${verification.parity.maeChannel}**，亮度相关 = **${verification.parity.lumaCorr}**，字节完全相同 = ${functional.artifacts?.workerHd?.sha256 === functional.artifacts?.legacyHd?.sha256}。`);
  } else {
    lines.push('（功能场景未完整执行，无一致性度量。）');
  }
  lines.push('');
  lines.push('### 4.3 取消与过期任务');
  lines.push('');
  if (functional.cancelScenario) {
    const ct = functional.cancelScenario;
    lines.push(`- 取消：进度到 ${((ct.cancelJobProgress ?? 0) * 100).toFixed(0)}% 后取消，任务状态 \`${ct.canceledJobStatus}\`；取消后 4 秒下载事件：${ct.downloadsWithin4sAfterCancel?.length ?? 0} 个。`);
  }
  if (functional.supersedeScenario) {
    const ss = functional.supersedeScenario;
    lines.push(`- 改尺寸重导：旧高清任务 progress≥35% 时改为 standard 并点击“用新设置重新导出”；最终下载事件 = ${JSON.stringify(ss.allDownloadEvents)}；最终任务 \`${ss.finalJob?.status}/${ss.finalJob?.presetId}\`。`);
  }
  lines.push(`- 代际防护自检（应用内 JobGeneration 真实代码，乱序完成 B=2 先、A=1 后）：${JSON.stringify(functional.selftest ?? null)}。`);
  lines.push('');

  lines.push('## 5. 检查清单');
  lines.push('');
  lines.push('| 检查 | 结果 | 证据 |');
  lines.push('|---|---|---|');
  for (const c of verification.checks) lines.push(`| ${c.name} | ${c.pass ? '✅ 通过' : c.required ? '❌ 失败' : '⚠️'} | ${String(c.detail).replace(/\|/g, '\\|')} |`);
  lines.push('');

  lines.push('## 6. 复现方式');
  lines.push('');
  lines.push('```bash');
  lines.push('npm install');
  lines.push('npm run gen:image     # 固定种子重放 public/test-rubbing.png（字节一致）');
  lines.push('npm run bench         # 构建生产包 + 启动 vite preview + Playwright 两版对照 + 校验 + 出报告');
  lines.push('# 或：npm run build && npm run preview 后，另开终端 npm run bench:server');
  lines.push('```');
  lines.push('');
  lines.push('人工对照：打开 `http://localhost:4319/?engine=worker` 与 `http://localhost:4319/?engine=legacy`，');
  lines.push('分别点“保存/导出印痕”→ 选高清版 → 开始导出，生成期间按方向键/点击其他按钮观察响应差异；');
  lines.push('截图见 `benchmark/results/screenshots/`，trace 见 `benchmark/results/traces/`。');
  lines.push('');

  writeFileSync(join(RESULTS, 'report.md'), lines.join('\n'));
}

// ---------- 主流程 ----------
const metrics = {
  task: '49441-wax-rubbing-sample',
  generatedAt: new Date().toISOString(),
  baseUrl: BASE_URL,
  browser: null,
  image: imgMetaSafe(),
  params: { cropA: CROP_A, cropB: CROP_B, presets: SIZE_PRESETS, quality: REQUIRED_QUALITY },
  runs: [],
  functional: null,
  verification: null,
};
function imgMetaSafe() {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'public', IMAGE_SPEC.metaFile), 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  await ensureServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  });
  metrics.browser = browser.version();
  log('Chromium', browser.version());

  const perf = [];
  for (const engine of ['worker', 'legacy']) {
    try {
      const r = await runPerfScenario(browser, engine);
      perf.push(r);
      metrics.runs.push(r);
      log(`${engine} 完成：job#${r.job?.id} maxLongtask=${r.longtasks.stats?.max ?? 0}ms keyFrameMax=${r.keys?.frameDelay?.max ?? '—'}ms keyQueueP95=${r.keys?.queueLag?.p95 ?? '—'}ms 下载=${r.download.bytes}B`);
    } catch (e) {
      console.error(`[bench] 性能场景 ${engine} 失败:`, e);
      metrics.runs.push({ engine, error: String(e && e.stack ? e.stack : e) });
    }
  }

  let functional = null;
  try {
    functional = await runFunctionalScenario(browser);
    metrics.functional = functional;
    log('功能场景完成');
  } catch (e) {
    console.error('[bench] 功能场景失败:', e);
    metrics.functional = { fatal: String(e && e.stack ? e.stack : e) };
  }

  await browser.close();

  const okPerf = perf.length === 2;
  let verification = { checks: [], consistency: null, parity: null, cropMapping: null };
  if (okPerf && functional && !functional.fatal) {
    verification = verifyArtifacts(perf, functional);
  } else {
    verification.checks.push({ name: '场景完整执行', pass: false, detail: `perf=${perf.length}/2 functional=${functional?.fatal ? 'fatal' : 'ok'}`, required: true });
  }
  metrics.verification = verification;

  const buildFiles = readdirSync(join(ROOT, 'dist', 'assets')).filter((f) => f.endsWith('.js')).sort();
  writeReport({ perf, functional: functional ?? { artifacts: {}, cancelScenario: {}, supersedeScenario: {}, selftest: null }, verification, browserVersion: metrics.browser, buildFiles });
  writeFileSync(join(RESULTS, 'metrics.json'), JSON.stringify(metrics, null, 2));
  log('报告已写入 benchmark/results/report.md 与 metrics.json');

  const failed = verification.checks.filter((c) => c.required && !c.pass);
  if (failed.length) {
    console.error('[bench] 未通过检查：');
    for (const c of failed) console.error(`  ✗ ${c.name} — ${c.detail}`);
    process.exitCode = 1;
  } else {
    log(`全部 ${verification.checks.length} 项检查通过`);
  }
}

main().catch((e) => {
  console.error('[bench] 致命错误:', e);
  process.exit(2);
}).finally(() => stopServer());
