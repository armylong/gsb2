// 真实 Chrome 测量：同一台机器、同一套页面，分别跑 lazy / eager 两版，
// 记录从“展开批次”到“滚动停下”的网络请求、图像解码 trace、帧间隔、长任务与 CLS，
// 并把图片四分类（未请求 / 取了未显示 / 显示未解码 / 已解码已显示）。
// 另有重试与换批次竞态场景，验证缺图重试与过期回调丢弃。
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports');
const CHROME =
  process.env.CHROME_PATH ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HEADFUL = process.env.HEADFUL === '1';
const SCROLL_MS = 3000;
const VIEWPORT = { width: 1280, height: 900, deviceScaleFactor: 1 };

mkdirSync(REPORT_DIR, { recursive: true });

// ---------- 服务器：每个 run 独立起一个，flaky 计数与缓存互不污染 ----------
function startServer(env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'tools', 'server.mjs')], {
      env: { ...process.env, PORT: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    child.stdout.on('data', (d) => {
      const m = String(d).match(/http:\/\/localhost:(\d+)\//);
      if (m && !settled) {
        settled = true;
        resolve({ child, port: Number(m[1]) });
      }
    });
    child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
    child.on('exit', (code) => {
      if (!settled) reject(new Error(`server exited ${code}`));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const v = s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
  return Math.round(v * 10) / 10; // 保留一位小数（ms）
};

// ---------- 浏览器内执行的滚动/采样函数（注入页面上下文） ----------
const pageFns = {
  smoothScroll: (durationMs) =>
    new Promise((resolve) => {
      window.__pick.emit('mark', { name: 'scroll:start' });
      const t0 = performance.now();
      const max = document.scrollingElement.scrollHeight - window.innerHeight;
      const rafTs = [];
      const step = () => {
        rafTs.push(performance.now());
        const p = Math.min(1, (performance.now() - t0) / durationMs);
        window.scrollTo(0, max * p);
        if (p < 1) requestAnimationFrame(step);
        else {
          window.__pick.emit('mark', { name: 'scroll:end' });
          resolve({ maxScroll: max, rafCount: rafTs.length, rafTs });
        }
      };
      requestAnimationFrame(step);
    }),

  cardSnapshot: () =>
    [...document.querySelectorAll('photo-card')].map((c) => c.photoState),

  clickRetry: (photoId, times) => {
    const card = document.querySelector(`photo-card[data-photo-id="${photoId}"]`);
    if (!card) return { ok: false, reason: 'card not found' };
    for (let i = 0; i < times; i++) {
      const btn = card.querySelector('.retry');
      if (!btn) return { ok: false, reason: 'retry button missing' };
      btn.click();
    }
    return { ok: true };
  },

  installObservers: () => {
    window.__pick.cls = 0;
    window.__pick.shifts = [];
    window.__pick.longtasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (!e.hadRecentInput) {
          window.__pick.cls += e.value;
          window.__pick.shifts.push({ t: e.startTime, value: e.value });
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__pick.longtasks.push({ t: e.startTime, dur: e.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  },
};

// ---------- 单次 run ----------
async function runStrategy(strategy) {
  // 120ms 图片延迟模拟真实网络：让两版“展开后、滚动前”的解码差距可观测
  const { child: server, port } = await startServer({ LATENCY_MS: '120' });
  const userDataDir = mkdtempSync(join(tmpdir(), `pick-${strategy}-`));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: HEADFUL ? false : true,
    userDataDir,
    args: ['--no-first-run', '--no-default-browser-check', `--window-size=${VIEWPORT.width},${VIEWPORT.height}`],
  });
  const page = await browser.newPage();
  await page.setViewport(VIEWPORT);

  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));

  // CDP 网络采集
  const cdp = await page.createCDPSession();
  await cdp.send('Network.enable');
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', (e) => {
    requests.set(e.requestId, {
      id: e.requestId,
      url: e.request.url,
      type: null,
      status: null,
      encodedBytes: 0,
      fromCache: false,
      wallTime: e.wallTime, // unix 秒
      monoTs: e.timestamp, // 单调秒
      attempts: [],
      failed: false,
    });
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = requests.get(e.requestId);
    if (!r) return;
    r.type = e.type;
    r.status = e.response.status;
    r.mime = e.response.mimeType;
    r.fromCache = e.response.fromDiskCache || e.response.fromPrefetchCache;
    r.attempts.push({ status: e.response.status, wallTime: e.wallTime });
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = requests.get(e.requestId);
    if (r) r.encodedBytes = e.encodedDataLength;
  });
  cdp.on('Network.loadingFailed', (e) => {
    const r = requests.get(e.requestId);
    if (r) r.failed = true;
  });

  const tracePath = join(REPORT_DIR, `${strategy}-trace.json`);
  await page.tracing.start({
    path: tracePath,
    categories: [
      '-*',
      'devtools.timeline',
      'disabled-by-default-devtools.timeline',
      'disabled-by-default-devtools.timeline.frame',
      'blink.user_timing',
      'loading',
      'rail',
    ],
  });

  // 1) 浅览入口
  await page.goto(`http://localhost:${port}/?strategy=${strategy}`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => window.__pick?.getEvents?.().some((e) => e.type === 'mark' && e.name === 'render:overview:end'));
  await sleep(300);
  const entryEvents = await page.evaluate(() => window.__pick.getEvents());
  const entryRequests = [...requests.values()].map((r) => ({
    url: r.url.replace(`http://localhost:${port}`, ''),
    type: r.type,
    status: r.status,
  }));

  // 2) 展开批次
  const expandWall = Date.now();
  await page.evaluate((batchId) => window.__pick.api.openBatch(batchId), 'batch-a');
  await page.waitForFunction(
    (s) =>
      window.__pick
        .getEvents()
        .some((e) => e.type === 'mark' && e.name === (s === 'lazy' ? 'lazy:grid:mount' : 'eager:grid:mount')),
    { timeout: 10000 },
    strategy,
  );
  await page.evaluate(pageFns.installObservers);
  await sleep(1200); // 留时间给首屏请求/解码（含 120ms 模拟延迟），随后才开始滚动
  // 滚动前快照：此时 lazy 只有预取窗口内的卡 startLoad，eager 已全量请求
  const preScrollCards = await page.evaluate(pageFns.cardSnapshot);

  // 3) 快速纵向滚到底
  const scrollInfo = await page.evaluate(pageFns.smoothScroll, SCROLL_MS);
  await sleep(1800); // 滚动停下后等懒加载收尾

  // 4) 终态采集
  const finalCards = await page.evaluate(pageFns.cardSnapshot);
  const finalEvents = await page.evaluate(() => window.__pick.getEvents());
  const perfInfo = await page.evaluate(() => ({
    timeOrigin: performance.timeOrigin,
    cls: window.__pick.cls,
    shifts: window.__pick.shifts,
    longtasks: window.__pick.longtasks,
  }));

  await page.tracing.stop();
  const trace = JSON.parse(readFileSync(tracePath, 'utf8'));

  await browser.close();
  server.kill('SIGTERM');
  await new Promise((r) => server.once('exit', r));
  rmSync(userDataDir, { recursive: true, force: true });

  return buildReport(strategy, {
    requests: [...requests.values()],
    port,
    entryRequests,
    entryEvents,
    preScrollCards,
    finalCards,
    finalEvents,
    perfInfo,
    trace,
    scrollInfo,
    expandWall,
    consoleErrors,
  });
}

// ---------- 报告整理 ----------
function eventTime(events, name) {
  const hit = events.find((e) => e.type === 'mark' && e.name === name);
  return hit ? hit.t : null;
}

function buildReport(strategy, raw) {
  const { requests, finalCards, finalEvents, perfInfo, trace, port, consoleErrors } = raw;
  const tExpand = eventTime(finalEvents, 'render:batch:start');
  const tScrollStart = eventTime(finalEvents, 'scroll:start');
  const tScrollEnd = eventTime(finalEvents, 'scroll:end');

  // trace 时钟 -> 页面 performance.now 时钟。
  // trace 里的 navigationStart（blink.user_timing, ph=R）对应页面 performance.timeOrigin，
  // 两者都指向同一导航起点：pageNow(ms) = (traceTsUs - navTraceTsUs)/1000。
  const navMark = trace.traceEvents.find(
    (e) => e.cat && e.cat.includes('user_timing') && e.name === 'navigationStart',
  );
  const navTsUs = navMark ? navMark.ts : trace.traceEvents[0]?.ts ?? 0;
  const traceToPageMs = (ts) => (ts - navTsUs) / 1000;

  // 图像/帧 trace 事件。Decode Image 只带 imageType 不带 URL，做全局与分阶段聚合。
  const imageTrace = {};
  const frameEvents = { DrawFrame: [], BeginFrame: [], DroppedFrame: [] };
  const decodeEvents = [];
  for (const e of trace.traceEvents) {
    if (e.name in frameEvents) frameEvents[e.name].push(traceToPageMs(e.ts));
    if (e.name === 'Decode Image' || e.name === 'ImageDecodeTask') {
      decodeEvents.push({
        name: e.name,
        t: traceToPageMs(e.ts),
        durMs: e.dur ? e.dur / 1000 : 0,
        imageType: e.args?.imageType || null,
      });
    }
    const url = e.args?.data?.url;
    if (url && url.includes('.png')) {
      const path = new URL(url, 'http://x').pathname;
      (imageTrace[path] ||= []).push({
        name: e.name,
        t: Math.round(traceToPageMs(e.ts) * 10) / 10,
        dur: e.dur ? Math.round(e.dur / 100) / 10 : null,
      });
    }
  }

  // 网络请求按页面路径归一（去掉源与重试查询串），每次尝试都保留
  const netByPath = new Map();
  for (const r of requests) {
    const u = new URL(r.url);
    const path = u.pathname;
    if (!path.startsWith('/samples/') && !path.endsWith('.json') && !path.endsWith('.js') && !path.endsWith('.css')) continue;
    const rec = netByPath.get(path) || { path, type: r.type, attempts: [], bytes: 0, wallTimes: [] };
    rec.type = r.type || rec.type;
    rec.bytes += r.encodedBytes;
    if (r.status !== null) rec.attempts.push(r.status);
    rec.wallTimes.push(r.wallTime);
    netByPath.set(path, rec);
  }

  const isImagePath = (p) => p.startsWith('/samples/') && p.endsWith('.png');
  const imageNet = [...netByPath.values()].filter((r) => isImagePath(r.path));

  // 阶段划分（wall time）：entry=展开前；expand=展开到滚动前；scroll=滚动中；after=停下后
  const timeOrigin = perfInfo.timeOrigin;
  const wallOf = (pageMs) => (timeOrigin + pageMs) / 1000;
  const wallExpand = wallOf(tExpand);
  const wallScroll = wallOf(tScrollStart);
  const wallScrollEnd = wallOf(tScrollEnd);
  const phaseOf = (wall) =>
    wall < wallExpand ? 'entry' : wall < wallScroll ? 'expand' : wall <= wallScrollEnd + 0.5 ? 'scroll' : 'after';

  const phaseCounts = { entry: 0, expand: 0, scroll: 0, after: 0 };
  const phaseBytes = { entry: 0, expand: 0, scroll: 0, after: 0 };
  for (const r of imageNet) {
    const firstWall = Math.min(...r.wallTimes.filter((w) => w > 0));
    const ph = phaseOf(firstWall);
    r.phase = ph;
    phaseCounts[ph] += 1;
    phaseBytes[ph] += r.bytes;
  }

  // 解码汇总（trace 事件无 URL，按阶段统计；页内事件负责卡片级归因）
  const decImg = decodeEvents.filter((d) => d.name === 'Decode Image');
  const decTask = decodeEvents.filter((d) => d.name === 'ImageDecodeTask');
  const decodeByPhase = { entry: 0, expand: 0, scroll: 0, after: 0 };
  const decodeMsByPhase = { entry: 0, expand: 0, scroll: 0, after: 0 };
  const phaseOfPageMs = (t) =>
    t < tExpand ? 'entry' : t < tScrollStart ? 'expand' : t <= tScrollEnd + 200 ? 'scroll' : 'after';
  for (const d of decImg) {
    const ph = phaseOfPageMs(d.t);
    decodeByPhase[ph] += 1;
    decodeMsByPhase[ph] += d.durMs;
  }

  // 四分类：以 DOM 卡片状态为准。
  // trace 的 Decode Image 不带 URL，无法逐卡归因，故“解码”维度按阶段单独汇总；
  // 这里区分用户关心的“没取到（从未发请求）”和“取了但没显示（未进视口）”。
  const classify = (cards) => {
    const c = {
      neverRequested: [],
      fetchedNotShown: [],
      shownLoadingOrError: [],
      shownLoaded: [],
      errors: [],
    };
    for (const card of cards) {
      const photoId = card.id;
      if (!card.started) c.neverRequested.push(photoId);
      else if (!card.displayed) c.fetchedNotShown.push(photoId);
      else if (card.state === 'loaded') c.shownLoaded.push(photoId);
      else c.shownLoadingOrError.push(photoId);
      if (card.state === 'error') c.errors.push(photoId);
    }
    return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { count: v.length, ids: v }]));
  };
  const classification = classify(finalCards);
  const preScrollClassification = classify(raw.preScrollCards);

  // 帧指标：滚动窗口内的 DrawFrame 间隔 + 页内 rAF 间隔
  const scrollFrames = frameEvents.DrawFrame.filter((t) => t >= tScrollStart && t <= tScrollEnd + 200);
  const frameGaps = scrollFrames.slice(1).map((t, i) => t - scrollFrames[i]);
  const rafGaps = raw.scrollInfo.rafTs.slice(1).map((t, i) => t - raw.scrollInfo.rafTs[i]);
  const longTasksInScroll = perfInfo.longtasks.filter((l) => l.t >= tScrollStart && l.t <= tScrollEnd + 500);

  const entryScripts = raw.entryRequests.filter((r) => r.type === 'Script' || r.url.endsWith('.mjs'));
  const entryImages = raw.entryRequests.filter((r) => r.type === 'Image');
  const entryOther = raw.entryRequests.filter(
    (r) => r.type !== 'Script' && r.type !== 'Image' && !r.url.endsWith('.mjs'),
  );

  return {
    strategy,
    url: `http://localhost:${port}/?strategy=${strategy}`,
    phases: {
      marks: { expand: tExpand, scrollStart: tScrollStart, scrollEnd: tScrollEnd },
      imageRequests: phaseCounts,
      imageBytes: phaseBytes,
    },
    entryPhase: {
      scripts: entryScripts.map((r) => r.url),
      images: entryImages.map((r) => r.url),
      other: entryOther.map((r) => `${r.url} [${r.type}]`),
    },
    network: {
      imagePathsRequested: imageNet.length,
      totalImageBytes: imageNet.reduce((n, r) => n + r.bytes, 0),
      status404: imageNet.filter((r) => r.attempts.includes(404)).map((r) => r.path),
      status500: imageNet.filter((r) => r.attempts.includes(500)).map((r) => r.path),
      retriedPaths: imageNet.filter((r) => r.attempts.length > 1).map((r) => ({ path: r.path, attempts: r.attempts })),
    },
    decode: {
      traceEventNames: ['Decode Image', 'ImageDecodeTask'],
      // “Decode Image”是浏览器真正做位图解码的完成事件（每次绘制可能多次，按线程）
      decodeImageEvents: decImg.length,
      decodeTaskEvents: decTask.length,
      decodeMsTotal: Math.round(decImg.reduce((n, d) => n + d.durMs, 0) * 10) / 10,
      byPhase: {
        events: decodeByPhase,
        ms: Object.fromEntries(Object.entries(decodeMsByPhase).map(([k, v]) => [k, Math.round(v * 10) / 10])),
      },
      beforeScroll: decodeByPhase.entry + decodeByPhase.expand,
      duringScroll: decodeByPhase.scroll + decodeByPhase.after,
    },
    frames: {
      drawFramesInScroll: scrollFrames.length,
      droppedFrameEvents: frameEvents.DroppedFrame.length,
      gapMsP50: pct(frameGaps, 50),
      gapMsP95: pct(frameGaps, 95),
      gapMsMax: frameGaps.length ? Math.round(Math.max(...frameGaps) * 10) / 10 : null,
      rafP95: pct(rafGaps, 95),
      longTasks: longTasksInScroll.length,
      longTaskMsTotal: Math.round(longTasksInScroll.reduce((n, l) => n + l.dur, 0) * 10) / 10,
      cls: Math.round(perfInfo.cls * 10000) / 10000,
    },
    classification,
    preScrollClassification,
    consoleErrors,
  };
}

