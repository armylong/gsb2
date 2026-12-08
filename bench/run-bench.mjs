// 真实 Chrome 基准执行器（puppeteer-core 驱动本机 Google Chrome，不下载浏览器）。
// 场景：
//   fast                 默认优化路径，跑同一条轨迹，采集网络/ledger/长任务/指标/trace
//   legacy               旧架构对照（?engine=legacy），同轨迹
//   legacy-redraw-only   旧架构但跳过取样计算（?engine=legacy&compute=none），隔离层层重画成本
//   fast-robust          优化路径 + 轨迹中途真实点击切换单位/量程 + 关闭取样，验证无旧值残留
//   fast-race-cancel     开启后立即取消 + 网络节流，验证晚到的模块/数据被代际守卫丢弃
// 产物：bench/results/run-<时间戳>/ 下每个场景一个目录 + index.json。
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { readFileSync as readFs } from 'node:fs';
import { TRAJECTORY, TRAJECTORY_META, ACTION_INDICES } from './trajectory.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// 默认让操作系统分配空闲端口，避免与同机并发任务的本地服务撞端口；
// 也可用 BENCH_PORT 指定固定端口，或用 BENCH_BASE 指向已在运行的服务。
const PORT = Number(process.env.BENCH_PORT || 0);
let BASE = process.env.BENCH_BASE || '';
const CHROME_BIN = process.env.CHROME_BIN ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT_DIR = join(ROOT, 'bench', 'results', `run-${RUN_ID}`);
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(ROOT, 'bench', 'results', 'LATEST'), `run-${RUN_ID}\n`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 甩动段注入节奏（毫秒/步）。坐标轨迹不变，仅把 fling 段压成接近真实快速拖动的
// 紧凑注入；slow 段仍用轨迹自带的 42ms。所有引擎场景使用同一节奏。
const FLING_PACE_MS = Number(process.env.FLING_PACE_MS || 4);

function expectedFinalFromDisk() {
  const buf = readFileSync(join(ROOT, 'web', 'data', 'thermal-field.f32'));
  const field = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  let bi = 0;
  for (let i = 1; i < field.length; i++) if (field[i] > field[bi]) bi = i;
  return {
    x: bi % TRAJECTORY_META.width,
    y: Math.floor(bi / TRAJECTORY_META.width),
    valueC: field[bi],
    length: field.length,
    shaNote: '与 web/data/thermal-field.f32 同字节读取',
  };
}

