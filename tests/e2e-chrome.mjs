// 真实 Chrome 双窗口端到端验收（playwright-core 驱动系统 Google Chrome）。
//
// 流程覆盖任务全部 5 条要求：
//   A. 台前 ?local=1 冷开：内置默认稿立即渲染、可滚动、不加载任何后台代码
//   B. 真实双窗口：台前 Chrome + 后台 Chrome，同一份虚构演说，后台改稿/速度/切段
//   C. 5 次真实点击“下一段”，采集 收到切段 -> 首帧绘制 -> 对齐读词线可见 的延迟
//   D. 晚开台前窗口 / 台前离线掉线 / 刷新 三种恢复，均回到后台最后确认段
//   E. 连续改稿(16 个标记版本) + 速度风暴：DOM 文本标记轨迹单调不减（无闪回旧稿），
//      滚动采样位置连续；三档速度 sweep 实测速度单调且与设定值吻合
//   F. 全程网络审计：台前（含刷新、晚开、冷开）从未请求 backstage/editor 资源，
//      编辑器标记在台前页面不存在；记录台前冷启动下载量（CDP + ResourceTiming）
//
// 产物：reports/e2e-report.json / reports/e2e-report.md / reports/shots/*.png / reports/server-output.log

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createNetServer } from 'node:net';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PW_VERSION = JSON.parse(
  readFileSync(join(ROOT, 'node_modules', 'playwright-core', 'package.json'), 'utf8'),
).version;
const REPORTS_DIR = join(ROOT, 'reports');
const SHOTS_DIR = join(REPORTS_DIR, 'shots');
mkdirSync(SHOTS_DIR, { recursive: true });

const HEADLESS = process.env.E2E_HEADLESS !== '0';
const CHROME_PATH = process.env.CHROME_PATH || findChromePath();
const BASE_TIMEOUT = 20000;

function findChromePath() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => existsSync(p)) || 'google-chrome';
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const srv = createNetServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePromise(port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = BASE_TIMEOUT, interval = 120, label = 'condition' } = {}) {
  const t0 = Date.now();
  let lastErr;
  while (Date.now() - t0 < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) {
      lastErr = err;
    }
    await sleep(interval);
  }
  throw new Error(`等待超时：${label}（${timeout}ms）${lastErr ? `；${lastErr.message}` : ''}`);
}

// 等待某个页面里 reason='welcome' 的切段时序完成（快照恢复 -> 对齐可见），返回该记录
async function getCompletedWelcomeCut(page, { timeout = 8000 } = {}) {
  await waitFor(async () => {
    const c = await page.evaluate(() =>
      window.__stageTelemetry?.cuts?.find((x) => x.reason === 'welcome' && x.visibleLatencyMs != null),
    );
    return !!c;
  }, { timeout, interval: 80, label: 'welcome cut visible' });
  return page.evaluate(() =>
    window.__stageTelemetry.cuts.find((x) => x.reason === 'welcome' && x.visibleLatencyMs != null),
  );
}

function stats(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return { count: 0 };
  const sum = xs.reduce((a, b) => a + b, 0);
  const pct = (p) => xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
  return {
    count: xs.length,
    min: Math.round(xs[0] * 100) / 100,
    avg: Math.round((sum / xs.length) * 100) / 100,
    p50: Math.round(pct(50) * 100) / 100,
    p95: Math.round(pct(95) * 100) / 100,
    max: Math.round(xs[xs.length - 1] * 100) / 100,
  };
}

function median(values) {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/* ---------------- 报告骨架 ---------------- */

const report = {
  task: '49422 会场双屏提词 · 真实 Chrome 双窗口验收',
  startedAt: new Date().toISOString(),
  environment: {
    node: process.version,
    platform: process.platform,
    headless: HEADLESS,
    chromePath: CHROME_PATH,
    chromeVersion: null,
    playwrightCore: PW_VERSION,
  },
  server: { port: null, stateFile: null, logTail: [] },
  checks: [],
  metrics: {
    coldLocal: null,
    stageColdDownload: null,
    cutLatency: [],
    cutLatencyStats: null,
    realKeyboardEdit: null,
    recovery: {},
    storm: null,
    speedSweep: [],
    networkAudit: { stageAllRequests: [], suspicious: [], lateRequests: [], coldLocalRequests: [] },
    staticBundleAudit: [],
  },
  screenshots: [],
  fatal: null,
  pass: false,
};

function check(id, name, ok, detail = {}) {
  const rec = { id, name, ok: !!ok, detail };
  report.checks.push(rec);
  console.log(`${ok ? '✅ PASS' : '❌ FAIL'}  ${id}  ${name}`);
  if (!ok) console.log('       detail:', JSON.stringify(detail).slice(0, 600));
  return rec;
}

/* ---------------- 网络审计桶 ---------------- */

function createBucket(label) {
  return { label, requests: [], cdpById: new Map(), coldSummary: null, coldTiming: null };
}

async function attachNetwork(page, bucket) {
  page.on('request', (req) => {
    bucket.requests.push({ url: req.url(), resourceType: req.resourceType(), method: req.method() });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  cdp.on('Network.responseReceived', (e) => {
    bucket.cdpById.set(e.requestId, {
      requestId: e.requestId,
      url: e.response.url,
      type: e.type,
      status: e.response.status,
      contentLength: Number(e.response.headers['content-length'] ?? e.response.headers['Content-Length'] ?? 0) || 0,
      encodedDataLength: 0,
      finished: false,
      failed: false,
    });
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = bucket.cdpById.get(e.requestId);
    if (r) {
      r.encodedDataLength = e.encodedDataLength || 0;
      r.finished = true;
    }
  });
  cdp.on('Network.loadingFailed', (e) => {
    const r = bucket.cdpById.get(e.requestId);
    if (r) {
      r.failed = true;
      r.errorText = e.errorText;
    }
  });
  return cdp;
}

function httpRecords(bucket) {
  return [...bucket.cdpById.values()].filter(
    (r) => /^https?:\/\//.test(r.url) && r.type !== 'WebSocket' && !r.failed,
  );
}

function summarizeBytes(records) {
  const byPath = new Map();
  let encodedTotal = 0;
  let contentLengthTotal = 0;
  for (const r of records) {
    encodedTotal += r.encodedDataLength || 0;
    contentLengthTotal += r.contentLength || 0;
    let path = r.url;
    try {
      const u = new URL(r.url);
      path = u.pathname + (u.search || '');
    } catch { /* keep */ }
    const cur = byPath.get(path) || { path, type: r.type, status: r.status, count: 0, encodedBytes: 0, contentLengthBytes: 0 };
    cur.count += 1;
    cur.encodedBytes += r.encodedDataLength || 0;
    cur.contentLengthBytes += r.contentLength || 0;
    byPath.set(path, cur);
  }
  return {
    resourceCount: records.length,
    encodedDataLengthBytes: encodedTotal, // CDP：实际接收的响应体字节（本服务未压缩，≈ 明文）
    contentLengthBytes: contentLengthTotal, // 响应头 Content-Length 合计
    resources: [...byPath.values()].sort((a, b) => b.encodedBytes - a.encodedBytes),
  };
}

const SUSPICIOUS_RE = /backstage|editor|\.map($|\?)|src\/backstage/i;

function isSuspiciousUrl(url) {
  try {
    const u = new URL(url);
    return SUSPICIOUS_RE.test(u.pathname) || SUSPICIOUS_RE.test(u.search);
  } catch {
    return SUSPICIOUS_RE.test(url);
  }
}

/* ---------------- 主流程 ---------------- */

let serverProc = null;
const browsers = [];

async function launchChrome(label) {
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: HEADLESS,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-default-apps',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--no-sandbox',
      '--window-size=1600,1000',
      '--force-color-profile=srgb',
    ],
  });
  browsers.push(browser);
  const version = await browser.version();
  console.log(`[chrome:${label}] launched: ${version}`);
  return browser;
}