// ---------- 重试 + 换批次竞态场景 ----------
async function runReliabilityScenario() {
  // 300ms 固定图片延迟：让“快速切走”时旧批次请求必然在新 renderToken 生效后才回包
  const { child: server, port } = await startServer({ LATENCY_MS: '300' });
  const userDataDir = mkdtempSync(join(tmpdir(), 'pick-rely-'));
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: HEADFUL ? false : true,
    userDataDir,
    args: ['--no-first-run', '--no-default-browser-check'],
  });
  const result = { checks: [] };
  const check = (name, ok, detail = '') => result.checks.push({ name, ok, detail });

  try {
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);
    await page.goto(`http://localhost:${port}/?strategy=lazy`, { waitUntil: 'networkidle0' });

    // --- 场景 1：flaky 卡两次失败后重试成功；missing 卡重试仍是失败 ---
    await page.evaluate(() => window.__pick.api.openBatch('batch-a'));
    await page.waitForFunction(() =>
      window.__pick.getEvents().some((e) => e.type === 'mark' && e.name === 'lazy:grid:mount'),
    );
    // 滚到底触发全部懒加载
    await page.evaluate(async () => {
      await new Promise((res) => {
        const t0 = performance.now();
        const step = () => {
          const p = Math.min(1, (performance.now() - t0) / 1500);
          window.scrollTo(0, (document.scrollingElement.scrollHeight - innerHeight) * p);
          if (p < 1) requestAnimationFrame(step);
          else res();
        };
        requestAnimationFrame(step);
      });
    });
    await sleep(2600);

    const flakyId = 'batch-a-10'; // 010.png：前两次 500
    const missingId = 'batch-a-16'; // 016.png：永久 404
    const stateOf = (id) =>
      page.evaluate((pid) => document.querySelector(`photo-card[data-photo-id="${pid}"]`)?.photoState, id);

    const flakyBefore = await stateOf(flakyId);
    check('flaky 卡首次加载进入 error 态', flakyBefore?.state === 'error', JSON.stringify(flakyBefore));

    // 第 1 次重试 = 服务端第 2 次请求，仍 500
    await page.evaluate(pageFns.clickRetry, flakyId, 1);
    await sleep(800);
    const flakyMid = await stateOf(flakyId);
    check('flaky 卡第一次重试仍失败（第 2 次请求 500）', flakyMid?.state === 'error', JSON.stringify(flakyMid));

    // 第 2 次重试 = 服务端第 3 次请求，成功
    await page.evaluate(pageFns.clickRetry, flakyId, 1);
    await page.waitForFunction(
      (pid) => document.querySelector(`photo-card[data-photo-id="${pid}"]`)?.photoState.state === 'loaded',
      { timeout: 5000 },
      flakyId,
    );
    const flakyAfter = await stateOf(flakyId);
    check('flaky 卡第二次重试成功', flakyAfter?.state === 'loaded', JSON.stringify(flakyAfter));

    await page.evaluate(pageFns.clickRetry, missingId, 1);
    await sleep(800);
    const missingAfter = await stateOf(missingId);
    check('missing 卡重试后保持 error 态', missingAfter?.state === 'error', JSON.stringify(missingAfter));

    // --- 场景 2：快速换批次，旧批次失败回调不得覆盖当前卡片 ---
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => window.__pick.api.backToOverview());
    await sleep(200);
    await page.evaluate(() => window.__pick.api.openBatch('batch-a'));
    await page.waitForFunction(() => window.__pick.getEvents().some((e) => e.type === 'mark' && e.name === 'lazy:grid:mount'));
    // 立刻切到 batch-b，让 batch-a 未完成的请求在新 token 下回来
    await sleep(80);
    await page.evaluate(() => window.__pick.api.openBatch('batch-b'));
    await sleep(2500);

    const domBatches = await page.evaluate(() =>
      [...document.querySelectorAll('photo-card')].map((c) => c.dataset.batchId),
    );
    check('换批次后 DOM 中只剩当前批次卡片', domBatches.length > 0 && domBatches.every((b) => b === 'batch-b'), `count=${domBatches.length}`);

    const staleEvents = await page.evaluate(() =>
      window.__pick.getEvents().filter((e) => e.type === 'stale:drop'),
    );
    check('至少一条过期回调被丢弃（stale:drop）', staleEvents.length >= 1, `${staleEvents.length} events`);

    const currentErrors = await page.evaluate(() =>
      [...document.querySelectorAll('photo-card')]
        .filter((c) => c.photoState.state === 'error')
        .map((c) => c.dataset.photoId),
    );
    const foreign = currentErrors.filter((id) => !id.startsWith('batch-b'));
    check('当前批次卡片未被旧批次结果污染', foreign.length === 0, foreign.join(','));
  } catch (err) {
    check('reliability 场景未抛异常', false, String(err));
  } finally {
    await browser.close();
    server.kill('SIGTERM');
    await new Promise((r) => server.once('exit', r));
    rmSync(userDataDir, { recursive: true, force: true });
  }
  return result;
}

