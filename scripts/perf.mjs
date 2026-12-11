import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// Fixed slow-link measurement with a real browser.
//
// Link profile (fixed, not adaptive):
//   · 250 ms latency per request (one-way, applied to first byte)
//   · 1 500 kbps ≈ 187 500 bytes/s per response
//   · gzip responses (server-side, level 6)
// Browser: installed Google Chrome (channel=chrome), headless, 1280×960.
//
// Measurements:
//   1. cold-open first-operable time (reading rendered AND note box accepts input)
//   2. note-entry response time (submit click → confirmed receipt)
//   3. request bytes (encoded transfer, including chunk downloads)
//   4. 12 consecutive station switches, then settle: in-flight requests must be
//      zero and background compute (CDP TaskDuration / JS heap) must return to
//      the cold-open idle level within tolerance.
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PERF_PORT ?? 4180);
const BASE = `http://localhost:${PORT}`;
const LINK_LATENCY_MS = Number(process.env.LINK_LATENCY_MS ?? 250);
const LINK_BPS = Number(process.env.LINK_BPS ?? 187_500);
const SWITCHES = Number(process.env.PERF_SWITCHES ?? 12);
const SETTLE_MS = Number(process.env.PERF_SETTLE_MS ?? 3000);
const IDLE_WINDOW_MS = 3000;

const TOLERANCE = {
  idleTaskMsPerWindow: Number(process.env.PERF_IDLE_TASK_MS ?? 120),
  heapGrowthRatio: Number(process.env.PERF_HEAP_RATIO ?? 1.35),
  heapGrowthBytes: 8 * 1024 * 1024,
};

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await wait(200);
  }
  throw new Error(`server at ${url} did not start in ${timeoutMs}ms`);
}

function startServer() {
  const child = spawn('node', ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      LINK_LATENCY_MS: String(LINK_LATENCY_MS),
      LINK_BPS: String(LINK_BPS),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));
  return { child, logs };
}

async function metrics(session) {
  const { metrics: raw } = await session.send('Performance.getMetrics');
  const map = Object.fromEntries(raw.map((entry) => [entry.name, entry.value]));
  return map;
}

async function collectHeap(session) {
  await session.send('HeapProfiler.collectGarbage');
  await wait(200);
  const m = await metrics(session);
  return m.JSHeapUsedSize ?? 0;
}

async function main() {
  if (!fs.existsSync(path.resolve('dist/index.html'))) {
    throw new Error('dist/index.html missing — run `npm run build` first');
  }
  const server = startServer();
  try {
    await waitForServer(`${BASE}/api/_health`);
    await runMeasurement(server);
  } finally {
    server.child.kill('SIGTERM');
    await wait(500);
    if (!server.child.killed) server.child.kill('SIGKILL');
  }
}