async function ensureServer() {
  if (process.env.BENCH_BASE) {
    BASE = process.env.BENCH_BASE;
    return { external: true, child: null };
  }
  const child = spawn(process.execPath, [join(ROOT, 'serve.mjs'), String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let settled = false;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('静态服务器启动超时')), 10000);
    child.stdout.on('data', (d) => {
      process.stdout.write(`[server] ${d}`);
      const m = String(d).match(/at http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        BASE = `http://127.0.0.1:${m[1]}`;
        resolve();
      }
    });
    child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
    child.on('exit', (code) => { if (!settled) reject(new Error(`静态服务器提前退出 code=${code}`)); });
  });
  await ready;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/index.html`, { signal: AbortSignal.timeout(500) });
      if (r.ok) return { external: false, child };
    } catch { /* 等待 */ }
    await sleep(100);
  }
  throw new Error('静态服务器健康检查失败');
}

const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline.frame',
];

function attachNetwork(client, bucket) {
  const map = new Map();
  client.on('Network.requestWillBeSent', (e) => {
    map.set(e.requestId, {
      requestId: e.requestId,
      stage: bucket.stage,
      url: e.request.url,
      path: new URL(e.request.url).pathname,
      method: e.request.method,
      resourceType: e.type,
      sentTs: e.timestamp,
      postData: e.request.postData ? String(e.request.postData).slice(0, 200) : undefined,
    });
  });
  client.on('Network.responseReceived', (e) => {
    const rec = map.get(e.requestId);
    if (rec) {
      rec.status = e.response.status;
      rec.mimeType = e.response.mimeType;
      rec.contentLength = Number(e.response.headers['content-length'] || e.response.headers['Content-Length'] || 0) || undefined;
      rec.respTs = e.timestamp;
    }
  });
  client.on('Network.loadingFinished', (e) => {
    const rec = map.get(e.requestId);
    if (rec) {
      rec.finishedTs = e.timestamp;
      rec.durationMs = rec.sentTs && e.timestamp ? Number(((e.timestamp - rec.sentTs) * 1000).toFixed(2)) : null;
      bucket.requests.push(rec);
      map.delete(e.requestId);
    }
  });
  client.on('Network.loadingFailed', (e) => {
    const rec = map.get(e.requestId);
    if (rec) { rec.failed = e.errorText; bucket.requests.push(rec); map.delete(e.requestId); }
  });
}

async function realClick(client, page, selector) {
  const r = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { left: b.left, top: b.top, width: b.width, height: b.height };
  }, selector);
  if (!r) throw new Error(`click target not found: ${selector}`);
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(18);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(120);
  return { x, y };
}

async function toClientRect(page) {
  return page.evaluate(() => window.__THERMAL__.getViewRect());
}

function clientPoint(rect, step) {
  return {
    x: rect.left + ((step.ix + 0.5) / TRAJECTORY_META.width) * rect.width,
    y: rect.top + ((step.iy + 0.5) / TRAJECTORY_META.height) * rect.height,
  };
}

const pressAt = (client, p) => client.send('Input.dispatchMouseEvent', {
  type: 'mousePressed', x: p.x, y: p.y, button: 'left', buttons: 1, clickCount: 1,
});
const moveAt = (client, p) => client.send('Input.dispatchMouseEvent', {
  type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1,
});
const releaseAt = (client, p) => client.send('Input.dispatchMouseEvent', {
  type: 'mouseReleased', x: p.x, y: p.y, button: 'left', buttons: 0, clickCount: 1,
});

// 从轨迹下标 from 按下，逐点移动到 to（含），按每步 dt 停顿；不释放。
async function driveRange(client, rect, from, to) {
  await pressAt(client, clientPoint(rect, TRAJECTORY[from]));
  for (let i = from + 1; i <= to; i++) {
    const s = TRAJECTORY[i];
    await moveAt(client, clientPoint(rect, s));
    await sleep(s.dt);
  }
}

// 跑完整条轨迹（真实 CDP 鼠标事件）。onStep 可在指定下标插入动作（鲁棒性场景）。
async function runTrajectory(client, page, rect, hooks = {}) {
  const steps = TRAJECTORY;
  const p0 = clientPoint(rect, steps[0]);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x: p0.x, y: p0.y, button: 'left', buttons: 1, clickCount: 1,
  });
  if (hooks.afterPress) await hooks.afterPress(0, steps[0]);
  for (let i = 1; i < steps.length; i++) {
    const s = steps[i];
    const p = clientPoint(rect, s);
    await client.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1,
    });
    if (hooks.onStep) await hooks.onStep(i, s);
    await sleep(s.phase === 'fling' ? FLING_PACE_MS : s.dt);
  }
  const last = clientPoint(rect, steps[steps.length - 1]);
  await client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: last.x, y: last.y, button: 'left', buttons: 0, clickCount: 1,
  });
  if (hooks.afterRelease) await hooks.afterRelease();
}

async function runPerfScenario(browser, sc) {
  const dir = join(OUT_DIR, sc.id);
  mkdirSync(join(dir, 'shots'), { recursive: true });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  const consoleMsgs = [];
  const pageErrors = [];
  page.on('console', (m) => consoleMsgs.push({ type: m.type(), text: m.text() }));
  page.on('pageerror', (e) => pageErrors.push(String(e && e.stack || e)));

  const client = await page.createCDPSession();
  await client.send('Network.enable');
  const net = { stage: 'boot', requests: [] };
  attachNetwork(client, net);

  const traceEvents = [];
  client.on('Tracing.dataCollected', (e) => { if (Array.isArray(e.value)) traceEvents.push(...e.value); });
  const tracingDone = new Promise((res) => client.on('Tracing.tracingComplete', res));
  await client.send('Tracing.start', { categories: TRACE_CATEGORIES.join(','), options: 'record-as-much-as-possible' });

  await page.goto(`${BASE}/index.html${sc.query || ''}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(
    () => window.__THERMAL__ && document.getElementById('data-badge').dataset.state === 'ok',
    { timeout: 15000 },
  );
  await sleep(300);
  await page.screenshot({ path: join(dir, 'shots', '01-default.png') });

  net.stage = 'enable-sampling';
  await realClick(client, page, '#sample-toggle');
  await page.waitForFunction(() => window.__THERMAL__.samplingReady, { timeout: 15000 });
  await sleep(250);

  const rect = await toClientRect(page);
  const mBefore = await page.metrics();
  await page.evaluate(() => window.__THERMAL__.bench.reset());
  await page.evaluate(() => window.__THERMAL__.bench.mark('trajectory-start'));
  net.stage = 'drag';

  const expected = expectedFinalFromDisk();
  // 测量窗口内不插截图，避免截图/合成开销污染帧间隔与时间线
  await runTrajectory(client, page, rect);
  await page.evaluate(() => window.__THERMAL__.bench.mark('trajectory-end'));

  const drainStart = Date.now();
  await page.waitForFunction((exp) => {
    const s = window.__THERMAL__.getState();
    return s && s.ix === exp.x && s.iy === exp.y && Math.abs(s.tempC - exp.valueC) < 1e-6;
  }, { timeout: 8000 }, expected);
  const drainMsAfterLastMove = Date.now() - drainStart;

  // 证据采集（台账/帧/观察者/指标）必须在任何回放截图之前完成
  const data = await page.evaluate(() => ({
    ledger: window.__THERMAL__.bench.ledger,
    marks: window.__THERMAL__.bench.marks,
    perf: window.__THERMAL__.bench.perf,
    frameTicks: window.__THERMAL__.bench.frameTicks,
    state: window.__THERMAL__.getState(),
    errors: window.__THERMAL__.errors,
    viewRect: window.__THERMAL__.getViewRect(),
    dims: window.__THERMAL__.getDims ? window.__THERMAL__.getDims() : null,
    scale: window.__THERMAL__.getScale ? window.__THERMAL__.getScale() : null,
  }));
  const mAfter = await page.metrics();

  // trace 在回放截图前停止，保证 trace 只覆盖引导+启用+轨迹+收敛
  await client.send('Tracing.end');
  await Promise.race([tracingDone, sleep(8000)]);
  await sleep(200);

  // 截图与回放（不进入已采集台账/帧窗口）：先留最终点，再回起点、再到电机
  await page.screenshot({ path: join(dir, 'shots', '03-final.png') });
  const p0 = clientPoint(rect, TRAJECTORY[0]);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p0.x, y: p0.y, buttons: 0 });
  await sleep(250);
  await page.screenshot({ path: join(dir, 'shots', '02-crosshair-start.png') });

  const motor = TRAJECTORY.find((s) => s.phase === 'slow' && Math.abs(s.ix - 188 * 4) < 16 && Math.abs(s.iy - 132 * 4) < 24) || TRAJECTORY[ACTION_INDICES.unitAt];
  const mp = clientPoint(rect, motor);
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mp.x, y: mp.y, buttons: 0 });
  await sleep(250);
  await page.screenshot({ path: join(dir, 'shots', '04-at-motor.png') });

  const correctness = {
    expected,
    actual: data.state ? { x: data.state.ix, y: data.state.iy, tempC: data.state.tempC } : null,
    coordinateMatch: !!data.state && data.state.ix === expected.x && data.state.iy === expected.y,
    valueAbsError: data.state ? Math.abs(data.state.tempC - expected.valueC) : null,
    pass: !!data.state && data.state.ix === expected.x && data.state.iy === expected.y &&
      Math.abs(data.state.tempC - expected.valueC) < 1e-6,
    drainMsAfterLastMove,
  };

  writeFileSync(join(dir, 'network.json'), JSON.stringify(net.requests, null, 2));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(data.ledger, null, 2));
  writeFileSync(join(dir, 'frames.json'), JSON.stringify(data.frameTicks, null, 2));
  writeFileSync(join(dir, 'observers.json'), JSON.stringify(data.perf, null, 2));
  writeFileSync(join(dir, 'trace.json'), JSON.stringify(traceEvents));
  writeFileSync(join(dir, 'correctness.json'), JSON.stringify(correctness, null, 2));
  writeFileSync(join(dir, 'metrics-diff.json'), JSON.stringify(diffMetrics(mBefore, mAfter), null, 2));
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({
    id: sc.id, query: sc.query || '', engine: sc.engine || 'fast',
    viewport: { width: 1440, height: 1000 },
    rect, consoleErrors: consoleMsgs.filter((m) => m.type === 'error'),
    pageErrors, pageBridgeErrors: data.errors, consoleAll: consoleMsgs,
    marks: data.marks, finalState: data.state, scale: data.scale,
    traceEventCount: traceEvents.length,
  }, null, 2));
  await context.close();
  return { id: sc.id, ok: correctness.pass && pageErrors.length === 0, correctness, requests: net.requests.length, ledger: data.ledger.length };
}