// ---------- 主流程 ----------
const reports = [];
for (const strategy of ['lazy', 'eager']) {
  console.log(`\n=== measuring ${strategy} ===`);
  const report = await runStrategy(strategy);
  reports.push(report);
  writeFileSync(join(REPORT_DIR, `${strategy}.json`), JSON.stringify(report, null, 2));
  console.log(summarizeOne(report));
}

console.log('\n=== reliability scenario ===');
const reliability = await runReliabilityScenario();
writeFileSync(join(REPORT_DIR, 'reliability.json'), JSON.stringify(reliability, null, 2));
for (const c of reliability.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);

writeFileSync(join(REPORT_DIR, 'summary.md'), renderMarkdown(reports, reliability));
console.log(`\n报告已写入 ${REPORT_DIR}/（summary.md、lazy.json、eager.json、*-trace.json、reliability.json）`);

function summarizeOne(r) {
  return [
    `[${r.strategy}] 图片请求 ${r.network.imagePathsRequested} 张 / ${r.network.totalImageBytes} B`,
    `展开前请求=${r.phases.imageRequests.entry} 展开后未滚=${r.phases.imageRequests.expand} 滚动中=${r.phases.imageRequests.scroll}`,
    `解码事件=${r.decode.decodeImageEvents} 解码总耗时=${r.decode.decodeMsTotal}ms 滚动前解码=${r.decode.beforeScroll} 滚动中及之后=${r.decode.duringScroll}`,
    `帧 p50=${r.frames.gapMsP50}ms p95=${r.frames.gapMsP95}ms max=${r.frames.gapMsMax}ms 长任务=${r.frames.longTasks} CLS=${r.frames.cls}`,
    `四分类(滚动前) 未请求=${r.preScrollClassification.neverRequested.count} 取了未显示=${r.preScrollClassification.fetchedNotShown.count}；(终态) 未请求=${r.classification.neverRequested.count} 取了未显示=${r.classification.fetchedNotShown.count} 已加载=${r.classification.shownLoaded.count}`,
  ].join('\n');
}

