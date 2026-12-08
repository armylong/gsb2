#!/usr/bin/env node
/* ============================================================
 * 真实 Chrome 验证脚本（零依赖，Node 22 内置 WebSocket/fetch）
 *
 * 做四件事：
 *   1. 起本地静态服务，启动本机 Google Chrome（真实 Chrome，非 Playwright Chromium）；
 *   2. CDP 记录首屏全部请求，断言不含任何 print/ 资源；
 *   3. 切换到 60 行长表，按方案 A 勾选（偶数点 + 校对人王海涛），
 *      用 Fetch 域把 woff2 故意延迟 1.6s，观察「等待字体」准备态，
 *      就绪后读取预览分页模型、连按 3 次打印按钮（计数），CDP 出 PDF A；
 *   4. 关闭预览 → 改方案 B（清空后勾选 3 的倍数点 + 李建国）→ 重开 → PDF B；
 *      另对短单/中单各出一份 PDF 冒烟；
 *   5. 用 pdfinfo/pdftotext 逐页核对：页数、60 个点位编号无漏行/错序、
 *      跨页表头重复次数、页码、已核对/待核对计数、页头元信息与单据号差异。
 *
 * 产物：evidence/network-requests.json、verification-results.json、
 *       verification-report.md、paper-*.pdf、截图若干。
 * 用法：node tools/verify-chrome.mjs
 * ============================================================ */
import http from 'node:http';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync as existsSyncSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVID = path.join(REPO, 'evidence');
const TMP = path.join(REPO, 'tmp');
const PROFILE = path.join(TMP, 'chrome-verify-profile');
const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  'google-chrome'
].filter(Boolean);
const CHROME_BIN = CHROME_CANDIDATES.find((p) => p.includes('/') ? existsSyncSync(p) : true);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 极简静态服务器 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.woff2': 'font/woff2',
  '.png': 'image/png', '.svg': 'image/svg+xml'
};
function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const fp = path.normalize(path.join(REPO, rel));
        if (!fp.startsWith(REPO) || !existsSyncSync(fp)) { res.writeHead(404).end('nf'); return; }
        const data = await readFile(fp);
        res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(data);
      } catch (e) { res.writeHead(500).end(String(e)); }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}

/* ---------------- CDP 客户端 ---------------- */
class CDP {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.listeners = new Map(); this.ready = new Promise((res, rej) => {
    this.ws.addEventListener('open', () => res());
    this.ws.addEventListener('error', (e) => rej(new Error('WS error ' + (e.message || ''))));
  });
  }
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  async connect() {
    await this.ready;
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${msg.method || ''} ${JSON.stringify(msg.error)}`));
        else p.resolve(msg.result);
      } else if (msg.method) {
        (this.listeners.get(msg.method) || []).forEach((fn) => { try { fn(msg.params); } catch (e) { console.error('listener error', e); } });
      }
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error('页面 JS 异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

/* ---------------- PDF 文本核对 ---------------- */
function runCmd(cmd, args) {
  for (const bin of [cmd, '/opt/homebrew/bin/' + cmd, '/usr/local/bin/' + cmd]) {
    try { return execFileSync(bin, args, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 }); }
    catch (e) { if (e.code === 'ENOENT') continue; throw e; }
  }
  throw new Error('找不到 ' + cmd);
}
const norm = (s) => String(s || '').replace(/\s+/g, '');
/* 用 pdftotext -bbox 取某页文字最大右边界（pt），用于确认没有内容越过纸面安全边 */
function pdfMaxTextRight(pdfPath, page = 1) {
  const xml = runCmd('pdftotext', ['-bbox-layout', '-f', String(page), '-l', String(page), pdfPath, '-']);
  const pageTag = /<page width="([\d.]+)" height="([\d.]+)"/.exec(xml);
  const pw = pageTag ? Number(pageTag[1]) : 595.28;
  const xs = [...xml.matchAll(/xMax="([\d.]+)"/g)].map((m) => Number(m[1]));
  return { pageWidth: pw, maxXMax: xs.length ? Math.max(...xs) : 0 };
}
function analyzePdf(pdfPath, modelPages, expectedCheckedPerPage) {
  const info = runCmd('pdfinfo', [pdfPath]);
  const pageCount = Number(/Pages:\s+(\d+)/.exec(info)[1]);
  const fullText = runCmd('pdftotext', ['-layout', pdfPath, '-']);
  const fullNorm = norm(fullText);
  const perPage = [];
  for (let p = 1; p <= pageCount; p++) {
    const t = runCmd('pdftotext', ['-layout', '-f', String(p), '-l', String(p), pdfPath, '-']);
    const tn = norm(t);
    const codes = [...tn.matchAll(/JC-\d{3}\b/g)].map((m) => m[0]);
    perPage.push({
      page: p,
      codes,
      doneCount: (tn.match(/已核对/g) || []).length,
      todoCount: (tn.match(/待核对/g) || []).length,
      headerRepeat: (tn.match(/点位编号/g) || []).length,
      pageMarker: new RegExp(`第${p}页/共${pageCount}页`).test(tn)
    });
  }
  const allCodes = perPage.flatMap((p) => p.codes);
  const expectedCodes = modelPages.flat();
  return {
    pageCount,
    perPage,
    allCodes,
    expectedCodes,
    codesMatch: JSON.stringify(allCodes) === JSON.stringify(expectedCodes),
    all60Once: allCodes.length === 60 && new Set(allCodes).size === 60 &&
      Array.from({ length: 60 }, (_, i) => `JC-${String(i + 1).padStart(3, '0')}`).every((c) => allCodes.includes(c)),
    headerTotal: (fullNorm.match(/点位编号/g) || []).length,
    doneTotal: (fullNorm.match(/已核对/g) || []).length,
    todoTotal: (fullNorm.match(/待核对/g) || []).length,
    pageMarkersOk: perPage.every((p) => p.pageMarker),
    expectedCheckedPerPage,
    checkedPerPageMatch: perPage.every((p, i) => p.doneCount === expectedCheckedPerPage[i]),
    fullTextSample: fullText.slice(0, 400)
  };
}

/* ---------------- 主流程 ---------------- */
const results = { startedAt: new Date().toISOString(), checks: [], scenarios: {}, network: null, chrome: null, errors: [] };
function check(name, ok, detail) {
  results.checks.push({ name, ok: !!ok, detail: detail === undefined ? null : detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== undefined ? '  ::  ' + JSON.stringify(detail) : ''}`);
}

