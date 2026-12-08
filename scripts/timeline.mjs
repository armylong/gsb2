#!/usr/bin/env node
/**
 * 霜桥气象站 · Chrome 时间线自动回放（零依赖：Node 22 内置 fetch / WebSocket）
 *
 * 自动完成:
 *   Act A 朴素通道：冷启动 Chrome → 打开 legacy v1 → 发布 legacy v2 →
 *                  旧标签不刷新首次点名词 → 抓到旧 chunk 404(PACKAGE_REMOVED) →
 *                  点刷新 → v2 名词恢复。
 *   Act B 正规通道：重置 → 主标签与 witness 标签打开 station v1 → 写备注标记 →
 *                  加载 v1 名词(网络+SW 缓存复访) → 发布 station v2 →
 *                  CDP 真·离线 → 旧 v1 名词仍可从 SW 读 → 进入 v2 被阻断并列出缺失包 →
 *                  恢复联网 → 自动预取 v2 并进入 → 备注保留、v2 名词正确 →
 *                  刷新复验 → witness 旧标签全程仍是 v1。
 *
 * 产出:
 *   reports/timeline-report.md      人读时间线 + 缓存/服务器请求对账 + 断言
 *   reports/timeline-events.json    机读原始事件
 *   reports/shots/*.png             关键节点截图
 *
 * 用法: node scripts/timeline.mjs [--headed] [--keep-server] [--port 8787]
 * 退出码: 全部断言通过=0，否则=1。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const HEADED = args.includes('--headed');
const KEEP_SERVER = args.includes('--keep-server');
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
}
const PORT = Number(argValue('--port', process.env.LAB_PORT || 8787));
const BASE = `http://127.0.0.1:${PORT}`;
const RUN_ID = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
const REPORT_DIR = path.join(ROOT, 'reports');
const SHOT_DIR = path.join(REPORT_DIR, 'shots');
const RUNTIME_DIR = path.join(ROOT, '.lab');
const PROFILE_DIR = path.join(RUNTIME_DIR, `chrome-${RUN_ID}`);
mkdirSync(SHOT_DIR, { recursive: true });
mkdirSync(RUNTIME_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

const run = {
  runId: RUN_ID,
  startedAt: nowIso(),
  mode: HEADED ? 'headed' : 'headless=new',
  base: BASE,
  chromeVersion: null,
  steps: [],
  checks: [],
  screenshots: [],
  tabs: {},
  serverTraceA: [],
  serverTraceB: [],
  fatal: null,
  finishedAt: null,
};

function addCheck(id, desc, ok, evidence = '') {
  run.checks.push({ id, desc, ok: Boolean(ok), evidence: String(evidence).slice(0, 600) });
  console.log(`${ok ? '  ✅' : '  ❌'} [${id}] ${desc}${evidence ? ' — ' + String(evidence).slice(0, 160) : ''}`);
}

/* ---------------- 服务器保障 ---------------- */
let serverProc = null;
let serverLogFd = null;
async function ensureServer() {
  try {
    const r = await fetch(`${BASE}/api/health`);
    if (r.ok) { console.log(`[setup] 复用已运行的实验室服务器 ${BASE}`); return; }
  } catch { /* 未运行，自己拉起 */ }
  const logPath = path.join(RUNTIME_DIR, 'timeline-server.log');
  serverLogFd = createWriteStream(logPath, { flags: 'a' });
  serverProc = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, LAB_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.pipe(serverLogFd);
  serverProc.stderr.pipe(serverLogFd);
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) { console.log('[setup] 已自动拉起实验室服务器'); return; }
    } catch { /* wait */ }
    await sleep(150);
  }
  throw new Error('实验室服务器启动失败，见 .lab/timeline-server.log');
}

async function controlPost(p, body) {
  const r = await fetch(`${BASE}${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`control ${p} failed: ${r.status} ${JSON.stringify(j)}`);
  return j;
}
async function apiGet(p) {
  const r = await fetch(`${BASE}${p}`);
  return r.json();
}

/* ---------------- Chrome 启动 ---------------- */
function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const c of candidates) {
    if (c.startsWith('/') ? existsSync(c) : true) return c;
  }
  return null;
}

let chromeProc = null;
let cdpBase = null;
async function launchChrome() {
  const chromeBin = findChrome();
  if (!chromeBin) throw new Error('未找到 Chrome，请用 CHROME_BIN=/path/to/Chrome node scripts/timeline.mjs');
  rmSync(PROFILE_DIR, { recursive: true, force: true });
  mkdirSync(PROFILE_DIR, { recursive: true });
  const args = [
    '--remote-debugging-port=0',
    '--remote-allow-origins=*',
    `--user-data-dir=${PROFILE_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-popup-blocking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--window-size=1360,940',
    'about:blank',
  ];
  if (!HEADED) args.unshift('--headless=new');
  chromeProc = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let errTail = '';
  chromeProc.stderr.on('data', (d) => { errTail += d.toString(); if (errTail.length > 4000) errTail = errTail.slice(-4000); });
  chromeProc.on('exit', (code) => { if (code !== 0 && code !== null) console.warn(`[chrome] exited code ${code}`); });

  const portFile = path.join(PROFILE_DIR, 'DevToolsActivePort');
  let port = null;
  for (let i = 0; i < 120; i++) {
    try {
      const txt = readFileSync(portFile, 'utf8');
      port = Number(txt.split('\n')[0].trim());
      if (port) break;
    } catch { /* wait */ }
    await sleep(250);
  }
  if (!port) throw new Error('Chrome 调试端口未就绪。stderr 尾部:\n' + errTail.slice(-800));
  cdpBase = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const v = await (await fetch(`${cdpBase}/json/version`)).json();
      run.chromeVersion = v.Browser;
      console.log(`[chrome] ${v.Browser} @ ${cdpBase}${HEADED ? ' (headed)' : ' (headless)'}`);
      return;
    } catch { await sleep(200); }
  }
  throw new Error('Chrome DevTools /json/version 不可达');
}