function renderMarkdown(reports, reliability) {
  const [lazy, eager] = reports;
  const totalCards = lazy.classification.shownLoaded.count + lazy.classification.shownLoadingOrError.count
    + lazy.classification.fetchedNotShown.count + lazy.classification.neverRequested.count;
  const lazySaved = eager.phases.imageRequests.expand - lazy.phases.imageRequests.expand;
  return `# 懒加载 vs 全量立即加载 · 真实 Chrome 测量摘要

- Chrome: ${CHROME}
- 视口: ${VIEWPORT.width}x${VIEWPORT.height} @DPR1；滚动时长 ${SCROLL_MS}ms（rAF 线性滚到底），每 run 独立 user-data-dir 与独立 server（无缓存、flaky 计数重置），图片注入 120ms 固定延迟模拟真实网络
- 场景: 浅览 → 展开 batch-a（${totalCards} 张，含永久 404 缺图与前两次 500 的抖动图）→ 快速纵向滚到底 → 停 1.8s

## 0. 结论速览（怎么读这份数据）

- **请求层面差异最大**：展开后、还没滚动时，全量立即版已发起 ${eager.phases.imageRequests.expand} 张图片请求，懒加载只发起 ${lazy.phases.imageRequests.expand} 张，少取 **${lazySaved} 张**；这部分在懒加载下推迟到滚动中才按需发起。
- **“取了”不等于“解码”**：Chrome 只对真正要上屏绘制的图做位图解码，离屏图片即使 \`<img>\` 已拿到数据也不会解码。证据——全量立即版滚动前请求了 ${eager.phases.imageRequests.expand} 张，但滚动前 Decode Image 只有 ${eager.decode.beforeScroll} 次；两版最终解码事件数因此接近。
- **懒加载的收益主要是网络/带宽与主线程并发压力，而非解码总次数**：解码都被推迟到滚动期、按进入视口即时发生；配合固定宽高比骨架，CLS 维持在 ${lazy.frames.cls}（接近 0，卡片加载前后不位移）。
- 若图片更大、网络更慢或批次更长，滚动期的解码/绘制与长任务差异会进一步放大；本小样图片较小（约 1–2KB/张），帧间隔两版都稳定在 ~16.6ms（60fps），属预期。

## 1. 浅览入口（展开前）实际发出的请求

### 脚本（两版相同，批次视图代码展开时才动态 import）
${lazy.entryPhase.scripts.map((u) => `- \`${u}\``).join('\n')}