function diffMetrics(before, after) {
  const keys = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
    'LayoutCount', 'RecalcStyleCount', 'JSEventListeners', 'Nodes'];
  const out = { before: {}, after: {}, delta: {} };
  for (const k of keys) {
    out.before[k] = before[k];
    out.after[k] = after[k];
    if (typeof before[k] === 'number' && typeof after[k] === 'number') out.delta[k] = Number((after[k] - before[k]).toFixed(6));
  }
  return out;
}

// ---------- 鲁棒性：中途真实切换单位/量程，最后关闭取样 ----------
async function runRobustScenario(browser) {
  const sc = { id: 'fast-robust', query: '' };
  const dir = join(OUT_DIR, sc.id);
  mkdirSync(join(dir, 'shots'), { recursive: true });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.stack || e)));
  const client = await page.createCDPSession();
  await client.send('Network.enable');
  const net = { stage: 'boot', requests: [] };
  attachNetwork(client, net);

  await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__THERMAL__ && document.getElementById('data-badge').dataset.state === 'ok', { timeout: 15000 });
  await sleep(250);
  await page.screenshot({ path: join(dir, 'shots', '01-default.png') });

  net.stage = 'enable-sampling';
  await realClick(client, page, '#sample-toggle');
  await page.waitForFunction(() => window.__THERMAL__.samplingReady, { timeout: 15000 });
  await sleep(200);
  const rect = await toClientRect(page);
  await page.evaluate(() => window.__THERMAL__.bench.reset());

  const checks = [];
  const check = (name, cond, detail) => { checks.push({ name, pass: !!cond, detail: detail ?? null }); };

  // 跑到单位切换点（慢扫段电机附近）
  const unitIdx = ACTION_INDICES.unitAt;
  await driveRange(client, rect, 0, unitIdx);
  await sleep(150);
  // 结束当前拖拽再点控件，避免指针捕获影响按钮点击
  await releaseAt(client, clientPoint(rect, TRAJECTORY[unitIdx]));
  const beforeUnit = await page.evaluate(() => window.__THERMAL__.getState());
  await page.screenshot({ path: join(dir, 'shots', '02-before-unit-switch.png') });
  net.stage = 'switch-unit';
  await realClick(client, page, '[data-unit="F"]');
  await sleep(150);
  const unitDom = await page.evaluate(() => ({
    value: document.getElementById('readout-value').textContent,
    unit: document.getElementById('readout-unit').textContent,
    stateUnit: window.__THERMAL__.getState().unit,
  }));
  const expectedF = beforeUnit.tempC * 9 / 5 + 32;
  check('单位切到°F 后读数即时换算', unitDom.unit === '°F' && unitDom.stateUnit === 'F' &&
    Math.abs(Number(unitDom.value) - expectedF.toFixed(2)) < 0.011,
    { beforeC: beforeUnit.tempC, expectedF: Number(expectedF.toFixed(2)), dom: unitDom });
  await page.screenshot({ path: join(dir, 'shots', '03-unit-f.png') });

  // 继续跑到量程切换点（甩动段 40%）
  const rangeIdx = ACTION_INDICES.rangeAt;
  await driveRange(client, rect, unitIdx + 1, rangeIdx);
  await releaseAt(client, clientPoint(rect, TRAJECTORY[rangeIdx]));
  await sleep(120);
  net.stage = 'switch-range';
  await realClick(client, page, '[data-range-preset="30,60"]');
  await sleep(200);
  const scaleAfterRange = await page.evaluate(() => window.__THERMAL__.getScale());
  check('量程切到 30–60°C 且彩图状态更新', scaleAfterRange && scaleAfterRange.minC === 30 && scaleAfterRange.maxC === 60, scaleAfterRange);
  await page.screenshot({ path: join(dir, 'shots', '04-range-30-60.png') });

  // 甩到最终最高点
  await driveRange(client, rect, rangeIdx + 1, TRAJECTORY.length - 1);
  await releaseAt(client, clientPoint(rect, TRAJECTORY[TRAJECTORY.length - 1]));

  const expected = expectedFinalFromDisk();
  await page.waitForFunction((exp) => {
    const s = window.__THERMAL__.getState();
    return s && s.ix === exp.x && s.iy === exp.y;
  }, { timeout: 8000 }, expected);
  await sleep(200);
  const finalDom = await page.evaluate(() => ({
    value: document.getElementById('readout-value').textContent,
    unit: document.getElementById('readout-unit').textContent,
    coord: document.getElementById('readout-coord').textContent,
    state: window.__THERMAL__.getState(),
  }));
  const expectedFinalF = expected.valueC * 9 / 5 + 32;
  check('快速拖完最后一点后读数核对（°F）',
    finalDom.state.ix === expected.x && finalDom.state.iy === expected.y &&
    Math.abs(Number(finalDom.value) - expectedFinalF.toFixed(2)) < 0.011 && finalDom.unit === '°F',
    { expected: { ...expected, expectedF: Number(expectedFinalF.toFixed(2)) }, dom: finalDom });
  await page.screenshot({ path: join(dir, 'shots', '05-final-f-range.png') });

  // 关闭取样
  net.stage = 'disable-sampling';
  await realClick(client, page, '#sample-toggle');
  await sleep(500);
  const afterOff = await page.evaluate(() => {
    const heat = document.getElementById('heat-canvas');
    const hctx = heat.getContext('2d');
    const img = hctx.getImageData(0, 0, heat.width, heat.height).data;
    const colors = new Set();
    for (let i = 0; i < img.length; i += 16) colors.add(`${img[i]},${img[i + 1]},${img[i + 2]}`);
    return {
      phase: window.__THERMAL__.samplingPhase,
      ready: window.__THERMAL__.samplingReady,
      state: window.__THERMAL__.getState(),
      overlayHidden: document.getElementById('overlay-canvas').hidden,
      readoutValue: document.getElementById('readout-value').textContent,
      extMax: document.getElementById('ext-max-value').textContent,
      legacyLayers: document.querySelectorAll('.legacy-layer').length,
      distinctHeatColors: colors.size,
      toggleAria: document.getElementById('sample-toggle').getAttribute('aria-checked'),
    };
  });
  check('关闭取样后读数/覆盖层清除且彩图仍在',
    afterOff.phase === 'off' && afterOff.ready === false && afterOff.state === null &&
    afterOff.overlayHidden === true && afterOff.readoutValue === '—' && afterOff.extMax === '—' &&
    afterOff.legacyLayers === 0 && afterOff.distinctHeatColors > 200 && afterOff.toggleAria === 'false',
    afterOff);
  await page.screenshot({ path: join(dir, 'shots', '06-after-disable.png') });

  writeFileSync(join(dir, 'network.json'), JSON.stringify(net.requests, null, 2));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify(checks, null, 2));
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ id: sc.id, pageErrors, console: await page.evaluate(() => window.__THERMAL__.errors) }, null, 2));
  await context.close();
  return { id: sc.id, ok: checks.every((c) => c.pass) && pageErrors.length === 0, checks };
}

