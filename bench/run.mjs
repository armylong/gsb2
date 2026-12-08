/**
 * Real-browser benchmark, per build in isolation.
 *
 * Why isolated: two live detail frames share one renderer main thread, and the naive
 * path's cost leaks into the optimized frame's numbers. So each mode is opened in its own
 * page, driven by the identical script, and measured separately — then the two runs are
 * compared against one data checksum.
 *
 * Measured (all end-user observable):
 *  1. HTTP requests issued by the entry and everything inside it.
 *  2. Frame gaps during a real ~0.9 s drag (one pointermove per animation frame).
 *  3. The wall-clock delay from the last pointer input to the selection being on screen.
 *  4. The identical-data proof: an FNV-1a checksum over the raw readings.
 *
 * Usage:
 *   node bench/run.mjs                  # build + boundary check, then benchmark
 *   node bench/run.mjs --no-build
 *   node bench/run.mjs --dpr=1
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'bench', 'out');
mkdirSync(outDir, { recursive: true });

const dpr = Number(process.argv.find((a) => a.startsWith('--dpr='))?.split('=')[1] ?? 2);
const doBuild = !process.argv.includes('--no-build');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('Chrome not found; set CHROME_PATH');
}

async function startServer() {
  const child = spawn(
    'node',
    [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', '4173', '--strictPort'],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview did not start')), 15000);
    const onData = () => {
      clearTimeout(timer);
      setTimeout(resolve, 300);
    };
    child.stdout.once('data', onData);
    child.stderr.once('data', onData);
  });
  return child;
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[at];
}

/** The identical interaction script, run inside the detail page. */
async function driveDrag(page) {
  return page.evaluate(async () => {
    const api = window.__perf;
    const canvas = document.querySelector('#plot');
    const rect = canvas.getBoundingClientRect();
    const y = rect.height * 0.55;
    const startX = rect.width * 0.3;
    const endX = rect.width * 0.72;
    const fire = (type, x) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          clientX: rect.left + x,
          clientY: rect.top + y,
          bubbles: true,
          pointerId: 1,
          pointerType: 'mouse',
          button: type === 'pointermove' ? -1 : 0,
          buttons: type === 'pointerup' ? 0 : 1,
        }),
      );
    fire('pointerdown', startX);
    api.clearFrames();
    const from = performance.now();
    // A real drag: one pointermove per animation frame for ~0.9 s, then release.
    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        const p = Math.min(1, (performance.now() - t0) / 900);
        fire('pointermove', startX + (endX - startX) * p);
        if (p < 1) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    const to = performance.now();
    fire('pointerup', endX);
    const releasedAt = performance.now();
    await new Promise((r) => setTimeout(r, 400));
    const gaps = api.frames
      .filter((f) => f.t >= from && f.t <= releasedAt + 120)
      .map((f) => f.gap)
      .filter((g) => Number.isFinite(g) && g > 0);
    const sel = api.lastSelectionUpdate();
    const settle = sel ? api.frames.find((f) => f.t >= sel.atMs) ?? null : null;
    return {
      gaps,
      from,
      to,
      releasedAt,
      draw: api.lastDraw(),
      selection: sel,
      settleFrameT: settle ? settle.t : null,
      checksum: api.checksum(),
      bootMs: api.bootMs,
    };
  });
}

async function measure(browser, mode) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr });
  const requests = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    const url = req.url();
    if (!url.includes('/detail.html')) return;
    const marker = new URL(url).searchParams.get('mode');
    if (marker !== mode) return;
    requests.push({ url, resourceType: req.resourceType(), frame: 'entry' });
  });
  page.on('request', (req) => {
    const frame = req.frame();
    if (!frame || !frame.url().includes(`mode=${mode}`)) return;
    const url = req.url();
    if (url.includes('/detail.html')) return;
    requests.push({ url, resourceType: req.resourceType(), frame: 'realm' });
  });

  await page.goto(`http://localhost:4173/detail.html?batch=A&compare=B&mode=${mode}`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.__perf && window.__perf.mode), null, { timeout: 30000 });
  await page.waitForTimeout(900);
  await page.locator('#tool-brush').click();
  await page.waitForTimeout(150);

  // Full-range drag: two batches over the whole 27 h at 1 s spacing (worst case).
  const drag = await driveDrag(page);
  await page.waitForTimeout(300);

  const result = {
    mode,
    bootMs: drag.bootMs,
    requests,
    requestTotal: requests.length,
    data: drag.checksum,
    draw: drag.draw,
    dragFrames: drag.gaps.length,
    frameGap: {
      median: percentile(drag.gaps, 50),
      p95: percentile(drag.gaps, 95),
      max: drag.gaps.length ? Math.max(...drag.gaps) : null,
    },
    inputToSelectionMs: drag.selection ? Math.max(0, drag.selection.atMs - drag.selection.inputAtMs) : null,
    selectionToFrameMs:
      drag.selection && drag.settleFrameT !== null
        ? Math.max(0, drag.settleFrameT - drag.selection.atMs)
        : null,
    releaseToPaintMs: drag.settleFrameT !== null ? Math.max(0, drag.settleFrameT - drag.releasedAt) : null,
    selectionCount: drag.selection ? drag.selection.selectionCount : null,
    errors,
  };
  await page.close();
  return result;
}