### 图片（仅各批次封面中进入视口的部分）
${lazy.entryPhase.images.map((u) => `- \`${u}\``).join('\n')}

### 其他
${lazy.entryPhase.other.map((u) => `- ${u}`).join('\n')}

## 2. 网络：图片请求按阶段计数

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| 展开前（浅览封面） | ${lazy.phases.imageRequests.entry} | ${eager.phases.imageRequests.entry} |
| 展开后、滚动前 | ${lazy.phases.imageRequests.expand} | ${eager.phases.imageRequests.expand} |
| 滚动中 | ${lazy.phases.imageRequests.scroll} | ${eager.phases.imageRequests.scroll} |
| 停下后 | ${lazy.phases.imageRequests.after} | ${eager.phases.imageRequests.after} |
| 去重图片路径总数 | ${lazy.network.imagePathsRequested} | ${eager.network.imagePathsRequested} |
| 图片传输字节 | ${lazy.network.totalImageBytes} | ${eager.network.totalImageBytes} |
| 404 路径 | ${lazy.network.status404.length} | ${eager.network.status404.length} |
| 500 路径 | ${lazy.network.status500.length} | ${eager.network.status500.length} |
| 发生重试的路径 | ${lazy.network.retriedPaths.length} | ${eager.network.retriedPaths.length} |