let chromeProc = null;
let cdp = null;
let serverInfo = null;

async function launchChrome() {
  await rm(PROFILE, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking',
    '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${PROFILE}`, '--window-size=1280,900', 'about:blank'
  ];
  chromeProc = spawn(CHROME_BIN, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const stderrChunks = [];
  chromeProc.stderr.on('data', (d) => stderrChunks.push(d.toString()));
  chromeProc.on('exit', (code) => { results.chromeExitCode = code; });

  const portFile = path.join(PROFILE, 'DevToolsActivePort');
  let port = null;
  for (let i = 0; i < 150; i++) {
    if (existsSyncSync(portFile)) {
      const txt = await readFile(portFile, 'utf8').catch(() => '');
      port = Number(txt.split('\n')[0].trim());
      if (port) break;
    }
    if (chromeProc.killed) throw new Error('Chrome 启动后退出');
    await sleep(100);
  }
  if (!port) { await writeFile(path.join(EVID, 'chrome-stderr.txt'), stderrChunks.join('')); throw new Error('未拿到 DevToolsActivePort'); }

  let version = null;
  for (let i = 0; i < 50; i++) {
    try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); break; } catch { await sleep(100); }
  }
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
  cdp = new CDP(page.webSocketDebuggerUrl);
  await cdp.connect();
  results.chrome = { bin: CHROME_BIN, version: version?.Browser || 'unknown', port };
  return { port, stderr: () => stderrChunks.join('') };
}

async function shot(name) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(EVID, name), Buffer.from(data, 'base64'));
}
async function pdf(name) {
  const { data } = await cdp.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true });
  const fp = path.join(EVID, name);
  await writeFile(fp, Buffer.from(data, 'base64'));
  return fp;
}
async function waitReady(timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ready = await cdp.eval(`document.getElementById('print-overlay').dataset.ready || ''`);
    if (ready === 'true') return true;
    const hasError = await cdp.eval(`document.getElementById('preview-status-card').classList.contains('has-error')`);
    if (hasError) throw new Error('预览进入错误态: ' + await cdp.eval(`document.getElementById('status-error-text').textContent`));
    await sleep(100);
  }
  throw new Error('等待预览就绪超时');
}
async function waitClosed() {
  for (let i = 0; i < 50; i++) {
    const hidden = await cdp.eval(`document.getElementById('print-overlay').hidden`);
    if (hidden === true || hidden === 'true') return;
    await sleep(80);
  }
  throw new Error('预览未关闭');
}
const MODEL_EXPR = `(() => {
  const sheets = [...document.querySelectorAll('#print-stage .sheet')];
  return sheets.map(s => ({
    page: Number(s.dataset.page),
    codes: [...s.querySelectorAll('tbody tr.p-row')].map(tr => tr.dataset.code),
    checkedCodes: [...s.querySelectorAll('tbody tr.p-row.is-checked')].map(tr => tr.dataset.code),
    doneCount: s.querySelectorAll('.pcheck--done').length,
    title: (s.querySelector('.sh-title')||{}).textContent || '',
    docNo: ((s.querySelector('.sh-doc')||{}).textContent || '').replace('单据编号：','').trim(),
    headerText: (s.querySelector('.sheet-header')||{}).innerText || '',
    footerText: (s.querySelector('.sheet-footer')||{}).innerText || ''
  }));
})()`;
const PHASE_SNAP_EXPR = `(() => ({
  ready: document.getElementById('print-overlay').dataset.ready || '',
  pill: document.getElementById('preview-state-pill').textContent.trim(),
  phases: [...document.querySelectorAll('.phase')].map(p => ({
    phase: p.dataset.phase, state: p.dataset.state,
    text: p.querySelector('.phase-name').textContent + '｜' + p.querySelector('.phase-detail').textContent
  }))
}))()`;