if (doBuild) {
  await run('node', [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);
  await run('node', [path.join(root, 'scripts', 'check-bundles.mjs')]);
}

const server = await startServer();
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
let results;
try {
  // Both on one fresh browser, sequential: no shared-renderer contention.
  results = {
    optimized: await measure(browser, 'optimized'),
    full: await measure(browser, 'full'),
  };
} finally {
  await browser.close();
  server.kill('SIGTERM');
}

const sameData =
  JSON.stringify(results.optimized.data.batches) === JSON.stringify(results.full.data.batches) &&
  results.optimized.data.total === results.full.data.total;

const outPath = path.join(outDir, 'bench.json');
writeFileSync(
  outPath,
  JSON.stringify({ generatedAt: new Date().toISOString(), dpr, sameData, results }, null, 2),
);

const fmt = (v, digits = 1) => (v === null || Number.isNaN(v) ? '—' : v.toFixed(digits));
const rows = [
  ['入口请求数', String(results.optimized.requestTotal), String(results.full.requestTotal)],
  ['冷启动到可交互 (ms)', fmt(results.optimized.bootMs, 0), fmt(results.full.bootMs, 0)],
  ['数据校验 A', results.optimized.data.batches.A, results.full.data.batches.A],
  ['数据校验 B', results.optimized.data.batches.B, results.full.data.batches.B],
  ['读数总数', String(results.optimized.data.total), String(results.full.data.total)],
  ['绘制点 / 帧', String(results.optimized.draw.points), String(results.full.draw.points)],
  ['单帧绘制耗时 (ms)', fmt(results.optimized.draw.drawMs, 2), fmt(results.full.draw.drawMs, 2)],
  ['拖动帧间隔 median (ms)', fmt(results.optimized.frameGap.median), fmt(results.full.frameGap.median)],
  ['拖动帧间隔 p95 (ms)', fmt(results.optimized.frameGap.p95), fmt(results.full.frameGap.p95)],
  ['拖动帧间隔 max (ms)', fmt(results.optimized.frameGap.max), fmt(results.full.frameGap.max)],
  ['输入→选区提交 (ms)', fmt(results.optimized.inputToSelectionMs, 2), fmt(results.full.inputToSelectionMs, 2)],
  ['提交→下一帧 (ms)', fmt(results.optimized.selectionToFrameMs, 2), fmt(results.full.selectionToFrameMs, 2)],
  ['松手→选区上屏 (ms)', fmt(results.optimized.releaseToPaintMs), fmt(results.full.releaseToPaintMs)],
  ['选区读数条数', String(results.optimized.selectionCount), String(results.full.selectionCount)],
];

console.log(`\n满量绘制 vs 优化产物 · 同一份数据 · 真实 Chrome · DPR ${dpr}\n`);
console.log('指标'.padEnd(26), '优化'.padStart(16), '满量'.padStart(16));
for (const [label, a, b] of rows) console.log(label.padEnd(26), String(a).padStart(16), String(b).padStart(16));
console.log(`\n两侧数据校验一致: ${sameData ? 'YES' : 'NO'}`);
const list = (r) =>
  r.requests.map((q) => `${q.resourceType}:${path.basename(new URL(q.url).pathname)}`).join(', ');
console.log(`优化入口请求: ${list(results.optimized)}`);
console.log(`满量入口请求: ${list(results.full)}`);
if (results.full.errors.length || results.optimized.errors.length) {
  console.log('页面错误:', [...results.optimized.errors, ...results.full.errors]);
}
console.log(`\n结果已写入 ${outPath}`);
if (!sameData) process.exitCode = 1;