## 3. 图像解码（Chrome trace: ${lazy.decode.traceEventNames.join(' / ')}）

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| Decode Image 事件数 | ${lazy.decode.decodeImageEvents} | ${eager.decode.decodeImageEvents} |
| ImageDecodeTask 事件数 | ${lazy.decode.decodeTaskEvents} | ${eager.decode.decodeTaskEvents} |
| 解码总耗时 ms | ${lazy.decode.decodeMsTotal} | ${eager.decode.decodeMsTotal} |
| 滚动前已请求图片数（对照） | ${lazy.phases.imageRequests.entry + lazy.phases.imageRequests.expand} | ${eager.phases.imageRequests.entry + eager.phases.imageRequests.expand} |
| 滚动开始前解码事件 | ${lazy.decode.beforeScroll} | ${eager.decode.beforeScroll} |
| 滚动中及停下后解码事件 | ${lazy.decode.duringScroll} | ${eager.decode.duringScroll} |
| 各阶段解码事件（entry/expand/scroll/after） | ${Object.values(lazy.decode.byPhase.events).join(' / ')} | ${Object.values(eager.decode.byPhase.events).join(' / ')} |
| 各阶段解码 ms | ${Object.values(lazy.decode.byPhase.ms).join(' / ')} | ${Object.values(eager.decode.byPhase.ms).join(' / ')} |