async function runMeasurement() {
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Performance.enable');

  // --- request bookkeeping -------------------------------------------------
  const transfers = [];
  const inFlight = new Set();
  page.on('request', (request) => inFlight.add(request));
  page.on('requestfinished', (request) => inFlight.delete(request));
  page.on('requestfailed', (request) => inFlight.delete(request));
  page.on('response', (response) => {
    const headers = response.headers();
    const length = Number(headers['content-length'] ?? 0);
    const request = response.request();
    const url = new URL(response.url());
    const headersLength = Number.isFinite(length) ? length : 0;
    // content-length is the compressed transfer size for our gzip/chunked
    // responses; for responses without one (304, streaming), measure the body.
    const record = {
      path: url.pathname,
      type: request.resourceType(),
      status: response.status(),
      bytes: headersLength,
    };
    transfers.push(record);
    if (!headersLength) {
      response
        .body()
        .then((body) => {
          record.bytes = body.length;
        })
        .catch(() => undefined);
    }
  });

  // --- 1. cold open ---------------------------------------------------------
  const navStart = Date.now();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });

  // The app is first usable when the current reading is painted AND the note
  // box accepts keyboard input; measure the later of the two.
  await page.locator('[data-test="reading-value"]').waitFor({ timeout: 60_000 });
  const readingVisibleMs = Date.now() - navStart;
  await page.locator('[data-test="note-text"]').waitFor({ timeout: 60_000 });
  await page.locator('[data-test="note-text"]').click();
  await page.locator('[data-test="note-text"]').pressSequentially('测', { delay: 10 });
  const firstOperableMs = Date.now() - navStart;

  const railIds = await page
    .locator('[data-test="station-item"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-station')));

  // Baseline idle window: let the cold-open fetches finish, then measure CPU.
  const baselineHeap = await collectHeap(session);
  const baselineMetrics = await metrics(session);
  const baselineTask0 = baselineMetrics.TaskDuration ?? 0;
  await wait(IDLE_WINDOW_MS);
  const baselineIdle = await metrics(session);
  const baselineIdleTaskMs = ((baselineIdle.TaskDuration ?? 0) - baselineTask0) * 1000;
  const baselineTransfers = transfers.slice();
  const coldOpenBytes = sumBytes(baselineTransfers);
  const historyFetchedOnColdOpen = baselineTransfers.filter((t) => t.path.includes('/history')).length;
  const chartChunksOnColdOpen = baselineTransfers.filter((t) => t.path.includes('TrendChart')).length;

  // clear the probe character before the real entry test
  await page.locator('[data-test="note-text"]').fill('');

  // --- 2. note entry response ---------------------------------------------
  const noteText = `慢网录入响应测量 ${Date.now()}`;
  const t0 = Date.now();
  await page.locator('[data-test="note-text"]').fill(noteText);
  await page.locator('[data-test="note-submit"]').click();
  await page.locator('[data-test="receipt"][data-status="confirmed"]').waitFor({ timeout: 120_000 });
  const noteEntryMs = Date.now() - t0;
  const receiptText = await page.locator('[data-test="receipt"] .receipt-text').first().textContent();

  // --- 3. history on demand ------------------------------------------------
  const historyStart = Date.now();
  await page.locator('[data-test="history-open"]').click();
  await page.locator('[data-test="trend-canvas"]').waitFor({ timeout: 120_000 });
  const historyOpenMs = Date.now() - historyStart;
  const afterHistory = transfers.slice();
  const historyPayload = afterHistory.filter((t) => t.path.includes('/history'));
  const chartChunk = afterHistory.filter((t) => t.path.includes('TrendChart'));
  const historyPayloadBytes = sumBytes(historyPayload);
  const chartChunkBytes = sumBytes(chartChunk);
  const historyRequests = historyPayload.length;
  const chartChunkRequests = chartChunk.length;

  // --- 4. consecutive station switches ------------------------------------
  await page.locator('[data-test="history-close"]').click();
  const switchTimes = [];
  const switchStationIds = [];
  for (let i = 0; i < SWITCHES; i++) {
    const id = railIds[(i + 1) % railIds.length];
    if (!id) break;
    switchStationIds.push(id);
    const started = Date.now();
    await page.locator(`[data-test="station-item"][data-station="${id}"]`).click();
    await page.locator(`[data-test="main-column"][data-station="${id}"]`).waitFor();
    await page.locator('[data-test="reading-value"]').waitFor({ timeout: 60_000 });
    switchTimes.push(Date.now() - started);
    // Do not wait for notes: switching is allowed while they are still loading.
  }
  const switchTotal = Date.now() - navStart;

  // Settle: wait for the rail to stop changing and all requests to finish.
  const settleStart = Date.now();
  let quietSince = 0;
  while (Date.now() - settleStart < 30_000) {
    if (inFlight.size === 0) {
      if (quietSince === 0) quietSince = Date.now();
      if (Date.now() - quietSince >= 500) break;
    } else {
      quietSince = 0;
    }
    await wait(50);
  }
  await wait(SETTLE_MS);
  const inFlightAfterSettle = inFlight.size;
  const postHeap = await collectHeap(session);
  const afterMetrics = await metrics(session);
  const afterTask0 = afterMetrics.TaskDuration ?? 0;
  await wait(IDLE_WINDOW_MS);
  const afterIdle = await metrics(session);
  const afterIdleTaskMs = ((afterIdle.TaskDuration ?? 0) - afterTask0) * 1000;
  const afterHeap = await collectHeap(session);

  const finalTransfers = transfers.slice();
  const totalBytes = sumBytes(finalTransfers);
  const switchBytes = sumBytes(finalTransfers) - sumBytes(afterHistory);

  // --- assertions ----------------------------------------------------------
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  check(
    '冷开不下载历史资源',
    historyFetchedOnColdOpen === 0 && chartChunksOnColdOpen === 0,
    `历史请求 ${historyFetchedOnColdOpen} 个，图表块 ${chartChunksOnColdOpen} 个`,
  );
  check(
    '首次可操作时间 < 8s（固定慢网）',
    firstOperableMs < 8000,
    `${firstOperableMs} ms（读数可见 ${readingVisibleMs} ms）`,
  );
  check('录入响应 < 5s', noteEntryMs < 5000, `${noteEntryMs} ms`);
  check(
    '录入确认与输入一致',
    (receiptText ?? '').trim() === noteText,
    JSON.stringify({ sent: noteText, confirmed: receiptText }),
  );
  check(
    '历史详情按需加载（请求 1 个、图表块 1 个）',
    historyRequests === 1 && chartChunkRequests === 1,
    `${historyRequests} 个历史请求 / ${chartChunkRequests} 个图表块请求`,
  );
  check(
    `连续换站 ${SWITCHES} 次后无在途请求`,
    inFlightAfterSettle === 0,
    `在途 ${inFlightAfterSettle} 个，换站总耗时 ${switchTotal} ms`,
  );
  check(
    '稳定后后台计算回到初始水平',
    afterIdleTaskMs <= TOLERANCE.idleTaskMsPerWindow &&
      afterIdleTaskMs <= Math.max(60, baselineIdleTaskMs * 1.5 + 10),
    `初始空闲 ${IDLE_WINDOW_MS} ms 内任务耗时 ${baselineIdleTaskMs.toFixed(1)} ms，换站稳定后 ${afterIdleTaskMs.toFixed(1)} ms`,
  );
  check(
    '稳定后堆内存不持续增长',
    afterHeap <= Math.max(baselineHeap * TOLERANCE.heapGrowthRatio, baselineHeap + TOLERANCE.heapGrowthBytes),
    `初始 ${(baselineHeap / 1048576).toFixed(1)} MB → 稳定后 ${(afterHeap / 1048576).toFixed(1)} MB`,
  );

  const report = {
    profile: {
      browser: 'Google Chrome (channel=chrome)',
      latencyMs: LINK_LATENCY_MS,
      bytesPerSecond: LINK_BPS,
      gzip: true,
      viewport: '1280x960',
    },
    coldOpen: {
      firstOperableMs,
      readingVisibleMs,
      transferBytes: coldOpenBytes,
      historyRequests: historyFetchedOnColdOpen,
      chartChunkRequests: chartChunksOnColdOpen,
    },
    noteEntry: { responseMs: noteEntryMs, confirmedText: receiptText },
    history: {
      openMs: historyOpenMs,
      payloadBytes: historyPayloadBytes,
      chartChunkBytes,
      requests: historyRequests,
      chartChunkRequests,
    },
    switches: {
      count: switchStationIds.length,
      totalMs: switchTotal,
      maxMs: switchTimes.length ? Math.max(...switchTimes) : 0,
      avgMs: switchTimes.length
        ? Math.round(switchTimes.reduce((a, b) => a + b, 0) / switchTimes.length)
        : 0,
      inFlightAfterSettle,
      switchRequestBytes: switchBytes,
    },
    settle: {
      baselineIdleTaskMs,
      afterIdleTaskMs,
      baselineHeapMB: +(baselineHeap / 1048576).toFixed(2),
      afterHeapMB: +(afterHeap / 1048576).toFixed(2),
    },
    totalTransferBytes: totalBytes,
    requestsByPath: groupByPath(finalTransfers),
    checks,
  };

  fs.mkdirSync('tmp', { recursive: true });
  fs.writeFileSync('tmp/perf-report.json', `${JSON.stringify(report, null, 2)}\n`);
  print(report);

  const failures = checks.filter((c) => !c.ok);
  await browser.close();
  if (failures.length) {
    console.error(`\n${failures.length} 项未达标：${failures.map((f) => f.name).join('、')}`);
    process.exitCode = 1;
  }
}