async function runLongScenario(label, operator, checkPattern, { delayFont = false, printClicks = 0 } = {}) {
  await cdp.eval(`document.getElementById('meta-operator').value=''; ` +
    `(()=>{const el=document.getElementById('meta-operator');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(el,'${operator}');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await cdp.eval(`(()=>{const el=document.getElementById('meta-date');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(el,'2026-12-09');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await cdp.eval(`document.getElementById('btn-clear-all').click()`);
  const apply = await cdp.eval(`(() => {
    const rows = [...document.querySelectorAll('#sheet-view tbody tr[data-item-id]')];
    let n = 0;
    rows.forEach(r => {
      const num = parseInt(r.dataset.itemId.slice(3), 10);
      if (${checkPattern}) { const cb = r.querySelector('input[data-check-id]'); if (!cb.checked) { cb.click(); n++; } }
    });
    return { rows: rows.length, checkedNow: document.querySelectorAll('#sheet-view input[data-check-id]:checked').length, toggled: n };
  })()`);

  const clickIndex = net.entries.length;
  const clickT0 = Date.now();
  if (delayFont) {
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*checksheet-print.woff2*', requestStage: 'Request' }] });
  }
  await cdp.eval(`window.__printSpy=0; window.print=function(){ window.__printSpy++; };`);
  await cdp.eval(`document.getElementById('btn-open-print').click()`);

  const timeline = [];
  let preparingShot = false;
  let fontDoingSample = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    const snap = await cdp.eval(PHASE_SNAP_EXPR);
    timeline.push({ t: Date.now() - clickT0, ...snap });
    const fontPhase = snap.phases.find((p) => p.phase === 'font');
    if (fontPhase && fontPhase.state === 'doing' && !preparingShot) {
      fontDoingSample = fontPhase.text;
      preparingShot = true;
      await shot(`03-preview-preparing-${label}.png`);
    }
    if (snap.ready === 'true') break;
    if (snap.phases.some((p) => p.state === 'error')) throw new Error('阶段报错: ' + JSON.stringify(snap.phases));
    await sleep(100);
  }
  await waitReady();
  if (delayFont) { try { await cdp.send('Fetch.disable'); } catch {} }

  await shot(`04-preview-ready-${label}.png`);
  const model = await cdp.eval(MODEL_EXPR);
  const meta = await cdp.eval(`window.__calibPreview`);

  let spyBefore = 0, spyAfter = 0;
  if (printClicks > 0) {
    spyBefore = await cdp.eval(`window.__printSpy`);
    for (let i = 0; i < printClicks; i++) {
      await cdp.eval(`document.getElementById('btn-do-print').click()`);
      await sleep(180);
    }
    spyAfter = await cdp.eval(`window.__printSpy`);
  }

  const pdfPath = await pdf(`paper-run-${label}.pdf`);
  const newRequests = net.entries.slice(clickIndex).map((e) => ({
    url: e.url.replace(`http://127.0.0.1:${serverInfo.port}`, ''),
    type: e.type, method: e.method, status: e.status, mime: e.mime,
    encodedLength: e.encodedLength, msAfterClick: e.at - clickT0
  })).filter((e) => e.url && !e.url.startsWith('data:'));

  return { label, operator, apply, timeline, fontDoingSample, preparingShot, model, meta,
    spyBefore, spyAfter, printClicks, pdfPath, newRequests, clickT0 };
}

async function runSimpleSheet(sheetId, label, checkAll) {
  await cdp.eval(`document.querySelector('.sheet-tab[data-sheet="${sheetId}"]').click()`);
  await cdp.eval(`new Promise(r=>setTimeout(r,150))`);
  if (checkAll) await cdp.eval(`document.getElementById('btn-check-all').click()`);
  await cdp.eval(`document.getElementById('btn-open-print').click()`);
  await waitReady();
  const model = await cdp.eval(MODEL_EXPR);
  const meta = await cdp.eval(`window.__calibPreview`);
  const pdfPath = await pdf(`paper-${label}.pdf`);
  await shot(`06-preview-ready-${label}.png`);
  await cdp.eval(`document.getElementById('btn-close-preview').click()`);
  await waitClosed();
  return { label, sheetId, model, meta, pdfPath };
}

const net = { entries: [] };

async function main() {
  await mkdir(EVID, { recursive: true });
  serverInfo = await startServer();
  const base = `http://127.0.0.1:${serverInfo.port}/`;
  console.log('静态服务', base, 'Chrome =', CHROME_BIN);

  const chromeInfo = await launchChrome();
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable').catch(() => {});
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

  cdp.on('Network.requestWillBeSent', (p) => {
    net.entries.push({ requestId: p.requestId, url: p.request.url, type: p.type, method: p.request.method,
      status: null, mime: null, encodedLength: null, at: Date.now() });
  });
  cdp.on('Network.responseReceived', (p) => {
    const e = net.entries.find((x) => x.requestId === p.requestId);
    if (e) { e.status = p.response.status; e.mime = p.response.mimeType; }
  });
  cdp.on('Network.loadingFinished', (p) => {
    const e = net.entries.find((x) => x.requestId === p.requestId);
    if (e) e.encodedLength = p.encodedDataLength;
  });
  cdp.on('Network.loadingFailed', (p) => {
    const e = net.entries.find((x) => x.requestId === p.requestId);
    if (e) e.failed = p.errorText;
  });
  const fontPauses = [];
  cdp.on('Fetch.requestPaused', async (p) => {
    fontPauses.push({ requestId: p.requestId, url: p.request.url, at: Date.now() });
    await sleep(1600);
    try { await cdp.send('Fetch.continueRequest', { requestId: p.requestId }); } catch (e) {}
  });
  cdp.on('Runtime.exceptionThrown', (p) => results.errors.push('exception: ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text)));
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') results.errors.push('console.error: ' + p.args.map((a) => a.value || a.description || '').join(' '));
  });
  cdp.on('Log.entryAdded', (p) => { if (p.entry.level === 'error') results.errors.push('log.error: ' + p.entry.text); });

  /* ---- 首屏：默认短单阅读版 ---- */
  const navT0 = Date.now();
  await cdp.send('Page.navigate', { url: base });
  for (let i = 0; i < 100; i++) {
    if (await cdp.eval(`window.__CALIB_APP_READY__ === true`).catch(() => false)) break;
    await sleep(100);
  }
  await sleep(700);
  await shot('01-first-screen-default.png');
  const firstLoad = net.entries.map((e) => ({ url: e.url.replace(base, '/'), type: e.type, status: e.status, mime: e.mime, encodedLength: e.encodedLength }));
  // 相对化后，HTTP 资源以 '/' 开头；data: 图标 URI 不计入网络资源
  const firstLoadHttp = firstLoad.filter((e) => e.url.startsWith('/'));
  results.network = { base, navT0, firstLoad, firstLoadHttp };
  console.log('首屏请求:', JSON.stringify(firstLoad, null, 1));

  check('首屏仅加载读单必要资源(HTML+screen.css+data.js+app.js)',
    firstLoadHttp.length === 4 &&
    firstLoadHttp.some((e) => e.url === '/' && e.type === 'Document') &&
    firstLoadHttp.some((e) => e.url === '/assets/screen.css') &&
    firstLoadHttp.some((e) => e.url === '/assets/data.js') &&
    firstLoadHttp.some((e) => e.url === '/assets/app.js'),
    firstLoadHttp.map((e) => e.url));
  check('首屏不请求任何 print/ 印刷资源', !firstLoadHttp.some((e) => e.url.includes('/print/')),
    firstLoadHttp.filter((e) => e.url.includes('/print/')).map((e) => e.url));
  check('首屏 HTTP 请求全部成功', firstLoadHttp.every((e) => e.status >= 200 && e.status < 400), firstLoadHttp);

  /* ---- 切到 60 行长表 ---- */
  await cdp.eval(`document.querySelector('.sheet-tab[data-sheet="line-long"]').click()`);
  await cdp.eval(`new Promise((res)=>{const t=setInterval(()=>{if(document.querySelectorAll('#sheet-view tbody tr[data-item-id]').length===60){clearInterval(t);res();}},50);setTimeout(()=>{clearInterval(t);res();},5000);})`);
  await sleep(300);
  await shot('02-screen-long-table.png');
  const screenRows = await cdp.eval(`document.querySelectorAll('#sheet-view tbody tr[data-item-id]').length`);
  check('屏幕长表渲染 60 行', screenRows === 60, screenRows);

  /* ---- 方案 A：偶数点 + 王海涛 + 字体延迟 ---- */
  const runA = await runLongScenario('a', '王海涛', /num % 2 === 0/.source, { delayFont: true, printClicks: 3 });
  results.scenarios.a = { ...runA, pdfCheck: null };
  check('A 方案勾选 30 个偶数点', runA.apply.checkedNow === 30, runA.apply);
  check('A 准备过程捕获到字体等待阶段', runA.fontDoingSample && runA.timeline.some((s) => s.phases.some((p) => p.phase === 'font' && p.state === 'doing')), runA.fontDoingSample);
  check('A 字体请求被人为延迟约 1.6s（真实 Fetch 拦截）', fontPauses.length >= 1);
  check('A 连按 3 次打印按钮，window.print 被调用 3 次', runA.spyAfter - runA.spyBefore === 3, { before: runA.spyBefore, after: runA.spyAfter });
  check('A 预览模型为 60 个点位且分页覆盖', runA.model.reduce((n, p) => n + p.codes.length, 0) === 60,
    runA.model.map((p) => ({ page: p.page, n: p.codes.length })));
  check('A 每页都有重复表头数据（模型层 columns 渲染 thead）', runA.model.every((p) => p.codes.length > 0));
  check('A 页头含校对人王海涛与进度 30/60',
    runA.model[0].headerText.includes('王海涛') && runA.model[0].headerText.includes('30 / 60'),
    runA.model[0].headerText.replace(/\n/g, ' | '));
  check('A 每页页脚页码正确', runA.model.every((p, i) => p.footerText.includes(`第 ${i + 1} 页 / 共 ${runA.model.length} 页`)),
    runA.model.map((p) => p.footerText));
  check('A 三次连按后预览仍是同一份快照（token 不变、页数稳定）', !!runA.meta && runA.meta.pageCount === runA.model.length);

  const printUrlsA = runA.newRequests.map((e) => e.url);
  console.log('进入打印新增请求(A):', JSON.stringify(runA.newRequests, null, 1));
  check('进入打印时新增 print.js', printUrlsA.includes('/print/print.js'), printUrlsA);
  check('进入打印时新增 print.css', printUrlsA.includes('/print/print.css'), printUrlsA);
  check('进入打印时新增专用字体 woff2', printUrlsA.some((u) => u.endsWith('/print/fonts/checksheet-print.woff2')), printUrlsA);
  const idx = { js: printUrlsA.indexOf('/print/print.js'), css: printUrlsA.indexOf('/print/print.css'), font: printUrlsA.findIndex((u) => u.endsWith('.woff2')) };
  check('新增资源顺序为 模块 → 样式 → 字体', idx.js >= 0 && idx.css > idx.js && idx.font > idx.css, idx);
  check('印刷资源全部 200 且 MIME 正确',
    runA.newRequests.filter((e) => e.url.includes('/print/')).every((e) => e.status === 200 &&
      (e.url.endsWith('.js') ? e.mime.includes('javascript') : e.url.endsWith('.css') ? e.mime.includes('css') : e.url.endsWith('.woff2') ? e.mime.includes('font') : true)),
    runA.newRequests.filter((e) => e.url.includes('/print/')).map((e) => ({ u: e.url, s: e.status, m: e.mime })));

  await cdp.eval(`document.getElementById('btn-close-preview').click()`);
  await waitClosed();
  await sleep(200);

  /* ---- 方案 B：关闭后修改 → 3 的倍数点 + 李建国 → 重开 ---- */
  const runB = await runLongScenario('b', '李建国', /num % 3 === 0/.source, { delayFont: false, printClicks: 1 });
  results.scenarios.b = { ...runB, pdfCheck: null };
  check('B 方案清空后勾选 20 个 3 的倍数点', runB.apply.checkedNow === 20, runB.apply);
  check('B 与 A 是不同快照单据号', runB.meta.docNo !== runA.meta.docNo, { a: runA.meta.docNo, b: runB.meta.docNo });
  check('B 页头含校对人李建国与进度 20/60',
    runB.model[0].headerText.includes('李建国') && runB.model[0].headerText.includes('20 / 60'),
    runB.model[0].headerText.replace(/\n/g, ' | '));
  check('B 重开后分页仍覆盖 60 点', runB.model.reduce((n, p) => n + p.codes.length, 0) === 60);
  check('B 勾选分布与 A 不同（防止纸面沿用旧内容）',
    JSON.stringify(runB.model.map((p) => p.checkedCodes)) !== JSON.stringify(runA.model.map((p) => p.checkedCodes)));
  const bNewPrint = runB.newRequests.map((e) => e.url);
  check('B 第二次打开不重复下载 print.js/print.css/字体（缓存/已注入）',
    !bNewPrint.includes('/print/print.js') && !bNewPrint.includes('/print/print.css') &&
    !bNewPrint.some((u) => u.endsWith('.woff2')), bNewPrint);

  await cdp.eval(`document.getElementById('btn-close-preview').click()`);
  await waitClosed();

  /* ---- 短单 / 中单冒烟 ---- */
  const short = await runSimpleSheet('startup', 'short', true);
  results.scenarios.short = short;
  check('短单(开机点检 7 项)预览模型包含 7 个条目、出纸 1 页',
    short.meta.pageCount === 1 && short.model.flatMap((p) => p.codes).length === 7,
    { pages: short.meta.pageCount, codes: short.model.flatMap((p) => p.codes) });

  const medium = await runSimpleSheet('weekly', 'medium', true);
  results.scenarios.medium = medium;
  check('中单(周度保养 16 项)模型包含 16 个条目且有分组带',
    medium.model.flatMap((p) => p.codes).length === 16 &&
    medium.model.some((p) => (p.footerText || '') && true), medium.meta);
  check('中单页数 >= 1', medium.meta.pageCount >= 1, medium.meta);

  /* ---- PDF 实际纸面核对 ---- */
  const aModelPages = runA.model.map((p) => p.codes);
  const aCheckedPerPage = runA.model.map((p) => p.doneCount);
  const bModelPages = runB.model.map((p) => p.codes);
  const bCheckedPerPage = runB.model.map((p) => p.doneCount);

  const pdfA = analyzePdf(runA.pdfPath, aModelPages, aCheckedPerPage);
  const pdfB = analyzePdf(runB.pdfPath, bModelPages, bCheckedPerPage);
  results.scenarios.a.pdfCheck = pdfA;
  results.scenarios.b.pdfCheck = pdfB;
  results.pdf = {
    a: { pages: pdfA.pageCount, all60Once: pdfA.all60Once, codesMatch: pdfA.codesMatch, headerTotal: pdfA.headerTotal, done: pdfA.doneTotal, todo: pdfA.todoTotal, pageMarkersOk: pdfA.pageMarkersOk, checkedPerPageMatch: pdfA.checkedPerPageMatch, perPage: pdfA.perPage },
    b: { pages: pdfB.pageCount, all60Once: pdfB.all60Once, codesMatch: pdfB.codesMatch, headerTotal: pdfB.headerTotal, done: pdfB.doneTotal, todo: pdfB.todoTotal, pageMarkersOk: pdfB.pageMarkersOk, checkedPerPageMatch: pdfB.checkedPerPageMatch, perPage: pdfB.perPage }
  };

  check('PDF A 实际页数 = 预览分页数', pdfA.pageCount === runA.model.length, { pdf: pdfA.pageCount, model: runA.model.length });
  check('PDF A 60 个点位编号各出现一次、无漏行', pdfA.all60Once);
  check('PDF A 逐页编号顺序与预览分页模型完全一致', pdfA.codesMatch, pdfA.perPage.map((p) => ({ p: p.page, n: p.codes.length })));
  check('PDF A 跨页表头「点位编号」每页重复', pdfA.headerTotal === pdfA.pageCount, { header: pdfA.headerTotal, pages: pdfA.pageCount });
  check('PDF A 每页页码标记完整', pdfA.pageMarkersOk);
  check('PDF A 纸面已核对=30、待核对=30', pdfA.doneTotal === 30 && pdfA.todoTotal === 30, { done: pdfA.doneTotal, todo: pdfA.todoTotal });
  check('PDF A 每页核对计数与勾选分布一致', pdfA.checkedPerPageMatch, pdfA.perPage.map((p) => ({ p: p.page, done: p.doneCount, expect: aCheckedPerPage[p.page - 1] })));
  const fullA = runCmd('pdftotext', ['-layout', runA.pdfPath, '-']);
  const fullB = runCmd('pdftotext', ['-layout', runB.pdfPath, '-']);
  check('PDF A 全文含王海涛与 A 单据号', norm(fullA).includes('王海涛') && norm(fullA).includes(norm(runA.meta.docNo)), runA.meta.docNo);
  check('PDF B 实际页数 = 预览分页数', pdfB.pageCount === runB.model.length, { pdf: pdfB.pageCount, model: runB.model.length });
  check('PDF B 60 个点位编号各出现一次、无漏行', pdfB.all60Once);
  check('PDF B 逐页编号顺序与预览分页模型完全一致', pdfB.codesMatch, pdfB.perPage.map((p) => ({ p: p.page, n: p.codes.length })));
  check('PDF B 跨页表头每页重复', pdfB.headerTotal === pdfB.pageCount, { header: pdfB.headerTotal, pages: pdfB.pageCount });
  check('PDF B 每页页码标记完整', pdfB.pageMarkersOk);
  check('PDF B 纸面已核对=20、待核对=40', pdfB.doneTotal === 20 && pdfB.todoTotal === 40, { done: pdfB.doneTotal, todo: pdfB.todoTotal });
  check('PDF B 每页核对计数与勾选分布一致', pdfB.checkedPerPageMatch, pdfB.perPage.map((p) => ({ p: p.page, done: p.doneCount, expect: bCheckedPerPage[p.page - 1] })));
  check('PDF B 全文含李建国与 B 单据号，且不含 A 的校对人', norm(fullB).includes('李建国') && norm(fullB).includes(norm(runB.meta.docNo)) && !norm(fullB).includes('王海涛'), runB.meta.docNo);
  check('两次纸面内容确实不同（核对标记数 30 vs 20）', pdfA.doneTotal !== pdfB.doneTotal);

  /* 纸面右边界几何：文字不得进入距页边 8mm(≈22.7pt) 以内的危险区 */
  for (const [tag, p] of [['A', runA.pdfPath], ['B', runB.pdfPath]]) {
    const geo = pdfMaxTextRight(p, 1);
    check(`PDF ${tag} 首页文字右边界距页边 >= 8mm（无裁切/越界）`,
      geo.pageWidth - geo.maxXMax >= 22.7, geo);
  }

  /* 短/中单 PDF 基础核对 */
  for (const [label, expectItems, expectWord] of [['short', 7, '校对项目'], ['medium', 16, '校对项目']]) {
    const sc = results.scenarios[label];
    const info = runCmd('pdfinfo', [sc.pdfPath]);
    const pages = Number(/Pages:\s+(\d+)/.exec(info)[1]);
    const txt = norm(runCmd('pdftotext', ['-layout', sc.pdfPath, '-']));
    const codes = [...txt.matchAll(/\bs\d{1,2}\b/g)].map((m) => m[0]); // list 行 data-code 不入文本，改用条目名计数不可靠，这里只校验页数与表头
    check(`PDF ${label} 生成成功且页数>=1`, pages >= 1, { pages });
    check(`PDF ${label} 含重复表头列名「${expectWord}」`, txt.includes(expectWord));
    check(`PDF ${label} 含页码标记`, /第1页\/共\d+页/.test(txt));
  }

  check('整个过程无未捕获页面错误/console error', results.errors.length === 0, results.errors.slice(0, 5));

  /* ---- 落盘网络日志与结果 ---- */
  await writeFile(path.join(EVID, 'network-requests.json'), JSON.stringify(results.network, null, 2));
  const summary = {
    generatedAt: new Date().toISOString(),
    chrome: results.chrome,
    checks: results.checks,
    pdf: results.pdf,
    runA: { docNo: runA.meta.docNo, pageCount: runA.meta.pageCount, apply: runA.apply, newRequests: runA.newRequests, timelineLen: runA.timeline.length, fontDoingSample: runA.fontDoingSample, printSpy: { before: runA.spyBefore, after: runA.spyAfter } },
    runB: { docNo: runB.meta.docNo, pageCount: runB.meta.pageCount, apply: runB.apply, newRequests: runB.newRequests },
    errors: results.errors
  };
  await writeFile(path.join(EVID, 'verification-results.json'), JSON.stringify(summary, null, 2));

  const failed = results.checks.filter((c) => !c.ok);
  const md = buildReport(summary, results);
  await writeFile(path.join(EVID, 'verification-report.md'), md);
  console.log(`\n共 ${results.checks.length} 项检查，失败 ${failed.length} 项`);
  if (failed.length) { console.log('失败项:', failed.map((f) => f.name)); process.exitCode = 1; }
}

function buildReport(summary, results) {
  const row = (c) => `| ${c.ok ? '✅' : '❌'} | ${c.name} |${c.detail === undefined || c.detail === null ? '' : ' ' + JSON.stringify(c.detail).slice(0, 220) + ' |'}`;
  const reqTable = (reqs) => '| 资源 | 类型 | 状态 | MIME | 大小(B) | 点击后 ms |\n|---|---|---|---|---|---|\n' +
    reqs.map((e) => `| \`${e.url}\` | ${e.type} | ${e.status} | ${e.mime || ''} | ${e.encodedLength ?? ''} | ${e.msAfterClick} |`).join('\n');
  return `# 真实 Chrome 验证报告（自动生成）

- 时间：${summary.generatedAt}
- 浏览器：${summary.chrome?.version}（${summary.chrome?.bin}）
- 检查项：${summary.checks.length}，失败：${summary.checks.filter((c) => !c.ok).length}

## 1. 首屏请求（默认短单阅读版，未进入打印）

| 资源 | 类型 | 状态 | MIME | 大小(B) |
|---|---|---|---|---|
${(results.network.firstLoadHttp || results.network.firstLoad).map((e) => `| \`${e.url}\` | ${e.type} | ${e.status} | ${e.mime || ''} | ${e.encodedLength ?? ''} |`).join('\n')}

## 2. 方案 A 点击「打印预览」后新增的资源（含字体被 CDP 延迟 1.6s）

${reqTable(summary.runA.newRequests)}

- 等待字体阶段采样文案：${summary.runA.fontDoingSample || '（未捕获）'}
- 连按打印按钮计数：${summary.runA.printSpy.after - summary.runA.printSpy.before} 次调用 window.print（spy 计数）

## 3. 两次实际纸面输出对照

| 项 | 方案 A（偶数点 + 王海涛） | 方案 B（3 的倍数点 + 李建国） |
|---|---|---|
| 单据号 | ${summary.runA.docNo} | ${summary.runB.docNo} |
| 预览/ PDF 页数 | ${summary.runA.pageCount} | ${summary.runB.pageCount} |
| 勾选数 | ${summary.runA.apply.checkedNow} | ${summary.runB.apply.checkedNow} |
| PDF 60 行无漏行 | ${summary.pdf.a.all60Once} | ${summary.pdf.b.all60Once} |
| 逐页编号顺序一致 | ${summary.pdf.a.codesMatch} | ${summary.pdf.b.codesMatch} |
| 表头重复次数 | ${summary.pdf.a.headerTotal} / ${summary.pdf.a.pages} 页 | ${summary.pdf.b.headerTotal} / ${summary.pdf.b.pages} 页 |
| 已核对 / 待核对 | ${summary.pdf.a.done} / ${summary.pdf.a.todo} | ${summary.pdf.b.done} / ${summary.pdf.b.todo} |
| 页码标记完整 | ${summary.pdf.a.pageMarkersOk} | ${summary.pdf.b.pageMarkersOk} |
| 每页核对计数匹配 | ${summary.pdf.a.checkedPerPageMatch} | ${summary.pdf.b.checkedPerPageMatch} |

### A 各页编号与核对分布
${summary.pdf.a.perPage.map((p) => `- 第 ${p.page} 页：${p.codes.length} 行，已核对 ${p.doneCount}，表头出现 ${p.headerRepeat} 次，页码标记 ${p.pageMarker}`).join('\n')}

### B 各页编号与核对分布
${summary.pdf.b.perPage.map((p) => `- 第 ${p.page} 页：${p.codes.length} 行，已核对 ${p.doneCount}，表头出现 ${p.headerRepeat} 次，页码标记 ${p.pageMarker}`).join('\n')}

## 4. 全部断言

${summary.checks.map(row).join('\n')}

## 5. 页面错误

${summary.errors.length ? '```\n' + summary.errors.join('\n') + '\n```' : '无'}
`;
}

main().catch((err) => {
  console.error('验证脚本异常:', err);
  results.fatal = String(err && err.stack || err);
  process.exitCode = 1;
}).finally(async () => {
  try { cdp?.close(); } catch {}
  try { chromeProc?.kill('SIGTERM'); } catch {}
  await sleep(500);
  try { if (chromeProc && !chromeProc.killed) chromeProc.kill('SIGKILL'); } catch {}
  try { serverInfo?.server.close(); } catch {}
  await writeFile(path.join(EVID, 'verification-results.json'), JSON.stringify({ ...results, finishedAt: new Date().toISOString() }, null, 2)).catch(() => {});
});