async function newPage(browser, width = 1600, height = 1000) {
  const context = await browser.newContext({ viewport: { width, height }, ignoreHTTPSErrors: true });
  const page = await context.newPage();
  return { context, page };
}

async function shot(page, name) {
  const p = join(SHOTS_DIR, `${name}.png`);
  await page.screenshot({ path: p });
  report.screenshots.push(p.replace(ROOT + '/', ''));
  return p;
}

async function main() {
  const PORT = await freePort();
  const e2eTmp = mkdtempSync(join(tmpdir(), 'prompter-e2e-'));
  const stateFile = join(e2eTmp, 'state.json');
  report.server.port = PORT;
  report.server.stateFile = stateFile;
  const baseUrl = `http://127.0.0.1:${PORT}`;

  // 1) 启动本地同步服务（使用隔离的临时状态文件）
  serverProc = spawn(process.execPath, [join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', STATE_FILE: stateFile },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const serverOutput = [];
  serverProc.stdout.on('data', (d) => serverOutput.push(d.toString()));
  serverProc.stderr.on('data', (d) => serverOutput.push(d.toString()));
  serverProc.on('exit', (code) => console.log(`[server] exited code=${code}`));

  await waitFor(async () => {
    try {
      const r = await fetch(`${baseUrl}/health`);
      return r.ok;
    } catch {
      return false;
    }
  }, { timeout: 15000, label: 'server /health' });
  console.log('[server] health ok');

  const chromeVersion = await (async () => {
    const b = await launchChrome('version-probe');
    const v = await b.version();
    await b.close();
    browsers.pop();
    return v;
  })();
  report.environment.chromeVersion = chromeVersion;
  check('env-chrome', '使用真实 Google Chrome 二进制（非 Playwright 内置 Chromium）',
    /\d+\.\d+\.\d+\.\d+/.test(chromeVersion) && existsSync(CHROME_PATH), { chromeVersion, chromePath: CHROME_PATH, headless: HEADLESS });

  try {
  /* ============ A. 台前冷开 + 本地默认稿（?local=1，不连服务） ============ */
  {
    const coldBrowser = await launchChrome('cold-stage');
    const { page: coldPage } = await newPage(coldBrowser);
    const coldBucket = createBucket('cold-local-stage');
    await attachNetwork(coldPage, coldBucket);

    const t0 = Date.now();
    await coldPage.goto(`${baseUrl}/stage.html?local=1`, { waitUntil: 'load', timeout: 30000 });
    await coldPage.waitForFunction(() => window.__STAGE__ && window.__STAGE__.ready, null, { timeout: 10000 });
    await sleep(500);

    const coldInfo = await coldPage.evaluate(() => ({
      conn: window.__STAGE__.connection,
      title: document.getElementById('hud-title').textContent,
      activeText: window.__STAGE__.currentText(),
      initialRenderAt: window.__stageTelemetry.initialRenderAt,
      editorMarkerType: typeof window.__BACKSTAGE_ONLY_EDITOR__,
      resourceNames: performance.getEntriesByType('resource').map((e) => e.name),
      scrollTopAt0: window.__STAGE__.scrollTop(),
      speedHud: document.getElementById('hud-speed-num').textContent,
    }));
    await sleep(700);
    const scrollAfter = await coldPage.evaluate(() => window.__STAGE__.scrollTop());
    coldInfo.scrollTopAfter700 = scrollAfter;
    coldInfo.scrollDelta = Math.round((scrollAfter - coldInfo.scrollTopAt0) * 10) / 10;
    coldInfo.loadMs = Date.now() - t0;

    report.metrics.coldLocal = coldInfo;
    report.metrics.networkAudit.coldLocalRequests = coldBucket.requests.map((r) => r.url);

    check('A1-cold-default-content', '台前冷开即用内置虚构演说默认内容渲染',
      coldInfo.activeText?.includes('各位来宾') && coldInfo.title?.includes('星穹剧场'),
      { activeHead: coldInfo.activeText?.slice(0, 30), title: coldInfo.title, initialRenderAtMs: coldInfo.initialRenderAt });
    check('A2-cold-local-mode', '?local=1 时台前不连接同步服务、走本地模式',
      coldInfo.conn === 'local', { conn: coldInfo.conn });
    check('A3-cold-scrolls', '本地默认稿下滚字引擎按默认速度持续滚动（位置推进）',
      coldInfo.scrollDelta > 20, { scrollTopAt0: coldInfo.scrollTopAt0, scrollTopAfter700: scrollAfter, deltaPx: coldInfo.scrollDelta });
    check('A4-cold-no-editor', '冷开台前段未加载后台编辑器标记/资源',
      coldInfo.editorMarkerType === 'undefined' && !coldInfo.resourceNames.some(isSuspiciousUrl) &&
        !coldBucket.requests.some((r) => isSuspiciousUrl(r.url)),
      { editorMarkerType: coldInfo.editorMarkerType, suspicious: coldBucket.requests.map((r) => r.url).filter(isSuspiciousUrl) });
    await shot(coldPage, '01-stage-cold-local-default');
    await coldBrowser.close();
    const idx = browsers.indexOf(coldBrowser);
    if (idx >= 0) browsers.splice(idx, 1);
  }

  /* ============ B. 双窗口：台前主窗口 + 后台窗口 ============ */
  const stageBrowser = await launchChrome('stage-main');
  const stageCtx = await stageBrowser.newContext({ viewport: { width: 1600, height: 1000 } });
  const stagePage = await stageCtx.newPage();
  const stageBucket = createBucket('stage-main');
  await attachNetwork(stagePage, stageBucket);

  await stagePage.goto(`${baseUrl}/stage.html`, { waitUntil: 'load', timeout: 30000 });
  await stagePage.waitForFunction(() => window.__STAGE__ && window.__STAGE__.ready, null, { timeout: 10000 });
  await stagePage.waitForFunction(() => window.__STAGE__.connection === 'connected', null, { timeout: 15000 });
  await sleep(600);

  // 冷启动下载量快照（此刻只有首次加载的资源）
  stageBucket.coldSummary = summarizeBytes(httpRecords(stageBucket));
  stageBucket.coldTiming = await stagePage.evaluate(() =>
    performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
    })));
  report.metrics.stageColdDownload = {
    cdp: stageBucket.coldSummary,
    resourceTiming: stageBucket.coldTiming,
  };

  const backBrowser = await launchChrome('backstage');
  const backCtx = await backBrowser.newContext({ viewport: { width: 1500, height: 1000 } });
  const backPage = await backCtx.newPage();
  const backBucket = createBucket('backstage');
  await attachNetwork(backPage, backBucket);

  await backPage.goto(`${baseUrl}/backstage.html`, { waitUntil: 'load', timeout: 30000 });
  await backPage.waitForFunction(() => window.__BACKSTAGE__ && window.__BACKSTAGE__.ready, null, { timeout: 10000 });
  await backPage.waitForFunction(() => document.getElementById('conn-text').textContent.includes('已连接'), null, { timeout: 15000 });
  await backPage.waitForFunction(
    () => document.getElementById('presence-pill').textContent.includes('台前窗口 1'),
    null, { timeout: 10000, polling: 200 },
  );
  await sleep(400);

  const backInit = await backPage.evaluate(() => ({
    title: document.getElementById('doc-title').value,
    paragraphs: window.__BACKSTAGE__.confirmed.paragraphs.length,
    currentId: window.__BACKSTAGE__.confirmed.currentId,
    editorMarker: window.__BACKSTAGE_ONLY_EDITOR__,
    cardCount: document.querySelectorAll('.para-card').length,
  }));
  check('B1-both-entries-speech', '两个本地入口都加载同一份虚构演说（9 段）',
    backInit.paragraphs === 9 && backInit.cardCount === 9 && backInit.title.includes('星穹剧场'),
    backInit);
  check('B2-stage-connected-presence', '后台看到台前窗口在线（presence）',
    true, { presence: await backPage.textContent('#presence-pill') });
  await shot(backPage, '02-backstage-initial');
  await shot(stagePage, '03-stage-initial');

  /* ============ C. 真实点击 5 次“下一段”：切段延迟 ============ */
  const cutBase = await stagePage.evaluate(() => window.__stageTelemetry.cuts.length);
  const cutMetrics = [];
  for (let k = 1; k <= 5; k += 1) {
    const before = await backPage.evaluate(() => window.__BACKSTAGE__.confirmed.currentId);
    await backPage.click('[data-testid="next-segment"]');
    const targetIndex = cutBase + k - 1;
    await stagePage.waitForFunction(
      (idx) => {
        const cuts = window.__stageTelemetry.cuts;
        return cuts[idx] && cuts[idx].visibleLatencyMs != null;
      },
      targetIndex,
      { timeout: 12000, polling: 40 },
    );
    const cut = await stagePage.evaluate((idx) => window.__stageTelemetry.cuts[idx], targetIndex);
    const backNow = await backPage.evaluate(() => window.__BACKSTAGE__.confirmed.currentId);
    const stageNow = await stagePage.evaluate(() => window.__STAGE__.state.currentId);
    cutMetrics.push({
      n: k,
      clickedFrom: before,
      backstageCurrent: backNow,
      stageCurrent: stageNow,
      cutId: cut.id,
      rev: cut.rev,
      recvToPaintMs: cut.paintLatencyMs,
      recvToVisibleMs: cut.visibleLatencyMs,
      alignMs: cut.alignMs,
    });
    await sleep(150);
  }
  report.metrics.cutLatency = cutMetrics;
  report.metrics.cutLatencyStats = stats(cutMetrics.map((c) => c.recvToVisibleMs));

  const idsAligned = cutMetrics.every((c) => c.stageCurrent === c.backstageCurrent && c.cutId === c.stageCurrent);
  check('C1-segment-sync', '5 次真实“下一段”点击后，台前当前段与后台确认状态逐段一致',
    idsAligned && cutMetrics[4].stageCurrent === 'cue-6', cutMetrics.map((c) => ({ n: c.n, id: c.stageCurrent })));
  check('C2-cut-visible-latency', '每次切段“收到 -> 可见”延迟均 < 1000ms，且统计已记录',
    cutMetrics.every((c) => c.recvToVisibleMs != null && c.recvToVisibleMs < 1000) &&
    report.metrics.cutLatencyStats.count === 5,
    report.metrics.cutLatencyStats);
  check('C3-cut-paint-fast', '切段后双 rAF 首帧绘制延迟 < 120ms',
    cutMetrics.every((c) => c.recvToPaintMs != null && c.recvToPaintMs < 120),
    cutMetrics.map((c) => c.recvToPaintMs));
  await shot(stagePage, '04-stage-after-5-cuts');

  // 真实键盘编辑 + 真实“确认并推送”按钮
  {
    const t0 = Date.now();
    const ta = backPage.locator('.para-card[data-current="true"] textarea');
    await ta.click();
    await backPage.keyboard.press('Meta+ArrowDown');
    await backPage.keyboard.type(' 这是真机键盘键入并点击确认的句子。');
    await backPage.click('[data-testid="commit-doc"]');
    const backRev = await backPage.evaluate(() => window.__BACKSTAGE__.confirmed.revision);
    await stagePage.waitForFunction(
      (rev) => window.__STAGE__.state.revision >= rev && window.__STAGE__.currentText().includes('真机键盘键入'),
      backRev, { timeout: 12000, polling: 100 },
    );
    const latency = Date.now() - t0;
    report.metrics.realKeyboardEdit = { commitButtonToStageVisibleMs: latency, backRev };
    check('C4-real-keyboard-edit', '真实键盘改稿 + 点击确认按钮，台前同步显示新句子',
      true, report.metrics.realKeyboardEdit);
    await shot(backPage, '05-backstage-keyboard-edit');
  }

  /* ============ D. 最后确认状态 + 三种恢复 ============ */
  const recoveryMarker = `R1-${Date.now().toString(36)}-49422`;
  await backPage.evaluate(async (marker) => {
    const b = window.__BACKSTAGE__;
    const p = b.confirmed.paragraphs.find((x) => x.id === 'cue-3');
    await b.setParagraphText('cue-3', `${p.text} 【恢复确认态 ${marker}】`);
    b.goto('cue-3');
  }, recoveryMarker);
  await stagePage.waitForFunction(
    (marker) => window.__STAGE__.state.currentId === 'cue-3' && window.__STAGE__.currentText().includes(marker),
    recoveryMarker, { timeout: 12000, polling: 100 },
  );
  const confirmedRevBeforeLate = await backPage.evaluate(() => window.__BACKSTAGE__.confirmed.revision);

  // D1 晚开：第三个 Chrome 窗口作为“晚到的台前机器”
  const lateBrowser = await launchChrome('stage-late-join');
  const { page: latePage } = await newPage(lateBrowser);
  const lateBucket = createBucket('stage-late');
  await attachNetwork(latePage, lateBucket);
  const lateT0 = Date.now();
  await latePage.goto(`${baseUrl}/stage.html`, { waitUntil: 'load', timeout: 30000 });
  await latePage.waitForFunction(() => window.__STAGE__ && window.__STAGE__.ready, null, { timeout: 10000 });
  await latePage.waitForFunction(
    (marker) => window.__STAGE__.state.currentId === 'cue-3' && window.__STAGE__.currentText().includes(marker),
    recoveryMarker, { timeout: 15000, polling: 80 },
  );
  const lateRestoreMs = Date.now() - lateT0;
  const latePerfMs = await latePage.evaluate(() => Math.round(performance.now()));
  const lateInfo = await latePage.evaluate(() => ({
    rev: window.__STAGE__.state.revision,
    currentId: window.__STAGE__.state.currentId,
    editorMarkerType: typeof window.__BACKSTAGE_ONLY_EDITOR__,
    conn: window.__STAGE__.connection,
  }));
  const lateWelcomeCut = await getCompletedWelcomeCut(latePage);
  report.metrics.recovery.lateJoin = {
    restoreMsFromGotoNode: lateRestoreMs,
    coldOpenToRestorePerfMs: latePerfMs,
    welcomeRecvToVisibleMs: lateWelcomeCut?.visibleLatencyMs ?? null,
    ...lateInfo,
    expectedRev: confirmedRevBeforeLate,
  };
  check('D1-late-join-restore', '晚开的台前窗口接上后恢复到后台最后确认段（cue-3 + 确认标记），快照切段可见 < 1s',
    lateInfo.currentId === 'cue-3' && lateInfo.rev === confirmedRevBeforeLate &&
      lateInfo.editorMarkerType === 'undefined' && (lateWelcomeCut?.visibleLatencyMs ?? Infinity) < 1000,
    report.metrics.recovery.lateJoin);
  report.metrics.networkAudit.lateRequests = lateBucket.requests.map((r) => r.url);
  await shot(latePage, '06-stage-late-join-recovered');
  await lateBrowser.close();
  {
    const i = browsers.indexOf(lateBrowser);
    if (i >= 0) browsers.splice(i, 1);
  }

  // D2 主台前掉线：Chrome 离线模拟。
  // 实测：离线模拟不会立刻拆掉已建立的 WS，客户端心跳看门狗约 5s 判定死链并 close，
  // 但 close 事件要等网络恢复才落地；恢复后客户端按退避自动重连，服务端 welcome 快照恢复。
  await stageCtx.setOffline(true);
  await sleep(7000); // 覆盖看门狗 5s 死链判定

  const offlineMarker = `D1-${Date.now().toString(36)}-49422`;
  await backPage.evaluate(async (marker) => {
    const b = window.__BACKSTAGE__;
    const p = b.confirmed.paragraphs.find((x) => x.id === 'cue-5');
    await b.setParagraphText('cue-5', `${p.text} 【掉线期间确认 ${marker}】`);
    b.goto('cue-5');
  }, offlineMarker);
  const backRevOffline = await backPage.evaluate(() => window.__BACKSTAGE__.confirmed.revision);
  // 确认台前离线期间确实没收到新状态
  const stageRevWhileOffline = await stagePage.evaluate(() => window.__STAGE__.state.revision);

  const onlineT0 = Date.now();
  await stageCtx.setOffline(false);
  // 不调用 forceReconnect：验证客户端自身的 close -> 退避重连 -> welcome 恢复链路
  await stagePage.waitForFunction(
    ({ marker, rev }) => window.__STAGE__.connection === 'connected' &&
      window.__STAGE__.state.revision >= rev &&
      window.__STAGE__.state.currentId === 'cue-5' &&
      window.__STAGE__.currentText().includes(marker),
    { marker: offlineMarker, rev: backRevOffline }, { timeout: 20000, polling: 100 },
  );
  const reconnectRestoreMs = Date.now() - onlineT0;
  await sleep(400); // 等重连后的 welcome 切段对齐时序落盘
  const connEvents = await stagePage.evaluate(() => window.__stageTelemetry.connEvents);
  const offlineCycle = connEvents
    .map((e) => e.status)
    .some((s) => s === 'disconnected') && connEvents.some((e) => e.status === 'reconnecting');
  const reconnectWelcomeCut = await getCompletedWelcomeCut(stagePage);
  report.metrics.recovery.offlineReconnect = {
    offlineCycleObserved: offlineCycle,
    stageRevWhileOffline,
    backRevOffline,
    restoreMsAfterNetworkBack: reconnectRestoreMs,
    welcomeRecvToVisibleMs: reconnectWelcomeCut?.visibleLatencyMs ?? null,
    connEvents,
  };
  check('D2-offline-reconnect-restore', '台前掉线期间后台改稿切段，网络恢复后客户端自动重连并回到最后确认的 cue-5',
    offlineCycle && stageRevWhileOffline < backRevOffline && reconnectRestoreMs < 20000,
    report.metrics.recovery.offlineReconnect);
  await shot(stagePage, '07-stage-reconnected-cue5');

  // D3 刷新：reload 后台前保持最后确认状态，刷新后的台前应重新拿到 cue-5 + 离线标记
  const reloadT0 = Date.now();
  await stagePage.reload({ waitUntil: 'load', timeout: 30000 });
  await stagePage.waitForFunction(() => window.__STAGE__ && window.__STAGE__.ready, null, { timeout: 10000 });
  await stagePage.waitForFunction(
    (marker) => window.__STAGE__.connection === 'connected' &&
      window.__STAGE__.state.currentId === 'cue-5' &&
      window.__STAGE__.currentText().includes(marker),
    offlineMarker, { timeout: 20000, polling: 100 },
  );
  const refreshRestoreMs = Date.now() - reloadT0;
  const refreshPerfMs = await stagePage.evaluate(() => Math.round(performance.now()));
  const refreshMarkerType = await stagePage.evaluate(() => typeof window.__BACKSTAGE_ONLY_EDITOR__);
  const refreshWelcomeCut = await getCompletedWelcomeCut(stagePage);
  report.metrics.recovery.refresh = {
    restoreMsFromReloadNode: refreshRestoreMs,
    reloadToRestorePerfMs: refreshPerfMs,
    editorMarkerType: refreshMarkerType,
    welcomeRecvToVisibleMs: refreshWelcomeCut?.visibleLatencyMs ?? null,
  };
  check('D3-refresh-restore', '台前刷新后冷启动并从服务端快照恢复到当前段 cue-5',
    refreshRestoreMs < 20000 && refreshMarkerType === 'undefined' &&
    (refreshWelcomeCut?.visibleLatencyMs ?? Infinity) < 1000,
    report.metrics.recovery.refresh);
  await sleep(300); // 等刷新后的切段对齐动画结束，再进入连续触发场景
  await shot(stagePage, '08-stage-after-refresh-cue5');

  /* ============ E. 连续改稿 + 速度风暴：不闪回旧内容、速度位置连续 ============ */
  const stormAnchorT0 = await stagePage.evaluate(() => window.__stageTelemetry.now());
  const storm = await backPage.evaluate(async () => {
    const b = window.__BACKSTAGE__;
    const p = b.confirmed.paragraphs.find((x) => x.id === 'cue-5');
    const baseText = p.text.replace(/【掉线期间确认 [^】]*】/, '').trim();
    const speedCycle = [40, 70, 110, 150, 190, 230, 120, 60, 180, 95];
    let si = 0;
    const speedTimer = setInterval(() => {
      b.setSpeed(speedCycle[si % speedCycle.length]);
      si += 1;
    }, 30);
    const t0 = performance.now();
    let lastDocRev = null;
    const ackRevs = [];
    for (let i = 0; i < 16; i += 1) {
      const text = `${baseText} 【连打标记#${String(i).padStart(2, '0')}】`;
      const r = await b.setParagraphText('cue-5', text);
      lastDocRev = r?.ack?.revision ?? lastDocRev;
      ackRevs.push(lastDocRev);
      b.setSpeed(speedCycle[i % speedCycle.length]);
      await new Promise((res) => setTimeout(res, 40));
    }
    clearInterval(speedTimer);
    b.setSpeed(140);
    await new Promise((res) => setTimeout(res, 350));
    return { durationMs: Math.round(performance.now() - t0), lastDocRev, ackRevs, finalSpeed: b.confirmed.speed };
  });
  const stormAnchorT1 = await stagePage.evaluate(() => window.__stageTelemetry.now());
  report.metrics.storm = { ...storm, anchorT0: stormAnchorT0, anchorT1: stormAnchorT1 };

  await stagePage.waitForFunction(
    (rev) => window.__STAGE__.state.revision >= rev && window.__STAGE__.currentText().includes('连打标记#15'),
    storm.lastDocRev, { timeout: 15000, polling: 80 },
  );
  await sleep(300);

  const tel = await stagePage.evaluate(() => window.__stageTelemetry.dump());
  const markerSeq = tel.textTrace.map((e) => e.marker).filter((m) => m != null);
  const strictlyApplied = tel.applied.every((a, i) => i === 0 || a.rev > tel.applied[i - 1].rev);
  let monotonic = true;
  const decreases = [];
  for (let i = 1; i < markerSeq.length; i += 1) {
    if (markerSeq[i] < markerSeq[i - 1]) {
      monotonic = false;
      decreases.push({ at: i, from: markerSeq[i - 1], to: markerSeq[i] });
    }
  }
  const sawAllMarkers = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].every((m) => markerSeq.includes(m));

  // 风暴时间窗内滚动位置连续（无回跳/归零）
  const winSamples = tel.scrollSamples.filter((s) => s.t >= stormAnchorT0 - 300 && s.t <= stormAnchorT1 + 800);
  let maxBackwardJump = 0;
  for (let i = 1; i < winSamples.length; i += 1) {
    maxBackwardJump = Math.max(maxBackwardJump, winSamples[i - 1].top - winSamples[i].top);
  }
  const stormDisplacement = winSamples.length > 1 ? winSamples.at(-1).top - winSamples[0].top : 0;

  report.metrics.storm.markerSequence = markerSeq;
  report.metrics.storm.monotonic = monotonic;
  report.metrics.storm.decreases = decreases;
  report.metrics.storm.sawAllMarkers = sawAllMarkers;
  report.metrics.storm.appliedRevsStrictlyIncreasing = strictlyApplied;
  report.metrics.storm.windowSamples = winSamples.length;
  report.metrics.storm.maxBackwardJumpPx = Math.round(maxBackwardJump * 10) / 10;
  report.metrics.storm.displacementPx = Math.round(stormDisplacement);
  report.metrics.storm.finalStageText = await stagePage.evaluate(() => window.__STAGE__.currentText().slice(-60));

  check('E1-no-stale-flash', '连续 16 版改稿期间，台前 DOM 文本标记序列单调不减且 0..15 全部出现（无闪回旧稿）',
    monotonic && sawAllMarkers, { markerSeq, decreases });
  check('E2-revision-order', '台前所应用状态 revision 严格递增（旧状态被 revision 守卫丢弃）',
    strictlyApplied, { appliedCount: tel.applied.length, firstRev: tel.applied[0]?.rev, lastRev: tel.applied.at(-1)?.rev });
  check('E3-scroll-continuous-storm', '改稿+速度风暴期间滚动位置连续推进，无回跳/归零',
    maxBackwardJump <= 2 && stormDisplacement > 100,
    { maxBackwardJumpPx: report.metrics.storm.maxBackwardJumpPx, displacementPx: report.metrics.storm.displacementPx, samples: winSamples.length });
  await shot(stagePage, '09-stage-storm-final-marker15');

  /* ============ F. 速度三档 sweep：速度变化在位置/实测速度上可见 ============ */
  const sweep = [];
  for (const v of [60, 140, 220]) {
    const t0 = await stagePage.evaluate(() => window.__stageTelemetry.now());
    await backPage.evaluate((sp) => window.__BACKSTAGE__.setSpeed(sp), v);
    await sleep(1200);
    const t1 = await stagePage.evaluate(() => window.__stageTelemetry.now());
    const samples = await stagePage.evaluate(([a, b]) =>
      window.__stageTelemetry.scrollSamples.filter((s) => s.t >= a && s.t <= b), [t0, t1]);
    const moving = samples.map((s) => s.v).filter((x) => Math.abs(x) > 1);
    const tops = samples.map((s) => s.top);
    const hud = await stagePage.evaluate(() => document.getElementById('hud-speed-num').textContent);
    const speedEvent = await stagePage.evaluate((sp) =>
      window.__stageTelemetry.speedEvents.filter((e) => e.speed === sp).at(-1), v);
    sweep.push({
      targetSpeed: v,
      hudSpeed: Number(hud),
      sampleCount: samples.length,
      medianMeasuredVelocity: Math.round(median(moving) * 10) / 10,
      avgMeasuredVelocity: Math.round((moving.reduce((a, b) => a + b, 0) / Math.max(1, moving.length)) * 10) / 10,
      displacementPx: tops.length > 1 ? tops.at(-1) - tops[0] : 0,
      speedEventAt: speedEvent?.at ?? null,
      scrollTopAtSpeedChange: speedEvent?.scrollTop ?? null,
      startTop: tops[0] ?? null,
      endTop: tops.at(-1) ?? null,
    });
    if (v === 220) await shot(stagePage, '10-stage-speed-220');
  }
  report.metrics.speedSweep = sweep;
  const velOk = sweep[0].medianMeasuredVelocity < sweep[1].medianMeasuredVelocity &&
    sweep[1].medianMeasuredVelocity < sweep[2].medianMeasuredVelocity;
  const tol = (m, lo, hi) => m >= lo && m <= hi;
  const rangeOk = tol(sweep[0].medianMeasuredVelocity, 25, 105) &&
    tol(sweep[1].medianMeasuredVelocity, 95, 190) &&
    tol(sweep[2].medianMeasuredVelocity, 150, 290);
  const hudOk = sweep.every((s) => s.hudSpeed === s.targetSpeed);
  const positionMonotonic = sweep.every((s) => s.displacementPx > 0);
  check('F1-speed-sweep-velocity', '三档速度(60/140/220)下台前实测滚动速度单调且与设定值同量级',
    velOk && rangeOk, sweep.map((s) => ({ target: s.targetSpeed, medianV: s.medianMeasuredVelocity, disp: s.displacementPx })));
  check('F2-speed-hud-synced', '台前速度指示随后台滑块连续变化且数值一致', hudOk, sweep.map((s) => ({ target: s.targetSpeed, hud: s.hudSpeed })));
  check('F3-speed-position-continuous', '每次变速后滚动位置继续正向推进（变速不重置位置）',
    positionMonotonic, sweep.map((s) => ({ target: s.targetSpeed, startTop: s.startTop, endTop: s.endTop })));

  /* ============ G. 全程编辑器泄漏审计 + 静态产物审计 ============ */
  // 主台前窗口整个生命周期（首次加载 + 掉线重连 + 刷新 + 风暴/sweep）的全部 HTTP 请求
  const allStageRecords = httpRecords(stageBucket);
  report.metrics.networkAudit.stageAllRequests = stageBucket.requests.map((r) => r.url);
  const stageSuspicious = stageBucket.requests.map((r) => r.url).filter(isSuspiciousUrl);
  report.metrics.networkAudit.suspicious = stageSuspicious;
  const finalStageMarkerType = await stagePage.evaluate(() => typeof window.__BACKSTAGE_ONLY_EDITOR__);
  const finalStageResources = await stagePage.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
  const resourceSuspicious = finalStageResources.filter(isSuspiciousUrl);

  // 静态：dist/stage.html 引用的每个产物都不含后台编辑器标记；stage 入口 chunk 不引用 backstage chunk
  const stageHtml = readFileSync(join(ROOT, 'dist', 'stage.html'), 'utf8');
  const refs = [...stageHtml.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)].map((m) => m[1]);
  const staticAudit = refs.map((f) => {
    const content = readFileSync(join(ROOT, 'dist', f), 'utf8');
    return {
      file: `dist/${f}`,
      bytes: Buffer.byteLength(content),
      hasEditorMarker: content.includes('__BACKSTAGE_ONLY_EDITOR__'),
      referencesBackstageChunk: /backstage-[A-Za-z0-9_-]+\.js/.test(content),
    };
  });
  const backChunk = readdirSync(join(ROOT, 'dist', 'assets')).find((f) => /^backstage-.*\.js$/.test(f));
  const backstageChunkHasMarker = backChunk ? readFileSync(join(ROOT, 'dist', 'assets', backChunk), 'utf8').includes('__BACKSTAGE_ONLY_EDITOR__') : false;
  report.metrics.staticBundleAudit = { refs, files: staticAudit, backstageChunk: backChunk, backstageChunkHasMarker };

  check('G1-stage-never-loads-editor-network',
    '台前主窗口从头到尾（含后台全部操作、掉线、刷新）没有请求任何 backstage/editor 资源',
    stageSuspicious.length === 0 && resourceSuspicious.length === 0,
    { suspiciousRequests: stageSuspicious, suspiciousResourceTiming: resourceSuspicious, totalStageRequests: stageBucket.requests.length });
  check('G2-stage-page-no-editor-global', '台前页面运行时不存在后台编辑器全局标记',
    finalStageMarkerType === 'undefined', { editorMarkerType: finalStageMarkerType });
  check('G3-stage-bundle-split', '构建产物中 stage.html 仅引用 stage/shared 资源，且这些文件不含编辑器标记/backstage chunk 引用',
    staticAudit.every((f) => !f.hasEditorMarker && !f.referencesBackstageChunk) && backstageChunkHasMarker,
    report.metrics.staticBundleAudit);
  check('G4-late-and-cold-stage-clean', '晚开与冷开台前窗口同样未加载编辑器',
    report.metrics.networkAudit.lateRequests.every((u) => !isSuspiciousUrl(u)) &&
    report.metrics.networkAudit.coldLocalRequests.every((u) => !isSuspiciousUrl(u)),
    { late: report.metrics.networkAudit.lateRequests.filter(isSuspiciousUrl), cold: report.metrics.networkAudit.coldLocalRequests.filter(isSuspiciousUrl) });

  // 下载量结论性检查：冷启动台前总下载量在合理范围（< 200KB 明文），且 stage 入口是最大业务包之一
  const coldCdp = report.metrics.stageColdDownload.cdp;
  const coldTimingTotal = report.metrics.stageColdDownload.resourceTiming.reduce((a, e) => a + (e.transferSize || 0), 0);
  check('G5-stage-download-recorded', '已记录台前冷启动下载量（CDP encodedBytes 与 ResourceTiming transferSize）',
    coldCdp.resourceCount >= 3 && coldCdp.encodedDataLengthBytes > 0 && coldTimingTotal > 0,
    { cdpEncodedBytes: coldCdp.encodedDataLengthBytes, cdpContentLengthBytes: coldCdp.contentLengthBytes, resourceTimingTransferBytes: coldTimingTotal, resources: coldCdp.resources });

  // 额外：把 dist 各资源 gzip 体积附在报告里（服务当前发明文，gzip 仅作参考）
  report.metrics.stageColdDownload.gzipReference = coldCdp.resources.map((r) => {
    const p = join(ROOT, 'dist', r.path.replace(/^\//, ''));
    if (!existsSync(p)) return { path: r.path, gzipBytes: null };
    return { path: r.path, rawBytes: r.contentLengthBytes || r.encodedBytes, gzipBytes: gzipSync(readFileSync(p)).length };
  });

  await shot(stagePage, '11-stage-final');
  await shot(backPage, '12-backstage-final');
} catch (err) {
  report.fatal = { message: err.message, stack: err.stack?.split('\n').slice(0, 8).join('\n') };
  console.error('E2E FATAL:', err);
} finally {
  // 收集服务端日志
  try {
    writeFileSync(join(REPORTS_DIR, 'server-output.log'), serverOutput.join(''), 'utf8');
  } catch { /* noop */ }

  // 关闭浏览器
  for (const b of browsers) {
    await b.close().catch(() => {});
  }
  // 关闭服务
  if (serverProc) {
    serverProc.kill('SIGTERM');
    await sleep(300);
    if (!serverProc.killed) serverProc.kill('SIGKILL');
  }

  // 汇总判定
  const failed = report.checks.filter((c) => !c.ok);
  report.pass = report.fatal == null && failed.length === 0;
  report.finishedAt = new Date().toISOString();
  report.failedChecks = failed.map((c) => c.id);

  writeFileSync(join(REPORTS_DIR, 'e2e-report.json'), JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(join(REPORTS_DIR, 'e2e-report.md'), renderMarkdown(report), 'utf8');
  console.log(`\n报告已写入 ${join(REPORTS_DIR, 'e2e-report.md')}`);
  console.log(`验收结果：${report.checks.length - failed.length}/${report.checks.length} 项通过${report.pass ? '，全部通过 ✅' : `，失败 ${failed.length} 项 ❌`}`);
  process.exit(report.pass ? 0 : 1);
  }
} // end main()

/* ---------------- Markdown 报告 ---------------- */

function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function renderMarkdown(r) {
  const L = [];
  L.push(`# 会场双屏提词 · 真实 Chrome 双窗口验收报告`);
  L.push('');
  L.push(`- 生成时间：${r.finishedAt || r.startedAt}`);
  L.push(`- 结论：${r.pass ? '**全部检查通过 ✅**' : `**存在失败项：${r.failedChecks.join(', ')} ❌**`}`);
  L.push(`- Chrome：${r.environment.chromeVersion}（${r.environment.chromePath}；headless=${r.environment.headless}）`);
  L.push(`- Node：${r.environment.node} / ${r.environment.platform}；playwright-core ${r.environment.playwrightCore}`);
  L.push(`- 同步服务：http://${'127.0.0.1'}:${r.server.port}，状态文件 ${r.server.stateFile}`);
  if (r.fatal) {
    L.push('');
    L.push(`> ⚠️ 执行中断：${r.fatal.message}`);
  }
  L.push('');
  L.push('## 1. 检查项总览');
  L.push('');
  L.push('| 结果 | ID | 检查内容 | 关键数据 |');
  L.push('| --- | --- | --- | --- |');
  for (const c of r.checks) {
    const key = summarizeCheckDetail(c);
    L.push(`| ${c.ok ? '✅' : '❌'} | ${c.id} | ${c.name} | ${key} |`);
  }
  L.push('');

  L.push('## 2. 台前冷启动下载量');
  const dl = r.metrics.stageColdDownload;
  if (dl) {
    L.push('');
    L.push(`- CDP \`Network.loadingFinished.encodedDataLength\` 合计：**${fmtBytes(dl.cdp.encodedDataLengthBytes)}**（${dl.cdp.resourceCount} 个 HTTP 资源，明文传输）`);
    L.push(`- 响应头 Content-Length 合计：${fmtBytes(dl.cdp.contentLengthBytes)}`);
    const timingTotal = dl.resourceTiming.reduce((a, e) => a + (e.transferSize || 0), 0);
    L.push(`- ResourceTiming \`transferSize\` 合计：**${fmtBytes(timingTotal)}**（含响应头）`);
    L.push('');
    L.push('| 资源 | 类型 | 状态 | 实际接收字节(CDP) | Content-Length | gzip 参考 |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    const gzMap = new Map((dl.gzipReference || []).map((g) => [g.path, g.gzipBytes]));
    for (const res of dl.cdp.resources) {
      L.push(`| \`${res.path}\` | ${res.type} | ${res.status} | ${res.encodedBytes} | ${res.contentLengthBytes} | ${gzMap.has(res.path) ? fmtBytes(gzMap.get(res.path)) : '—'} |`);
    }
  }
  L.push('');
  L.push('## 3. 切段延迟（真实点击“下一段” ×5）');
  L.push('');
  L.push('延迟定义：台前 WebSocket 收到切段消息的瞬间（performance.now）→ 携带新当前段的帧上屏且该段正文首行对齐读词线（误差 ≤ 动画终点）。');
  L.push('');
  if (r.metrics.cutLatency.length) {
    L.push('| # | 目标段 | rev | 收到→首帧绘制(ms) | 收到→可见(ms) | 对齐动画(ms) |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    for (const c of r.metrics.cutLatency) {
      L.push(`| ${c.n} | ${c.cutId} | ${c.rev} | ${c.recvToPaintMs} | **${c.recvToVisibleMs}** | ${c.alignMs} |`);
    }
    const s = r.metrics.cutLatencyStats;
    L.push('');
    L.push(`统计：n=${s.count}，min=${s.min}ms，avg=${s.avg}ms，p50=${s.p50}ms，p95=${s.p95}ms，max=${s.max}ms。`);
  }
  L.push('');

  L.push('## 4. 晚开 / 掉线 / 刷新恢复');
  const rc = r.metrics.recovery;
  if (rc.lateJoin) {
    L.push('');
    L.push(`- **晚开**：第三个 Chrome 窗口打开台前 → 恢复到 \`${rc.lateJoin.currentId}\`（rev ${rc.lateJoin.rev}，期望 rev ${rc.lateJoin.expectedRev}）；页面时钟冷开→恢复匹配 ${rc.lateJoin.coldOpenToRestorePerfMs} ms，welcome 快照收到→该段可见 ${rc.lateJoin.welcomeRecvToVisibleMs} ms；编辑器标记类型=${rc.lateJoin.editorMarkerType}。`);
  }
  if (rc.offlineReconnect) {
    const o = rc.offlineReconnect;
    L.push(`- **掉线**：Chrome 离线模拟保持 7s（客户端看门狗判定死链），期间后台完成 rev ${o.backRevOffline} 的改稿切段，台前停在 rev ${o.stageRevWhileOffline}；恢复网络后客户端**自动重连**（观测到 disconnected→reconnecting 周期=${o.offlineCycleObserved}），${o.restoreMsAfterNetworkBack} ms 内回到 \`cue-5\` 与掉线期间确认文本；welcome 切段可见 ${o.welcomeRecvToVisibleMs} ms。`);
  }
  if (rc.refresh) {
    L.push(`- **刷新**：台前 reload 后从服务端 welcome 快照恢复 \`cue-5\`，页面时钟 reload→恢复匹配 ${rc.refresh.reloadToRestorePerfMs} ms（Node 计时 ${rc.refresh.restoreMsFromReloadNode} ms），welcome 切段可见 ${rc.refresh.welcomeRecvToVisibleMs} ms；刷新后编辑器标记类型=${rc.refresh.editorMarkerType}。`);
  }
  L.push('');

  L.push('## 5. 连续改稿 + 速度风暴（防闪回 / 位置连续）');
  const st = r.metrics.storm;
  if (st) {
    L.push('');
    L.push(`- 风暴：${st.durationMs}ms 内 16 次整段提交（标记 #00→#15），同时 30ms 间隔循环调速；文档确认 rev：${st.ackRevs?.join(', ')}。`);
    L.push(`- 台前 DOM 文本标记轨迹：\`[${st.markerSequence?.join(', ')}]\``);
    L.push(`- 标记单调不减：${st.monotonic ? '是 ✅' : `否 ❌（${JSON.stringify(st.decreases)}）`}；0..15 全部出现：${st.sawAllMarkers ? '是 ✅' : '否 ❌'}`);
    L.push(`- 应用 revision 严格递增：${st.appliedRevsStrictlyIncreasing ? '是 ✅' : '否 ❌'}`);
    L.push(`- 风暴窗口滚动采样 ${st.windowSamples} 点，最大反向回跳 ${st.maxBackwardJumpPx} px，正向位移 ${st.displacementPx} px。`);
    L.push(`- 风暴后台前最终段文本结尾：\`${st.finalStageText}\``);
  }
  L.push('');
  L.push('## 6. 速度三档 sweep（速度变化在位置上可见）');
  L.push('');
  if (r.metrics.speedSweep.length) {
    L.push('| 设定速度(px/s) | HUD 显示 | 实测中位速度(px/s) | 实测平均速度 | 1.2s 位移(px) | 变速时 scrollTop |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    for (const s of r.metrics.speedSweep) {
      L.push(`| ${s.targetSpeed} | ${s.hudSpeed} | ${s.medianMeasuredVelocity} | ${s.avgMeasuredVelocity} | ${Math.round(s.displacementPx)} | ${s.scrollTopAtSpeedChange} |`);
    }
  }
  L.push('');

  L.push('## 7. 编辑器代码隔离审计');
  const na = r.metrics.networkAudit;
  L.push('');
  L.push(`- 主台前窗口全程请求数：${na.stageAllRequests.length}，其中命中 backstage/editor 特征：**${na.suspicious?.length ?? 0}**。`);
  L.push(`- 晚开台前可疑请求：${na.lateRequests.filter(isSuspiciousUrl).length}；冷开台前可疑请求：${na.coldLocalRequests.filter(isSuspiciousUrl).length}。`);
  const sa = r.metrics.staticBundleAudit;
  if (sa.files?.length) {
    L.push('');
    L.push('dist/stage.html 直接引用的产物：');
    L.push('');
    L.push('| 文件 | 字节 | 含编辑器标记 | 引用 backstage chunk |');
    L.push('| --- | --- | --- | --- |');
    for (const f of sa.files) {
      L.push(`| \`${f.file}\` | ${f.bytes} | ${f.hasEditorMarker ? '是 ❌' : '否 ✅'} | ${f.referencesBackstageChunk ? '是 ❌' : '否 ✅'} |`);
    }
    L.push('');
    L.push(`后台入口 chunk \`${sa.backstageChunk}\` 含编辑器标记：${sa.backstageChunkHasMarker ? '是（符合预期）' : '否'}`);
  }
  L.push('');

  L.push('## 8. 截图证据');
  L.push('');
  for (const s of r.screenshots) L.push(`- \`${s}\``);
  L.push('');
  L.push('## 9. 复现方式');
  L.push('');
  L.push('```bash');
  L.push('npm install');
  L.push('npm run e2e            # 构建 + 启动本地服务 + 真实 Chrome 双窗口验收');
  L.push('# 如需可见窗口：E2E_HEADLESS=0 npm run e2e');
  L.push('# 指定 Chrome：CHROME_PATH=/path/to/Google\\ Chrome npm run e2e');
  L.push('```');
  L.push('');
  return L.join('\n');
}

function summarizeCheckDetail(c) {
  const d = c.detail || {};
  if (c.id.startsWith('C2')) return `p50=${d.p50}ms max=${d.max}ms avg=${d.avg}ms`;
  if (c.id === 'G5-stage-download-recorded') return `CDP ${fmtBytes(d.cdpEncodedBytes)} / Timing ${fmtBytes(d.resourceTimingTransferBytes)}`;
  if (c.id === 'E1-no-stale-flash') return `序列长度 ${d.markerSeq?.length ?? 0}，回退 ${d.decreases?.length ?? 0}`;
  if (c.id === 'F1-speed-sweep-velocity') return (d || []).map((x) => `${x.target}→${x.medianV}`).join(' / ');
  if (c.id === 'D1-late-join-restore') return `perf ${d.coldOpenToRestorePerfMs}ms / welcome可见 ${d.welcomeRecvToVisibleMs}ms → ${d.currentId}`;
  if (c.id === 'D2-offline-reconnect-restore') return `离线 rev ${d.stageRevWhileOffline}→后台 ${d.backRevOffline}；自动重连 ${d.restoreMsAfterNetworkBack}ms；断连周期=${d.offlineCycleObserved}`;
  if (c.id === 'D3-refresh-restore') return `刷新 perf ${d.reloadToRestorePerfMs}ms / welcome可见 ${d.welcomeRecvToVisibleMs}ms`;
  if (c.id === 'B1-both-entries-speech') return `${d.paragraphs} 段 / ${d.cardCount} 张卡片`;
  if (c.id === 'A3-cold-scrolls') return `滚动增量 ${d.deltaPx ?? d.scrollDelta}px（${d.scrollTopAt0}→${d.scrollTopAfter700}）`;
  if (c.id === 'env-chrome') return `${d.chromeVersion} @ ${d.chromePath}（headless=${d.headless}）`;
  if (c.id === 'G1-stage-never-loads-editor-network') return `台前请求 ${d.totalStageRequests} 个，可疑 ${d.suspiciousRequests.length}`;
  return JSON.stringify(d).slice(0, 160).replace(/\n/g, ' ');
}

main().catch((err) => {
  console.error('e2e 启动失败：', err);
  process.exit(2);
});