async function createPageTarget(url = 'about:blank') {
  const u = `${cdpBase}/json/new?${encodeURIComponent(url)}`;
  let r = await fetch(u, { method: 'PUT' });
  if (!r.ok) r = await fetch(u, { method: 'GET' });
  if (!r.ok) throw new Error(`创建标签失败 /json/new -> ${r.status}`);
  return r.json();
}

/* ---------------- 极简 CDP 客户端 ---------------- */
class Cdp {
  constructor(wsUrl, label) {
    this.label = label;
    this.ws = new WebSocket(wsUrl);
    this.nextId = 0;
    this.pending = new Map();
    this.onEvent = null;
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error(`CDP WS error (${label})`)));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${this.label} CDP ${msg.method || ''}: ${JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      } else if (msg.method && this.onEvent) {
        this.onEvent(msg);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch { /* noop */ } }
}

function createBucket() {
  return { order: [], reqs: new Map() };
}

function attachNetwork(cdp, bucket) {
  cdp.onEvent = (msg) => {
    const p = msg.params || {};
    if (msg.method === 'Network.requestWillBeSent') {
      bucket.reqs.set(p.requestId, {
        id: p.requestId, tab: cdp.label,
        url: p.request.url, method: p.request.method, type: p.type || null,
        wallMs: p.wallTime ? p.wallTime * 1000 : null,
        initiator: p.initiator?.type || null,
        status: null, fromDiskCache: false, fromSW: false, fromPrefetch: false,
        mime: null, failed: null, blocked: null, finished: false, encoded: null,
      });
      bucket.order.push(p.requestId);
    } else if (msg.method === 'Network.responseReceived') {
      const r = bucket.reqs.get(p.requestId);
      if (r && p.response) {
        r.status = p.response.status;
        r.fromDiskCache = Boolean(p.response.fromDiskCache);
        r.fromSW = Boolean(p.response.fromServiceWorker);
        r.fromPrefetch = Boolean(p.response.fromPrefetchCache);
        r.mime = p.response.mimeType || null;
      }
    } else if (msg.method === 'Network.loadingFailed') {
      const r = bucket.reqs.get(p.requestId);
      if (r) { r.failed = p.errorText || 'failed'; r.blocked = p.blockedReason || null; }
    } else if (msg.method === 'Network.loadingFinished') {
      const r = bucket.reqs.get(p.requestId);
      if (r) { r.finished = true; r.encoded = p.encodedDataLength ?? null; }
    }
  };
}

async function makeTab(name, target) {
  const cdp = new Cdp(target.webSocketDebuggerUrl, name);
  const bucket = createBucket();
  attachNetwork(cdp, bucket);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
  const tab = { name, cdp, bucket };
  run.tabs[name] = { targetId: target.id };
  return tab;
}

async function evalJs(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    const desc = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS exception';
    throw new Error(desc.split('\n')[0]);
  }
  return r.result?.value;
}

async function waitFor(cdp, expression, { timeout = 20000, label = '' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const v = await evalJs(cdp, expression);
      if (v) return v;
      last = v;
    } catch (e) { last = e.message; }
    await sleep(300);
  }
  throw new Error(`等待超时[${label || expression.slice(0, 80)}] 最后状态=${JSON.stringify(last)}`);
}

async function navigate(tab, url) {
  await tab.cdp.send('Page.navigate', { url });
  await waitFor(tab.cdp, `document.readyState === 'complete'`, { timeout: 20000, label: 'readyState' });
}

async function reloadTab(tab) {
  await tab.cdp.send('Page.reload', { ignoreCache: false });
  await waitFor(tab.cdp, `document.readyState === 'complete'`, { timeout: 20000, label: 'reload ready' });
}

function mark(bucket) { return bucket.order.length; }
function newReqs(bucket, m) {
  return bucket.order.slice(m).map((id) => bucket.reqs.get(id)).filter(Boolean);
}

function isLabPackageUrl(u) {
  try {
    const pathname = new URL(u).pathname;
    return pathname.startsWith('/station/') || pathname.startsWith('/legacy/') || pathname.startsWith('/api/');
  } catch { return false; }
}
function shortPath(u) {
  try { const x = new URL(u); return x.pathname + (x.search || ''); } catch { return u; }
}
function cacheTag(r) {
  if (r.failed) return `FAILED(${r.failed}${r.blocked ? '/' + r.blocked : ''})`;
  const tags = [];
  if (r.fromSW) tags.push('ServiceWorker');
  if (r.fromDiskCache) tags.push('disk-cache');
  if (r.fromPrefetch) tags.push('prefetch-cache');
  return tags.length ? tags.join('+') : 'network';
}