function sumBytes(entries) {
  return entries.reduce((total, entry) => total + entry.bytes, 0);
}

function groupByPath(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.path
      .replace(/\/api\/stations\/([^/]+)\/(reading|notes|history)/, '/api/stations/:id/$2')
      .replace(/^\/assets\/(index|vendor|rolldown-runtime|TrendChart)-[^.]+\.(js|css)$/, '/assets/$1.$2');
    const current = groups.get(key) ?? { count: 0, bytes: 0, statuses: [] };
    current.count += 1;
    current.bytes += entry.bytes;
    current.statuses.push(entry.status);
    groups.set(key, current);
  }
  return [...groups.entries()].map(([path, value]) => ({ path, ...value }));
}

function print(report) {
  const lines = [
    '设备巡检工作台 · 固定慢网实测（真实 Chrome）',
    `链路：${report.profile.latencyMs} ms 延迟 / ${(report.profile.bytesPerSecond / 1024).toFixed(0)} KB/s / gzip`,
    '',
    `冷开首次可操作：${report.coldOpen.firstOperableMs} ms（读数可见 ${report.coldOpen.readingVisibleMs} ms）`,
    `冷开传输字节：${fmtBytes(report.coldOpen.transferBytes)}（历史请求 ${report.coldOpen.historyRequests}，图表块 ${report.coldOpen.chartChunkRequests}）`,
    `录入响应：${report.noteEntry.responseMs} ms`,
    `历史打开：${report.history.openMs} ms · 载荷 ${fmtBytes(report.history.payloadBytes)} + 图表块 ${fmtBytes(report.history.chartChunkBytes)}`,
    `连续换站 ${report.switches.count} 次：平均 ${report.switches.avgMs} ms，最大 ${report.switches.maxMs} ms，稳定后在途请求 ${report.switches.inFlightAfterSettle} 个`,
    `空闲任务耗时：初始 ${report.settle.baselineIdleTaskMs.toFixed(1)} ms → 稳定后 ${report.settle.afterIdleTaskMs.toFixed(1)} ms`,
    `堆内存：初始 ${report.settle.baselineHeapMB} MB → 稳定后 ${report.settle.afterHeapMB} MB`,
    '',
    '检查项：',
    ...report.checks.map((c) => `  ${c.ok ? '✓' : '✗'} ${c.name} — ${c.detail}`),
    '',
    `报告已写入 tmp/perf-report.json`,
  ];
  console.log(lines.join('\n'));
}

function fmtBytes(n) {
  return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
}

await main();