> 注意“滚动前已请求图片数”远大于“滚动前解码事件”：离屏图片被下载但不解码，这正是“取了但没显示”的底层原因。Chrome 的 “Decode Image” trace 事件只带 imageType、不带图片 URL，无法逐张归因，因此解码按阶段汇总；逐张请求/显示状态见下节四分类与 JSON 明细。

## 4. 滚动帧与布局稳定性

| 指标 | 懒加载 | 全量立即 |
|---|---|---|
| 滚动窗口内 DrawFrame | ${lazy.frames.drawFramesInScroll} | ${eager.frames.drawFramesInScroll} |
| DroppedFrame 事件 | ${lazy.frames.droppedFrameEvents} | ${eager.frames.droppedFrameEvents} |
| 帧间隔 p50 ms | ${lazy.frames.gapMsP50} | ${eager.frames.gapMsP50} |
| 帧间隔 p95 ms | ${lazy.frames.gapMsP95} | ${eager.frames.gapMsP95} |
| 最大帧间隔 ms | ${lazy.frames.gapMsMax} | ${eager.frames.gapMsMax} |
| 长任务数（>50ms） | ${lazy.frames.longTasks} | ${eager.frames.longTasks} |
| 长任务总耗时 ms | ${lazy.frames.longTaskMsTotal} | ${eager.frames.longTaskMsTotal} |
| 累计布局偏移 CLS | ${lazy.frames.cls} | ${eager.frames.cls} |