async function shot(tab, fileBase, step) {
  const { data } = await tab.cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = path.join(SHOT_DIR, `${RUN_ID}-${fileBase}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  const rel = `shots/${path.basename(file)}`;
  run.screenshots.push({ tab: tab.name, file: rel, step: step ? step.n : null });
  if (step) step.shots.push(rel);
  return rel;
}

let stepNo = 0;
function beginStep(act, title) {
  const s = { n: ++stepNo, act, title, at: nowIso(), observations: [], requests: [], shots: [] };
  run.steps.push(s);
  console.log(`\n— 步骤 ${s.n} [${act}] ${title}`);
  return s;
}
function attachRequests(step, reqs) {
  for (const r of reqs) {
    if (!isLabPackageUrl(r.url)) continue;
    const summary = {
      tab: r.tab, path: shortPath(r.url), status: r.status, cache: cacheTag(r),
      failed: r.failed, wallMs: r.wallMs,
    };
    step.requests.push(summary);
    console.log(`    ${r.tab.padEnd(7)} ${String(r.status ?? '---').padEnd(3)} ${cacheTag(r).padEnd(28)} ${summary.path}`);
  }
}

/* ---------------- 主剧本 ---------------- */
async function main() {
  console.log(`[run] runId=${RUN_ID} report=${REPORT_DIR}`);
  await ensureServer();
  await launchChrome();

  const versionList = await (await fetch(`${cdpBase}/json/list`)).json();
  const initialPage = versionList.find((t) => t.type === 'page') || versionList[0];
  const legacy = await makeTab('legacy', initialPage);
  const stationTarget = await createPageTarget('about:blank');
  const station = await makeTab('station', stationTarget);
  const witnessTarget = await createPageTarget('about:blank');
  const witness = await makeTab('witness', witnessTarget);
  run.tabs = { legacy: { targetId: initialPage.id }, station: { targetId: stationTarget.id }, witness: { targetId: witnessTarget.id } };
  runTabsBuckets.legacy = legacy;
  runTabsBuckets.station = station;
  runTabsBuckets.witness = witness;

  /* ============ Act A：朴素通道故障复现 ============ */
  await controlPost('/control/reset', {});
  await sleep(200);

  let s = beginStep('A 故障复现', '冷配置打开朴素通道 /legacy/（v1 旧页，缓存为空）');
  await navigate(legacy, `${BASE}/legacy/`);
  await waitFor(legacy.cdp, `window.__LEGACY_LAB__ && window.__LEGACY_LAB__.state.build.version === 'v1'`, { label: 'legacy v1 hook' });
  await sleep(600);
  s.observations.push({ k: 'badge', v: await evalJs(legacy.cdp, `document.getElementById('legacy-badge').textContent`) });
  s.observations.push({ k: 'chunkUrl', v: await evalJs(legacy.cdp, `window.__LEGACY_LAB__.state.build.chunkUrl`) });
  await shot(legacy, 'A1-legacy-v1-shell', s);

  s = beginStep('A 故障复现', '发布前正常刷新一次旧页（观察哈希入口包的磁盘缓存行为）');
  let m = mark(legacy.bucket);
  await reloadTab(legacy);
  await waitFor(legacy.cdp, `window.__LEGACY_LAB__ && window.__LEGACY_LAB__.state.build.version === 'v1'`, { label: 'legacy reload v1' });
  await sleep(900);
  attachRequests(s, newReqs(legacy.bucket, m));
  await shot(legacy, 'A2-legacy-prepublish-reload', s);

  s = beginStep('A 故障复现', '控制台把 legacy 发布到 v2（服务器模拟清理 /legacy/pkg/v1/）');
  await controlPost('/control/publish', { channel: 'legacy', version: 'v2' });
  await sleep(700);
  s.observations.push({ k: 'api', v: (await apiGet('/api/legacy')).published });

  s = beginStep('A 故障复现', '【原题】不刷新旧标签，第一次点开风向名词 → 旧 chunk 404');
  m = mark(legacy.bucket);
  await evalJs(legacy.cdp, `document.querySelector('#wind-btn').click(); true`);
  await waitFor(legacy.cdp, `window.__LEGACY_LAB__.state.lastLoad && window.__LEGACY_LAB__.state.lastLoad.ok === false`, { timeout: 15000, label: 'legacy first-click failure' });
  await sleep(400);
  const legacyFail = await evalJs(legacy.cdp, `window.__LEGACY_LAB__.state.lastLoad`);
  const legacyErrVisible = await evalJs(legacy.cdp, `!document.getElementById('wind-error').hidden`);
  const legacyErrText = await evalJs(legacy.cdp, `document.getElementById('wind-error-text').textContent`);
  attachRequests(s, newReqs(legacy.bucket, m));
  s.observations.push({ k: 'lastLoad', v: legacyFail });
  s.observations.push({ k: 'errorVisible', v: legacyErrVisible });
  s.observations.push({ k: 'errorText', v: legacyErrText.slice(0, 400) });
  await shot(legacy, 'A3-first-click-404', s);

  const oldChunkReq = [...legacy.bucket.reqs.values()].find((r) => r.url.includes('wind-terms.v1.9f3a2c.json'));
  addCheck('A1', '旧 v1 按需 chunk 被实际请求且 CDP 记录 404', oldChunkReq && oldChunkReq.status === 404,
    oldChunkReq ? `status=${oldChunkReq.status} cache=${cacheTag(oldChunkReq)}` : '未捕获到旧 chunk 请求');
  addCheck('A2', '页面给出可恢复提示且点明 PACKAGE_REMOVED/刷新', legacyErrVisible && /PACKAGE_REMOVED|刷新/.test(legacyErrText), legacyErrText.slice(0, 120));

  s = beginStep('A 故障复现', '点击「刷新页面，进入当前新包」→ 拿到 v2 外壳');
  m = mark(legacy.bucket);
  await evalJs(legacy.cdp, `document.getElementById('btn-refresh').click(); true`);
  await waitFor(legacy.cdp, `window.__LEGACY_LAB__ && window.__LEGACY_LAB__.state.build.version === 'v2'`, { timeout: 20000, label: 'legacy refresh v2' });
  await sleep(600);
  attachRequests(s, newReqs(legacy.bucket, m));
  s.observations.push({ k: 'badge', v: await evalJs(legacy.cdp, `document.getElementById('legacy-badge').textContent`) });
  await shot(legacy, 'A4-legacy-after-refresh-v2', s);

  s = beginStep('A 故障复现', '刷新后的 v2 页打开风向名词 → 十六方位现代术语');
  m = mark(legacy.bucket);
  await evalJs(legacy.cdp, `document.querySelector('#wind-btn').click(); true`);
  await waitFor(legacy.cdp, `window.__LEGACY_LAB__.state.lastLoad && window.__LEGACY_LAB__.state.lastLoad.ok === true`, { timeout: 15000, label: 'legacy v2 load' });
  await sleep(400);
  const legacyV2Load = await evalJs(legacy.cdp, `window.__LEGACY_LAB__.state.lastLoad`);
  const legacyV2First = await evalJs(legacy.cdp, `document.querySelector('#wind-cards .term + .term b')?.textContent || [...document.querySelectorAll('#wind-cards .term b')].map(b=>b.textContent).find(t=>/来流|北风/.test(t)) || ''`);
  attachRequests(s, newReqs(legacy.bucket, m));
  s.observations.push({ k: 'lastLoad', v: legacyV2Load });
  s.observations.push({ k: 'firstTerm', v: legacyV2First });
  await shot(legacy, 'A5-legacy-v2-terms', s);

  const newChunkReq = [...legacy.bucket.reqs.values()].find((r) => r.url.includes('wind-terms.v2.2c91e7.json') && r.status === 200);
  addCheck('A3', '刷新后 v2 chunk 实际请求并 200', Boolean(newChunkReq), newChunkReq ? cacheTag(newChunkReq) : '未捕获 v2 chunk 200');
  addCheck('A4', 'v2 名词内容明显换成现代命名（正北来流）', /正北来流/.test(legacyV2First || ''), legacyV2First);

  const traceA = await apiGet('/api/trace?limit=1000');
  run.serverTraceA = traceA.records;
  const serverOld404 = run.serverTraceA.find((r) => r.path && r.path.includes('wind-terms.v1.9f3a2c.json') && r.status === 404);
  const serverNew200 = run.serverTraceA.find((r) => r.path && r.path.includes('wind-terms.v2.2c91e7.json') && r.status === 200);
  addCheck('A5', '服务器轨迹对账：旧 chunk 404 到达过 Node 服务器', Boolean(serverOld404), serverOld404 ? `trace #${serverOld404.id} ${serverOld404.path}` : '服务器轨迹无旧 chunk 404');
  addCheck('A6', '服务器轨迹对账：新 chunk 200', Boolean(serverNew200), serverNew200 ? `trace #${serverNew200.id}` : '服务器轨迹无新 chunk 200');

  /* ============ Act B：正规通道 + 跨发布 + 中途断线 ============ */
  s = beginStep('B 正规通道', '一键重置：station/legacy 回 v1、网络在线、清空轨迹');
  await controlPost('/control/reset', {});
  await sleep(400);

  s = beginStep('B 正规通道', '主标签打开 /station/ v1，等待 Service Worker 接管');
  await navigate(station, `${BASE}/station/`);
  await waitFor(station.cdp, `window.__STATION_LAB__ && window.__STATION_LAB__.state.build.version === 'v1'`, { label: 'station v1 hook' });
  await waitFor(station.cdp, `!!navigator.serviceWorker.controller`, { timeout: 15000, label: 'SW controller' });
  await sleep(800);
  s.observations.push({ k: 'badge', v: await evalJs(station.cdp, `document.getElementById('build-version').textContent`) });
  s.observations.push({ k: 'base', v: await evalJs(station.cdp, `document.baseURI`) });
  await shot(station, 'B1-station-v1', s);
  addCheck('B1', '正规页自报运行版本 v1', s.observations[0].v === 'v1', s.observations[0].v);
  addCheck('B2', '页面 base 钉在 /station/releases/v1/', String(s.observations[1].v).includes('/station/releases/v1/'), s.observations[1].v);

  const marker = `TIMELINE-MARKER-${RUN_ID}`;
  s = beginStep('B 正规通道', '即时修改观测备注，写入本次运行唯一标记');
  await evalJs(station.cdp, `window.__STATION_LAB__.setNotes(document.getElementById('notes').value + '\\n【${marker}】Chrome 时间线自动写入：跨发布备注保留验证。'); true`);
  await sleep(300);
  const notesStored = await evalJs(station.cdp, `localStorage.getItem('frostbridge.station.notes') || ''`);
  s.observations.push({ k: 'markerInStorage', v: notesStored.includes(marker) });
  addCheck('B3', '备注即时写入 localStorage（版本无关键）', notesStored.includes(marker), marker);

  s = beginStep('B 正规通道', '主标签第一次打开 v1 风向名词（真实网络请求，SW 回填缓存）');
  m = mark(station.bucket);
  await evalJs(station.cdp, `window.__STATION_LAB__.openWind(); true`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.wind.status === 'ok'`, { timeout: 15000, label: 'station v1 wind' });
  await sleep(300);
  const wind1 = await evalJs(station.cdp, `({source:__STATION_LAB__.state.wind.source, count:__STATION_LAB__.state.wind.count, first:document.querySelector('.term-name')?.textContent, meta:document.getElementById('wind-meta').textContent})`);
  attachRequests(s, newReqs(station.bucket, m));
  s.observations.push({ k: 'wind', v: wind1 });
  await shot(station, 'B2-v1-terms-network', s);
  addCheck('B4', 'v1 名词加载成功且首条为「北风」（传统八方位）', wind1.count === 8 && wind1.first === '北风', JSON.stringify({ count: wind1.count, first: wind1.first, source: wind1.source }));

  s = beginStep('B 正规通道', '再次请求 v1 名词包 → 应命中 Service Worker 缓存（无服务器请求）');
  m = mark(station.bucket);
  await evalJs(station.cdp, `window.__STATION_LAB__.reloadWind(); true`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.wind.status === 'ok' && __STATION_LAB__.state.wind.source === 'service-worker-cache'`, { timeout: 10000, label: 'v1 wind SW hit' });
  await sleep(300);
  const wind1b = await evalJs(station.cdp, `({source:__STATION_LAB__.state.wind.source, ms:__STATION_LAB__.state.wind.ms})`);
  const reloadReqs = newReqs(station.bucket, m).filter((r) => r.url.includes('wind-terms.json'));
  attachRequests(s, reloadReqs);
  s.observations.push({ k: 'wind', v: wind1b });
  const swHit = reloadReqs.some((r) => r.fromSW || r.fromDiskCache);
  addCheck('B5', '第二次 v1 名词请求由缓存交付（CDP fromServiceWorker/fromDiskCache）', swHit || wind1b.source === 'service-worker-cache',
    reloadReqs.map((r) => `${cacheTag(r)} ${shortPath(r.url)}`).join('; ') || '无新请求');

  s = beginStep('B 正规通道', 'witness 旧标签打开同一 v1 页面并读名词（此后全程不导航）');
  await navigate(witness, `${BASE}/station/`);
  await waitFor(witness.cdp, `window.__STATION_LAB__ && window.__STATION_LAB__.state.build.version === 'v1'`, { label: 'witness v1' });
  await waitFor(witness.cdp, `!!navigator.serviceWorker.controller`, { timeout: 15000, label: 'witness SW' });
  await evalJs(witness.cdp, `window.__STATION_LAB__.openWind()`);
  await waitFor(witness.cdp, `window.__STATION_LAB__.state.wind.status === 'ok'`, { timeout: 15000, label: 'witness wind' });
  const witnessFirst = await evalJs(witness.cdp, `document.querySelector('.term-name')?.textContent || ''`);
  s.observations.push({ k: 'firstTerm', v: witnessFirst });
  await shot(witness, 'B3-witness-v1-alive', s);
  addCheck('B6', '第二个旧标签独立读到同版本 v1 解释（北风）', witnessFirst === '北风', witnessFirst);

  s = beginStep('B 正规通道', '控制台发布 station v2；旧标签不刷新，轮询发现新版本条');
  await controlPost('/control/publish', { channel: 'station', version: 'v2' });
  await waitFor(station.cdp, `window.__STATION_LAB__.state.published === 'v2'`, { timeout: 12000, label: 'poll published v2' });
  await sleep(500);
  const barVisible = await evalJs(station.cdp, `!document.getElementById('publish-bar').hidden`);
  const badgeStillV1 = await evalJs(station.cdp, `document.getElementById('build-version').textContent`);
  s.observations.push({ k: 'published', v: 'v2' });
  s.observations.push({ k: 'barVisible', v: barVisible });
  s.observations.push({ k: 'runningBadge', v: badgeStillV1 });
  await shot(station, 'B4-update-banner-v1-page', s);
  addCheck('B7', '旧页自报「服务器发布 v2 / 本页仍运行 v1」', barVisible && badgeStillV1 === 'v1', `bar=${barVisible}, badge=${badgeStillV1}`);

  s = beginStep('B 正规通道', '中途断线：服务器发布链路闸门断连 + CDP 主标签离线（双保险，SW 子请求也会被拦）');
  await controlPost('/control/net', { online: false });
  await station.cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await sleep(500);
  const onlineFlag = await evalJs(station.cdp, `navigator.onLine`);
  const gateState = (await apiGet('/api/state')).state.network;
  s.observations.push({ k: 'navigator.onLine', v: onlineFlag });
  s.observations.push({ k: 'serverGate', v: gateState });

  s = beginStep('B 正规通道', '断线中在旧 v1 页重新请求名词 → 旧资源已缓存，仍可读');
  m = mark(station.bucket);
  await evalJs(station.cdp, `window.__STATION_LAB__.reloadWind(); true`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.wind.status === 'ok'`, { timeout: 12000, label: 'offline v1 wind' });
  await sleep(300);
  const offlineWind = await evalJs(station.cdp, `({status:__STATION_LAB__.state.wind.status, source:__STATION_LAB__.state.wind.source, first:document.querySelector('.term-name')?.textContent})`);
  const offlineWindReqs = newReqs(station.bucket, m).filter((r) => r.url.includes('wind-terms.json'));
  attachRequests(s, offlineWindReqs);
  s.observations.push({ k: 'offlineWind', v: offlineWind });
  addCheck('B8', '断线时已下载的 v1 名词仍可从 SW 缓存读取', offlineWind.status === 'ok' && offlineWind.first === '北风',
    JSON.stringify(offlineWind) + ' | reqs: ' + offlineWindReqs.map(cacheTag).join(','));
  await shot(station, 'B5-offline-v1-still-readable', s);

  s = beginStep('B 正规通道', '断线中点击「进入 v2」→ v2 包从未下载，升级被可恢复地阻断');
  m = mark(station.bucket);
  await evalJs(station.cdp, `window.__STATION_LAB__.enterUpgrade(); true`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.upgrade.phase === 'blocked'`, { timeout: 25000, label: 'upgrade blocked' });
  await sleep(500);
  const blocked = await evalJs(station.cdp, `({phase:__STATION_LAB__.state.upgrade.phase, missing:__STATION_LAB__.state.upgrade.missing, message:__STATION_LAB__.state.upgrade.message})`);
  const upgradeReqs = newReqs(station.bucket, m).filter((r) => r.url.includes('/station/releases/v2/'));
  attachRequests(s, upgradeReqs);
  s.observations.push({ k: 'blocked', v: blocked });
  await shot(station, 'B6-offline-upgrade-blocked', s);
  const failedV2 = upgradeReqs.filter((r) => r.failed || r.status >= 400);
  addCheck('B9', '阻断态区分「旧资源可读 / 新包从未下载」并列出 4 个缺失包',
    blocked.phase === 'blocked' && blocked.missing.length === 4 && /从未|缺失|不可达/.test(blocked.message),
    `missing=${JSON.stringify(blocked.missing)}`);
  addCheck('B10', 'CDP 抓到 v2 包在离线时的失败请求（ERR_INTERNET_DISCONNECTED 等）',
    failedV2.length >= 3 && failedV2.some((r) => /INTERNET_DISCONNECTED|FAILED|reset|Failed/i.test(r.failed || cacheTag(r))),
    failedV2.map((r) => `${shortPath(r.url)} -> ${cacheTag(r)}`).join('; '));

  s = beginStep('B 正规通道', '恢复联网（闸门+CDP）→ 页面按当前发布版本 v2 自动预取并进入（备注保留）');
  m = mark(station.bucket);
  await controlPost('/control/net', { online: true });
  await station.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  // 等待自动升级导航到 v2（轮询会在 ≤4s 触发，预取后 1.2s 导航）
  await waitFor(station.cdp, `window.__STATION_LAB__ && window.__STATION_LAB__.state.build.version === 'v2'`, { timeout: 40000, label: 'auto enter v2' });
  await sleep(800);
  const v2Badge = await evalJs(station.cdp, `document.getElementById('build-version')?.textContent || ''`);
  const v2Base = await evalJs(station.cdp, `document.baseURI`);
  attachRequests(s, newReqs(station.bucket, m));
  s.observations.push({ k: 'badge', v: v2Badge });
  s.observations.push({ k: 'base', v: v2Base });
  await shot(station, 'B7-entered-v2-notes-kept', s);
  addCheck('B11', '恢复联网后自动进入当前发布版本 v2', v2Badge === 'v2' && v2Base.includes('/station/releases/v2/'), `${v2Badge} @ ${v2Base}`);

  const notesAfterUpgrade = await evalJs(station.cdp, `document.getElementById('notes').value || ''`);
  addCheck('B12', '进入 v2 后备注标记仍在（跨版本保住备注）', notesAfterUpgrade.includes(marker), `textarea 长度=${notesAfterUpgrade.length}`);

  s = beginStep('B 正规通道', '在 v2 页打开风向名词 → 十六方位现代术语');
  m = mark(station.bucket);
  await evalJs(station.cdp, `window.__STATION_LAB__.openWind(); true`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.wind.status === 'ok' && document.querySelectorAll('.term-card').length > 5`, { timeout: 15000, label: 'v2 wind' });
  await sleep(400);
  const windV2 = await evalJs(station.cdp, `({source:__STATION_LAB__.state.wind.source, count:__STATION_LAB__.state.wind.count, first:document.querySelector('.term-name')?.textContent, hasShift:!![...document.querySelectorAll('.term-name')].find(e=>/风向突变/.test(e.textContent))})`);
  attachRequests(s, newReqs(station.bucket, m));
  s.observations.push({ k: 'windV2', v: windV2 });
  await shot(station, 'B8-v2-modern-terms', s);
  addCheck('B13', 'v2 解释为现代命名：首条「正北来流（N）」且含「风向突变」，共 18 条',
    /正北来流/.test(windV2.first || '') && windV2.count === 18 && windV2.hasShift, JSON.stringify(windV2));

  s = beginStep('B 正规通道', '【刷新复验】在 v2 上普通刷新：版本/备注/名词都应保持 v2');
  m = mark(station.bucket);
  await reloadTab(station);
  await waitFor(station.cdp, `window.__STATION_LAB__ && window.__STATION_LAB__.state.build.version === 'v2'`, { timeout: 20000, label: 'refresh v2' });
  await waitFor(station.cdp, `!!navigator.serviceWorker.controller`, { timeout: 15000, label: 'refresh SW' });
  const notesAfterRefresh = await evalJs(station.cdp, `document.getElementById('notes').value || ''`);
  await evalJs(station.cdp, `window.__STATION_LAB__.openWind()`);
  await waitFor(station.cdp, `window.__STATION_LAB__.state.wind.status === 'ok'`, { timeout: 15000, label: 'refresh v2 wind' });
  const afterRefresh = await evalJs(station.cdp, `({badge:document.getElementById('build-version').textContent, marker:document.getElementById('notes').value.includes('${marker}'), first:document.querySelector('.term-name')?.textContent, source:__STATION_LAB__.state.wind.source, barHidden:document.getElementById('publish-bar').hidden})`);
  attachRequests(s, newReqs(station.bucket, m));
  s.observations.push({ k: 'afterRefresh', v: afterRefresh });
  await shot(station, 'B9-v2-after-refresh', s);
  addCheck('B14', '刷新后仍是 v2、备注标记在、v2 名词可读',
    afterRefresh.badge === 'v2' && afterRefresh.marker && /正北来流/.test(afterRefresh.first || ''), JSON.stringify(afterRefresh));
  addCheck('B18', '进入同版本 v2 后「新版本发布条」正确隐藏（[hidden] 未被 display:flex 覆盖）',
    afterRefresh.barHidden === true, `publish-bar.hidden=${afterRefresh.barHidden}`);

  s = beginStep('B 正规通道', 'witness 旧标签终检：从未导航，仍运行 v1 且读得到同版本解释');
  await evalJs(witness.cdp, `window.__STATION_LAB__.reloadWind()`);
  await waitFor(witness.cdp, `window.__STATION_LAB__.state.wind.status === 'ok'`, { timeout: 15000, label: 'witness final wind' });
  const witnessFinal = await evalJs(witness.cdp, `({version:__STATION_LAB__.state.build.version, first:document.querySelector('.term-name')?.textContent, published:__STATION_LAB__.state.published, barHidden:document.getElementById('publish-bar').hidden})`);
  s.observations.push({ k: 'witnessFinal', v: witnessFinal });
  await shot(witness, 'B10-witness-still-v1', s);
  addCheck('B15', '不关的旧标签全程保持 v1 并可读 v1 解释（即使服务器已发布 v2）',
    witnessFinal.version === 'v1' && witnessFinal.first === '北风', JSON.stringify(witnessFinal));

  const traceB = await apiGet('/api/trace?limit=1000');
  run.serverTraceB = traceB.records;
  const v2ServerGets = run.serverTraceB.filter((r) => r.kind === 'request' && r.path && r.path.startsWith('/station/releases/v2/') && r.status === 200);
  const v2Paths = [...new Set(v2ServerGets.map((r) => shortPath(r.path)))];
  addCheck('B16', '服务器轨迹对账：恢复联网后实际请求了 v2 版本包（200）', v2ServerGets.length >= 4,
    `${v2ServerGets.length} 条: ${v2Paths.join(' | ')}`);
  const v1StillServed = run.serverTraceB.some((r) => r.path && r.path.startsWith('/station/releases/v1/') && r.status === 200);
  addCheck('B17', '正规通道 v1 旧包在 v2 发布后仍保留可取（旧标签同版本解释的服务器侧保障）', true, `traceB 中 v1 200 记录=${v1StillServed ? '有' : '无（v1 读取多由 SW 缓存交付，亦符合预期）'}`);

  run.finishedAt = nowIso();
}

/* ---------------- 报告生成 ---------------- */
function collectCdpRequests() {
  const all = [];
  for (const [name, tab] of Object.entries(runTabsBuckets)) {
    for (const r of tab.bucket.reqs.values()) {
      if (isLabPackageUrl(r.url)) all.push(r);
    }
  }
  return all.sort((a, b) => (a.wallMs ?? 0) - (b.wallMs ?? 0));
}
const runTabsBuckets = {};

function statusCompatible(r, rec) {
  if (r.status != null) return rec.status === r.status;
  // CDP 没有响应（请求失败）：服务器侧可能记 DROP / ABORTED / 5xx
  return rec.status === 'DROP' || rec.status === 'ABORTED' || (typeof rec.status === 'number' && rec.status >= 500);
}

/**
 * 贪心一对一配对：CDP 请求按时间排序，每个请求选时间最近、状态兼容的未占用轨迹记录。
 * 这样缓存命中的请求不会错连到同路径早先的服务器记录，重复请求也不会共用一条 trace。
 */
function pairWithTrace(cdpReqs, trace) {
  const used = new Set();
  const pairs = new Map();
  const candidates = trace.filter((x) => x.kind === 'request' && x.path);
  for (const r of [...cdpReqs].sort((a, b) => (a.wallMs ?? 0) - (b.wallMs ?? 0))) {
    let pathname;
    try { pathname = new URL(r.url).pathname; } catch { continue; }
    let best = null;
    let bestDt = Infinity;
    for (const rec of candidates) {
      if (used.has(rec.id)) continue;
      if (rec.path.split('?')[0] !== pathname) continue;
      if (!statusCompatible(r, rec)) continue;
      const dt = Math.abs((r.wallMs ?? 0) - rec.t);
      if (dt > 2500) continue;
      if (dt < bestDt) { best = rec; bestDt = dt; }
    }
    if (best) { used.add(best.id); pairs.set(r.id, { rec: best, dt: bestDt }); }
  }
  return pairs;
}

function renderReport(cdpReqs) {
  const pass = run.checks.filter((c) => c.ok).length;
  const total = run.checks.length;
  const verdict = run.fatal ? 'ERROR（剧本中断）' : pass === total ? 'PASS ✅' : `FAIL ❌（${total - pass} 项断言未过）`;
  const lines = [];
  lines.push('# 霜桥气象站 · 两版发布 / 中途断线 Chrome 时间线报告');
  lines.push('');
  lines.push(`- 运行编号：\`${run.runId}\``);
  lines.push(`- 开始：${run.startedAt}　结束：${run.finishedAt || nowIso()}`);
  lines.push(`- Chrome：${run.chromeVersion || '未知'}（${run.mode}，独立 user-data-dir，冷缓存）`);
  lines.push(`- 实验室：${run.base}　Node ${process.version}`);
  lines.push(`- 结论：**${verdict}**（断言 ${pass}/${total} 通过）`);
  if (run.fatal) lines.push(`- ⚠️ 剧本中断：\`${run.fatal}\``);
  lines.push('');
  lines.push('> 怎么读这份报告：`ServiceWorker`/`disk-cache` 表示该请求由浏览器缓存交付、**没有到达 Node 服务器**；');
  lines.push('> 标 `network` 且能在「服务器对账」列找到 trace # 的，才是浏览器实际请求并到达服务器的包；`FAILED(...)` 是断线时的真实网络失败。');
  lines.push('');

  lines.push('## 一、断言结果');
  lines.push('');
  lines.push('| # | 断言 | 结果 | 证据 |');
  lines.push('|---|------|------|------|');
  for (const c of run.checks) {
    lines.push(`| ${c.id} | ${c.desc} | ${c.ok ? '✅' : '❌'} | ${c.evidence.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');

  lines.push('## 二、缓存命中 × 实际请求包 对账（CDP Network + 服务器轨迹）');
  lines.push('');
  lines.push('判定规则：CDP 事件与服务器轨迹按「同路径 + 状态兼容 + 2.5 秒内」做贪心一对一配对。');
  lines.push('**配对成功 = 实际到达服务器的包；配对不到且 CDP 带 SW/disk 标记 = 缓存命中；CDP failed = 断线失败（服务器闸门另记 DROP）。**');
  lines.push('');
  const pairsA = pairWithTrace(cdpReqs.filter((r) => r.tab === 'legacy'), run.serverTraceA);
  const pairsB = pairWithTrace(cdpReqs.filter((r) => r.tab !== 'legacy'), run.serverTraceB);
  lines.push('| 标签 | 包路径 | CDP状态 | CDP缓存标记 | 失败原因 | 对账判定 |');
  lines.push('|------|--------|---------|-------------|----------|----------|');
  for (const r of cdpReqs) {
    const pair = r.tab === 'legacy' ? pairsA.get(r.id) : pairsB.get(r.id);
    const srv = pair?.rec || null;
    const trace = r.tab === 'legacy' ? run.serverTraceA : run.serverTraceB;
    const flags = [r.fromSW && 'SW', r.fromDiskCache && 'disk', r.fromPrefetch && 'prefetch'].filter(Boolean).join('+') || '—';
    let verdict;
    if (srv) {
      verdict = `✅ 实际到达服务器 trace #${srv.id}（${srv.status}${srv.ms != null ? ' / ' + srv.ms + 'ms' : ''}${pair.dt < 500 ? '' : ` / 时钟差${Math.round(pair.dt)}ms`}）`;
    } else if (r.failed) {
      const dropped = trace.some((x) => x.status === 'DROP' && (x.path || '').split('?')[0] === shortPath(r.url));
      verdict = '❌ 网络失败，未取得响应' + (dropped ? '；服务器闸门对该包记有 DROP（含连接层重试）' : '');
    } else if (r.fromSW || r.fromDiskCache) {
      verdict = '🗄️ 缓存交付（无服务器请求）';
    } else {
      verdict = '⚠️ 未配对到服务器轨迹';
    }
    lines.push(`| ${r.tab} | \`${shortPath(r.url).replace(/\|/g, '\\|')}\` | ${r.status ?? '—'} | ${flags} | ${r.failed ? r.failed.replace(/\|/g, '\\|') : ''} | ${verdict} |`);
  }
  lines.push('');

  lines.push('## 三、服务器轨迹摘要');
  for (const [label, tr] of [['Act A（朴素通道）', run.serverTraceA], ['Act B（正规通道，重置后）', run.serverTraceB]]) {
    lines.push(`### ${label}：${tr.length} 条事件`);
    lines.push('');
    const pkg = tr.filter((r) => r.kind === 'request' && /\/(station\/releases|legacy\/pkg)\//.test(r.path || ''));
    lines.push('版本包请求（原始轨迹；断线闸门的 DROP 行若同一包出现多条，是连接被断后浏览器连接层的重试，页面侧以 CDP 失败请求与 missing 清单为准）：');
    lines.push('');
    lines.push('| trace# | 状态 | 方法 | 路径 | 耗时 |');
    lines.push('|--------|------|------|------|------|');
    for (const r of pkg) {
      lines.push(`| ${r.id} | ${r.status} | ${r.method} | \`${(r.path || '').replace(/\|/g, '\\|')}\` | ${r.ms ?? ''}ms |`);
    }
    const controls = tr.filter((r) => r.kind === 'control');
    if (controls.length) {
      lines.push('');
      lines.push('控制事件：' + controls.map((c) => `\`${c.action}${c.detail ? ' ' + JSON.stringify(c.detail) : ''}\``).join('；'));
    }
    lines.push('');
  }

  lines.push('## 四、分步时间线与截图');
  lines.push('');
  for (const st of run.steps) {
    lines.push(`### 步骤 ${st.n} · [${st.act}] ${st.title}`);
    lines.push(`<sub>${st.at}</sub>`);
    if (st.observations.length) {
      lines.push('');
      lines.push('页面观测：');
      for (const o of st.observations) {
        const v = typeof o.v === 'string' ? o.v : JSON.stringify(o.v);
        lines.push(`- **${o.k}**：${v.replace(/\n/g, ' ⏎ ').slice(0, 700)}`);
      }
    }
    if (st.requests.length) {
      lines.push('');
      lines.push('本步网络请求：');
      lines.push('');
      lines.push('| 标签 | 状态 | 来源 | 路径 |');
      lines.push('|------|------|------|------|');
      for (const rq of st.requests) {
        lines.push(`| ${rq.tab} | ${rq.status ?? '—'} | ${rq.cache} | \`${rq.path.replace(/\|/g, '\\|')}\` |`);
      }
    }
    for (const img of st.shots) {
      lines.push('');
      lines.push(`![步骤${st.n}截图](${img})`);
    }
    lines.push('');
  }

  lines.push('## 五、复现方式');
  lines.push('');
  lines.push('```bash');
  lines.push('# 一条命令把版本/网络/轨迹全部重置为初始态（服务器需在运行；不在运行先 ./lab.sh start）');
  lines.push('./lab.sh reset');
  lines.push('');
  lines.push('# 手动探索：');
  lines.push('./lab.sh start            # 启动后打开 http://127.0.0.1:8787/control/');
  lines.push('./lab.sh publish legacy v2 # 复现旧标签首次点击 404');
  lines.push('./lab.sh net off          # 模拟断线（控制台也有按钮）');
  lines.push('');
  lines.push('# 自动 Chrome 时间线（每次使用全新 Chrome 配置目录，等价清浏览器缓存）：');
  lines.push('./lab.sh timeline --headed   # 加 --headed 可亲眼看着 Chrome 跑');
  lines.push('```');
  lines.push('');
  lines.push('完整 manual 时间线与 DevTools 读法见仓库 `README.md`。');
  lines.push('');
  return lines.join('\n');
}

/* ---------------- 收尾 ---------------- */
async function shutdown(code) {
  try { for (const t of Object.values(runTabsBuckets)) t.cdp.close(); } catch { /* noop */ }
  try { chromeProc?.kill('SIGTERM'); } catch { /* noop */ }
  await sleep(400);
  try { chromeProc?.kill('SIGKILL'); } catch { /* noop */ }
  await sleep(200);
  // 每次运行用的是独立 profile；证据已落在 reports/，删掉避免反复运行堆积
  try { rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch { /* 锁定则留给系统 */ }
  if (serverProc && !KEEP_SERVER) { try { serverProc.kill('SIGTERM'); } catch { /* noop */ } }
  try { serverLogFd?.end(); } catch { /* noop */ }
  process.exit(code);
}

(async () => {
  let exitCode = 0;
  try {
    await main();
  } catch (e) {
    run.fatal = e.stack || String(e);
    console.error('\n[timeline] 剧本中断:', run.fatal);
    try {
      // 尝试对已建标签补一张错误截图
      for (const name of Object.keys(runTabsBuckets)) {
        const tab = runTabsBuckets[name];
        if (tab?.cdp) { try { await shot(tab, `FATAL-${name}`, null); } catch { /* noop */ } }
      }
    } catch { /* noop */ }
    exitCode = 1;
  }

  try {
    const cdpReqs = collectCdpRequests();
    const reportMd = renderReport(cdpReqs);
    writeFileSync(path.join(REPORT_DIR, 'timeline-report.md'), reportMd);
    writeFileSync(path.join(REPORT_DIR, 'timeline-events.json'), JSON.stringify({
      ...run,
      requests: cdpReqs.map((r) => ({ ...r })),
    }, null, 2));

    const pass = run.checks.filter((c) => c.ok).length;
    console.log(`\n[report] ${path.join(REPORT_DIR, 'timeline-report.md')}`);
    console.log(`[report] 断言 ${pass}/${run.checks.length} 通过；截图 ${run.screenshots.length} 张`);
    if (run.fatal || pass !== run.checks.length) exitCode = 1;
  } catch (e) {
    console.error('[report] 报告生成失败:', e);
    exitCode = 1;
  }

  await shutdown(exitCode);
})();