// ---------- 竞态：开启后立即取消 + 网络节流，晚到结果不得上屏 ----------
async function runRaceScenario(browser) {
  const sc = { id: 'fast-race-cancel' };
  const dir = join(OUT_DIR, sc.id);
  mkdirSync(join(dir, 'shots'), { recursive: true });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.stack || e)));
  const client = await page.createCDPSession();
  await client.send('Network.enable');
  const net = { stage: 'boot', requests: [] };
  attachNetwork(client, net);

  await page.goto(`${BASE}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__THERMAL__ && document.getElementById('data-badge').dataset.state === 'ok', { timeout: 15000 });
  await sleep(200);

  // 对所有请求加延迟/限速，放大“模块/数据晚到”窗口（f32 约 4.9MB）
  await client.send('Network.emulateNetworkConditions', {
    offline: false, latency: 200, downloadThroughput: 5_000_000, uploadThroughput: 5_000_000,
  });
  net.stage = 'enable-then-cancel';
  const toggleRect = await page.evaluate(() => {
    const b = document.getElementById('sample-toggle').getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  const clickAt = async () => {
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: toggleRect.x, y: toggleRect.y });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: toggleRect.x, y: toggleRect.y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(15);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: toggleRect.x, y: toggleRect.y, button: 'left', buttons: 0, clickCount: 1 });
  };
  await clickAt(); // 第一次：开启（进入 loading，开始动态 import + fetch）
  await sleep(70);
  await clickAt(); // 第二次：加载中取消
  await sleep(2800); // 等被延迟/限速的请求全部回来

  const after = await page.evaluate(() => ({
    phase: window.__THERMAL__.samplingPhase,
    ready: window.__THERMAL__.samplingReady,
    state: window.__THERMAL__.getState(),
    overlayHidden: document.getElementById('overlay-canvas').hidden,
    readoutValue: document.getElementById('readout-value').textContent,
    loadingHidden: document.getElementById('stage-loading').hidden,
    errors: window.__THERMAL__.errors,
    ledgerLen: window.__THERMAL__.bench.ledger.length,
  }));
  await page.screenshot({ path: join(dir, 'shots', '01-after-race-cancel.png') });
  await client.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  const lazyReqs = net.requests.filter((r) => r.path.includes('sampling') || r.path.includes('thermal-field'));
  const checks = [
    { name: '取消后状态回到 off', pass: after.phase === 'off', detail: after.phase },
    { name: '取样从未就绪/挂载', pass: after.ready === false && after.state === null && after.overlayHidden === true, detail: after },
    { name: '读数保持占位', pass: after.readoutValue === '—', detail: after.readoutValue },
    { name: '加载遮罩已隐藏', pass: after.loadingHidden === true, detail: after.loadingHidden },
    { name: '没有任何取样台账记录（晚到结果未执行绘制）', pass: after.ledgerLen === 0, detail: after.ledgerLen },
    { name: '页面无 JS 错误', pass: pageErrors.length === 0 && after.errors.length === 0, detail: { pageErrors, bridge: after.errors } },
    { name: '晚到的懒加载请求确实发生过（证据）', pass: lazyReqs.length >= 2, detail: lazyReqs.map((r) => ({ path: r.path, status: r.status, durationMs: r.durationMs })) },
  ];
  writeFileSync(join(dir, 'network.json'), JSON.stringify(net.requests, null, 2));
  writeFileSync(join(dir, 'checks.json'), JSON.stringify(checks, null, 2));
  writeFileSync(join(dir, 'race-state.json'), JSON.stringify(after, null, 2));
  await context.close();
  return { id: sc.id, ok: checks.every((c) => c.pass), checks };
}

async function main() {
  const server = await ensureServer();
  const chromeExists = existsSync(CHROME_BIN);
  if (!chromeExists) throw new Error(`未找到 Chrome：${CHROME_BIN}，可用 CHROME_BIN 环境变量指定`);
  const browser = await puppeteer.launch({
    executablePath: CHROME_BIN,
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions', '--force-color-profile=srgb'],
  });
  const chromeVersion = await browser.version();
  const summary = {
    runId: `run-${RUN_ID}`,
    outDir: OUT_DIR,
    startedAt: new Date().toISOString(),
    node: process.version,
    chromeBin: CHROME_BIN,
    chromeVersion,
    puppeteerCore: JSON.parse(readFileSync(join(ROOT, 'node_modules', 'puppeteer-core', 'package.json'), 'utf8')).version || 'unknown',
    trajectory: TRAJECTORY_META,
    expectedFinal: expectedFinalFromDisk(),
    scenarios: [],
  };
  console.log(`[bench] ${chromeVersion} | trajectory ${TRAJECTORY_META.totalSteps} steps -> (${TRAJECTORY_META.final.x},${TRAJECTORY_META.final.y})`);
  try {
    for (const sc of [
      { id: 'fast', query: '', engine: 'fast' },
      { id: 'legacy', query: '?engine=legacy', engine: 'legacy' },
      { id: 'legacy-redraw-only', query: '?engine=legacy&compute=none', engine: 'legacy-compute-none' },
    ]) {
      console.log(`[bench] running perf scenario: ${sc.id}`);
      const r = await runPerfScenario(browser, sc);
      summary.scenarios.push(r);
      console.log(`[bench] ${sc.id}: pass=${r.ok} correctness=${JSON.stringify(r.correctness ? { pass: r.correctness.pass, drainMs: r.correctness.drainMsAfterLastMove } : null)} ledger=${r.ledger} reqs=${r.requests}`);
    }
    console.log('[bench] running robust scenario');
    summary.scenarios.push(await runRobustScenario(browser));
    console.log('[bench] running race-cancel scenario');
    summary.scenarios.push(await runRaceScenario(browser));
  } finally {
    await browser.close();
    if (server.child) server.child.kill('SIGTERM');
  }
  summary.finishedAt = new Date().toISOString();
  summary.allPass = summary.scenarios.every((s) => s.ok);
  writeFileSync(join(OUT_DIR, 'index.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(ROOT, 'bench', 'results', 'latest-summary.json'), JSON.stringify(summary, null, 2));
  console.log(`[bench] done. allPass=${summary.allPass} -> ${OUT_DIR}`);
  if (!summary.allPass) process.exitCode = 1;
}

main().catch((err) => { console.error('[bench] fatal', err); process.exit(1); });