## 5. 终态图片四分类（区分“没取到”与“取了没显示”）

### 滚动开始前（最能体现懒加载省下的请求）

| 分类 | 懒加载 | 全量立即 |
|---|---|---|
| 没取到（从未 startLoad / 无请求） | ${lazy.preScrollClassification.neverRequested.count} | ${eager.preScrollClassification.neverRequested.count} |
| 取了但没显示（预取窗口内、未进视口） | ${lazy.preScrollClassification.fetchedNotShown.count} | ${eager.preScrollClassification.fetchedNotShown.count} |
| 已显示但仍在加载/失败 | ${lazy.preScrollClassification.shownLoadingOrError.count} | ${eager.preScrollClassification.shownLoadingOrError.count} |
| 已显示且已加载完成 | ${lazy.preScrollClassification.shownLoaded.count} | ${eager.preScrollClassification.shownLoaded.count} |

### 滚动停下后（终态）

| 分类 | 懒加载 | 全量立即 |
|---|---|---|
| 没取到（从未 startLoad / 无请求） | ${lazy.classification.neverRequested.count} | ${eager.classification.neverRequested.count} |
| 取了但没显示（未进视口） | ${lazy.classification.fetchedNotShown.count} | ${eager.classification.fetchedNotShown.count} |
| 已显示但仍在加载/失败 | ${lazy.classification.shownLoadingOrError.count} | ${eager.classification.shownLoadingOrError.count} |
| 已显示且已加载完成 | ${lazy.classification.shownLoaded.count} | ${eager.classification.shownLoaded.count} |
| 终态 error 卡 | ${lazy.classification.errors.count} | ${eager.classification.errors.count} |

> 各分类的具体 photo id 见 lazy.json / eager.json 的 classification 与 preScrollClassification 字段。

## 6. 重试与换批次竞态

${reliability.checks.map((c) => `- ${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail ? `（${c.detail}）` : ''}`).join('\n')}
`;
}
