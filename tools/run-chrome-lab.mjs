#!/usr/bin/env node
/*
 * run-chrome-lab.mjs —— 用真实 Chrome 跑 bfcache 对照实验并产出证据
 *
 * 自动完成：
 *   1. 启动两个零依赖 Python 采集服务器：
 *      - restore 端口：正常缓存头（HTML no-cache / 资源 max-age + ETag）→ 可命中 bfcache
 *      - no-store 端口：全部 Cache-Control: no-store + Chrome 禁用 BackForwardCache
 *        → 后退只能新建文档全量重载
 *   2. 每个场景启动独立 user-data-dir 的真实 Chrome（默认 --headless=new，可 --headed），
 *      通过 CDP 驱动真实输入/点击/后退，采集 Network / Runtime / 控制台事件并截图；
 *   3. 场景：01 首次进入、02 普通重载、03 后退-bfcache 恢复、
 *      04 后退-全量重载、05 bfcache 恢复后 pageshow 重复初始化（?resumeReinit=1）；
 *   4. 合并 CDP 请求、服务器 requests.jsonl、页面 events.jsonl，
 *      生成 docs/bfcache-chrome-report.md 与 run/lab/lab-summary.json。
 *
 * 用法：node tools/run-chrome-lab.mjs [--headed] [--chrome /path/to/Chrome] [--out run/lab]
 * 零 npm 依赖（Node >= 21，推荐 22）。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchChrome, getFreePort, sleep } from './cdp.mjs';
import { buildReport } from './report.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
const HEADED = argv.includes('--headed');
const chromeFlag = argv.indexOf('--chrome');
const CHROME_PATH = chromeFlag >= 0 ? argv[chromeFlag + 1] : undefined;
const outFlag = argv.indexOf('--out');
const OUT = path.resolve(REPO, outFlag >= 0 ? argv[outFlag + 1] : 'run/lab');
const DOC_REPORT = path.join(REPO, 'docs', 'bfcache-chrome-report.md');

const SCENARIO_IDS = {
  first: 'first', reload: 'reload', backRestore: 'back-restore',
  backReload: 'back-reload', dupInit: 'back-dupinit'
};

function log(...a) { console.log('[lab]', ...a); }

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/* ---------------- 本地采集服务器 ---------------- */
function startServer({ port, mode, logDir }) {
  mkdirSync(logDir, { recursive: true });
  const child = spawn('python3', [
    path.join(REPO, 'server.py'),
    '--host', '127.0.0.1', '--port', String(port),
    '--site', 'site', '--log-dir', logDir, '--mode', mode
  ], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => { output += d.toString(); });
  child.stderr.on('data', (d) => { output += d.toString(); });
  return {
    child, port, mode, logDir,
    output: () => output,
    async ready() {
      for (let i = 0; i < 80; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/api/health`);
          if (r.ok) return await r.json();
        } catch { /* 还没起来 */ }
        if (child.exitCode !== null) throw new Error(`服务器 ${mode}:${port} 退出\n${output}`);
        await sleep(200);
      }
      throw new Error(`服务器 ${mode}:${port} 健康检查超时\n${output}`);
    },
    stop() { try { child.kill('SIGTERM'); } catch {} }
  };
}

/* ---------------- CDP 辅助 ---------------- */
async function waitUntil(fn, { timeout = 15000, interval = 200, label = '' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`waitUntil 超时: ${label} ${last?.message || ''}`);
}

function dictSnapshot(cdp) {
  return cdp.evalJson(`(window.__DICT_LAB__ && window.__DICT_LAB__.ready) ? JSON.stringify(window.__DICT_LAB__.snapshot()) : null`);
}
function layoutSnapshot(cdp) {
  return cdp.evalJson(`(window.__LAYOUT_LAB__ && window.__LAYOUT_LAB__.ready) ? JSON.stringify(window.__LAYOUT_LAB__.snapshot()) : null`);
}

async function shotClean(cdp, shot, name) {
  await cdp.eval(`window.LabRecorder && window.LabRecorder.setPanelOpen(false)`).catch(() => {});
  await sleep(180);
  await shot(name);
}
async function shotPanel(cdp, shot, name) {
  await cdp.eval(`window.LabRecorder && window.LabRecorder.setPanelOpen(true)`).catch(() => {});
  await sleep(350);
  await shot(name);
}

/* 固定的用户操作序列：文本搜索 → 清空 → 分类筛选 → 展开指定词条 → 滚动 */
async function canonicalInteract(cdp, step) {
  await cdp.eval(`document.getElementById('search-input').focus()`);
  await cdp.send('Input.insertText', { text: 'jiang' });
  await sleep(320);
  step('真实输入搜索词 “jiang”（Input.insertText → input 事件 → 实时筛选）');

  await cdp.eval(`var i=document.getElementById('search-input'); i.value=''; i.dispatchEvent(new Event('input',{bubbles:true}));`);
  await sleep(260);
  await cdp.eval(`document.querySelector('#cat-chips .chip[data-cat="spice"]').click()`);
  await sleep(220);
  step('清空搜索，点击分类 chip「香辛调味」');

  await cdp.eval(`document.querySelector('.entry[data-id="huajiao"] .entry-head').click()`);
  await sleep(220);
  step('展开词条「花椒」释义');

  await cdp.eval(`window.scrollTo(0, 430)`);
  await sleep(600); // 超过 150ms 防抖保存
  const snap = await dictSnapshot(cdp);
  step('滚动到 scrollY=430 并等待状态持久化', {
    q: snap.q, cat: snap.cat, expanded: snap.expanded, scrollY: snap.scrollY, pv: snap.pv
  });
  return snap;
}

async function continueUse(cdp, step) {
  await cdp.eval(`document.querySelector('#cat-chips .chip[data-cat="bean"]').click()`);
  await sleep(220);
  await cdp.eval(`document.querySelector('.entry[data-id="doufu"] .entry-head').click()`);
  await sleep(220);
  await cdp.eval(`window.scrollTo(0, 260)`);
  await sleep(550);
  const snap = await dictSnapshot(cdp);
  step('返回后继续操作：切到「豆制品」、展开「豆腐」、滚动 260', {
    cat: snap.cat, expanded: snap.expanded, scrollY: snap.scrollY
  });
  return snap;
}

function normalizeRequests(events) {
  const sent = new Map();
  for (const e of events) {
    if (e.method === 'Network.requestWillBeSent') {
      const p = e.params;
      sent.set(p.requestId, {
        requestId: p.requestId, url: p.request.url, method: p.request.method,
        type: p.type, startAt: e.at, wallTs: p.timestamp,
        referer: p.request.headers?.Referer || p.request.headers?.referer || '',
        status: null, fromDiskCache: false, fromPrefetchCache: false, servedFromCache: false,
        respCacheControl: '', mimeType: '', failed: ''
      });
    } else if (e.method === 'Network.responseReceived') {
      const r = sent.get(e.params.requestId);
      if (r) {
        r.status = e.params.response.status;
        r.mimeType = e.params.response.mimeType || '';
        r.fromDiskCache = !!e.params.response.fromDiskCache;
        r.fromPrefetchCache = !!e.params.response.fromPrefetchCache;
        const h = e.params.response.headers || {};
        r.respCacheControl = h['Cache-Control'] || h['cache-control'] || '';
        r.responseAt = e.at;
      }
    } else if (e.method === 'Network.requestServedFromCache') {
      const r = sent.get(e.params.requestId);
      if (r) r.servedFromCache = true;
    } else if (e.method === 'Network.loadingFailed') {
      const r = sent.get(e.params.requestId);
      if (r) r.failed = e.params.errorText || 'failed';
    }
  }
  return [...sent.values()].sort((a, b) => a.startAt - b.startAt);
}

function collectConsoleErrors(events) {
  const errs = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') {
      const d = e.params.exceptionDetails;
      errs.push(d.exception?.description || d.text || 'exception');
    } else if (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') {
      errs.push(e.params.args.map((a) => a.description || a.value || '').join(' '));
    }
  }
  return errs.filter(Boolean);
}

/* 每个场景：独立 Chrome 实例 + 结果落盘 */
async function withChrome(cfg, fn) {
  const profileDir = path.join(OUT, 'profiles', cfg.name);
  rmSync(profileDir, { recursive: true, force: true });
  const debugPort = await getFreePort();
  mkdirSync(path.join(OUT, 'cdp'), { recursive: true });
  mkdirSync(path.join(OUT, 'screenshots'), { recursive: true });

  log(`启动场景 ${cfg.name}（${HEADED ? '有头' : 'headless=new'} Chrome，端口 ${debugPort}）`);
  const chrome = await launchChrome({
    chromePath: CHROME_PATH,
    port: debugPort,
    profileDir,
    headless: !HEADED,
    args: cfg.chromeArgs || [],
    url: cfg.url,
    onEvent: () => {}
  });
  const cdp = chrome.cdp;
  const dialogs = [];
  cdp.events; // 事件由 CdpClient 自动收集
  // 对话框记录（自动接受已在 cdp 连接层处理）
  const origOnEvent = cdp.onEvent;
  cdp.onEvent = (rec) => {
    if (rec.method === 'Page.javascriptDialogOpening') dialogs.push(rec.params.message);
    if (origOnEvent) origOnEvent(rec);
  };

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

  const startedAt = Date.now();
  const steps = [];
  const step = (msg, extra) => {
    const s = { at: Date.now(), rel: Date.now() - startedAt, msg, ...(extra || {}) };
    steps.push(s);
    log(`  +${String(s.rel).padStart(5)}ms ${msg}`);
    return s;
  };
  const shots = [];
  const shot = async (name) => {
    const rel = path.join('run', 'lab', 'screenshots', `${cfg.name}-${name}.png`);
    await cdp.screenshot(path.join(OUT, 'screenshots', `${cfg.name}-${name}.png`));
    shots.push(rel);
  };

  const result = {
    name: cfg.name, title: cfg.title, scenarioId: cfg.scenarioId, kind: cfg.kind,
    url: cfg.url, expect: cfg.expect || null, chromeArgs: cfg.chromeArgs || [],
    headless: !HEADED, startedAt, steps, screenshots: shots, dialogs,
    preState: null, postBackState: null, postReloadState: null, postContinueState: null,
    layoutState: null, outcome: null, recInitCounts: null,
    error: null, chromeVersion: chrome.chromeVersion
  };

  try {
    await fn({ cdp, step, shot, result });
  } catch (e) {
    result.error = String(e?.stack || e);
    log(`场景 ${cfg.name} 出错: ${result.error}`);
  }

  result.endedAt = Date.now();
  result.durationMs = result.endedAt - startedAt;
  result.requests = normalizeRequests(cdp.events);
  result.consoleErrors = collectConsoleErrors(cdp.events);
  result.cdpEventCount = cdp.events.length;

  writeFileSync(path.join(OUT, 'cdp', `${cfg.name}.json`), JSON.stringify(result, null, 2));
  try { writeFileSync(path.join(OUT, 'cdp', `${cfg.name}-chrome.log`), chrome.stderrText().slice(-12000)); } catch {}
  await chrome.close();
  rmSync(profileDir, { recursive: true, force: true });
  return result;
}

/* ---------------- 场景流程 ---------------- */
async function scenarioFirst(ctx) {
  const { cdp, step, shot } = ctx;
  await waitUntil(() => dictSnapshot(cdp), { label: '词典就绪' });
  const pre = await canonicalInteract(cdp, step);
  ctx.result.preState = pre;
  await shotClean(cdp, shot, '01-interacted');
  await shotPanel(cdp, shot, '01-panel');
  ctx.result.postContinueState = await continueUse(cdp, step);
  await shotClean(cdp, shot, '01-continue');
}

async function scenarioReload(ctx) {
  const { cdp, step, shot, result } = ctx;
  await waitUntil(() => dictSnapshot(cdp), { label: '词典就绪' });
  const pre = await canonicalInteract(cdp, step);
  result.preState = pre;
  await shotClean(cdp, shot, '02-before-reload');
  await shotPanel(cdp, shot, '02-before-reload-panel');

  result.reloadAt = Date.now();
  step('通过 CDP Page.reload 触发普通重新加载（ignoreCache=false）');
  await cdp.send('Page.reload', { ignoreCache: false });

  const post = await waitUntil(async () => {
    const s = await dictSnapshot(cdp);
    return s && s.pv !== pre.pv && s.navType === 'reload' ? s : null;
  }, { timeout: 20000, label: '重载后就绪' });
  result.postReloadState = post;
  step('重载完成：新文档实例 ' + post.pv + '，navType=reload，释义累计执行 ' + post.execTotal);
  await sleep(1600); // 等双 rAF + 80ms 滚动恢复与事件冲刷
  result.postReloadState = await dictSnapshot(cdp);
  result.recInitCounts = await cdp.evalJson(`JSON.stringify(window.LabRecorder.initCounts)`);
  await shotClean(cdp, shot, '02-after-reload');
  await shotPanel(cdp, shot, '02-after-reload-panel');
  result.postContinueState = await continueUse(cdp, step);
  await shotClean(cdp, shot, '02-reload-continue');
}

async function scenarioBackTrip(ctx) {
  const { cdp, step, shot, result } = ctx;
  await waitUntil(() => dictSnapshot(cdp), { label: '词典就绪' });
  const pre = await canonicalInteract(cdp, step);
  result.preState = pre;
  await shotClean(cdp, shot, 'before-forward');
  await shotPanel(cdp, shot, 'before-forward-panel');

  step('点击词条页导航链接 a[href="layout.html"]（真实跨页导航）');
  await cdp.eval(`document.querySelector('a[href="layout.html"]').click()`);
  const layout = await waitUntil(async () => {
    const ok = await cdp.eval(`location.pathname.endsWith('/layout.html') && !!(window.__LAYOUT_LAB__ && window.__LAYOUT_LAB__.ready)`);
    return ok ? layoutSnapshot(cdp) : null;
  }, { timeout: 15000, label: '版式页就绪' });
  result.layoutState = layout;
  step('版式说明页就绪：' + (layout ? layout.pv : ''));

  await cdp.eval(`window.scrollTo(0, 520)`);
  await sleep(300);
  await cdp.eval(`document.querySelector('.toc-link[href="#sec-color"]').click()`);
  await sleep(1000); // 平滑滚动
  step('在版式页滚动并点击目录「色彩令牌」（独立脚本 layout.js 的 scroll-spy）');
  await shotClean(cdp, shot, 'layout');
  await shotPanel(cdp, shot, 'layout-panel');

  result.backAt = Date.now();
  step('点击版式页 #back-to-dict → layout.js 调 history.back()（等同浏览器后退）');
  await cdp.eval(`document.getElementById('back-to-dict').click()`);

  const probe = await waitUntil(async () => {
    const raw = await cdp.evalJson(`JSON.stringify({path:location.pathname, s:(window.__DICT_LAB__&&window.__DICT_LAB__.ready)?window.__DICT_LAB__.snapshot():null})`);
    if (!raw || !raw.s) return null;
    if (!raw.path.endsWith('/index.html')) return null;
    if (raw.s.pv !== pre.pv) return { kind: 'full-reload', state: raw.s };
    if (raw.s.restoreCount >= 1) return { kind: 'bfcache-restored', state: raw.s };
    return null;
  }, { timeout: 20000, label: '后退落定' });

  result.outcome = probe.kind;
  result.postBackState = probe.state;
  step('后退落定判定：' + probe.kind + '（pv 相同=' + (probe.state.pv === pre.pv) +
    '，restoreCount=' + probe.state.restoreCount + '，navType=' + probe.state.navType + '）');
  await sleep(1600); // 等事件上报冲刷
  result.recInitCounts = await cdp.evalJson(`JSON.stringify(window.LabRecorder.initCounts)`);
  result.postBackState = await dictSnapshot(cdp);

  await shotClean(cdp, shot, 'after-back');
  await shotPanel(cdp, shot, 'after-back-panel');
  result.postContinueState = await continueUse(cdp, step);
  await shotClean(cdp, shot, 'after-continue');
}

/* ---------------- 主流程 ---------------- */
async function main() {
  // 每次运行清空上一次证据，避免 JSONL 追加导致跨运行归因混淆
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  mkdirSync(path.join(REPO, 'docs'), { recursive: true });

  const portRestore = await getFreePort();
  const portReload = await getFreePort();
  const serverRestore = startServer({
    port: portRestore, mode: 'restore', logDir: path.join(OUT, 'restore')
  });
  const serverReload = startServer({
    port: portReload, mode: 'no-store', logDir: path.join(OUT, 'reload')
  });

  const cleanup = async () => { serverRestore.stop(); serverReload.stop(); await sleep(400); };
  process.on('SIGINT', async () => { await cleanup(); process.exit(1); });
  process.on('SIGTERM', async () => { await cleanup(); process.exit(1); });

  try {
    const h1 = await serverRestore.ready();
    const h2 = await serverReload.ready();
    log(`服务器就绪：restore=:${portRestore} (${h1.mode})，no-store=:${portReload} (${h2.mode})`);

    const baseR = `http://127.0.0.1:${portRestore}`;
    const baseN = `http://127.0.0.1:${portReload}`;

    const cfgs = [
      {
        name: '01-first', title: '场景 01 · 首次进入', kind: 'first', scenarioId: SCENARIO_IDS.first,
        url: `${baseR}/index.html?scenario=${SCENARIO_IDS.first}`, run: scenarioFirst
      },
      {
        name: '02-reload', title: '场景 02 · 普通重新加载', kind: 'reload', scenarioId: SCENARIO_IDS.reload,
        url: `${baseR}/index.html?scenario=${SCENARIO_IDS.reload}`, run: scenarioReload
      },
      {
        name: '03-back-restore', title: '场景 03 · 前进后后退（可直接恢复）', kind: 'back-restore',
        scenarioId: SCENARIO_IDS.backRestore, expect: 'bfcache-restored',
        url: `${baseR}/index.html?scenario=${SCENARIO_IDS.backRestore}`, run: scenarioBackTrip
      },
      {
        name: '04-back-reload', title: '场景 04 · 前进后后退（只能重载）', kind: 'back-reload',
        scenarioId: SCENARIO_IDS.backReload, expect: 'full-reload',
        chromeArgs: ['--disable-features=BackForwardCache'],
        url: `${baseN}/index.html?scenario=${SCENARIO_IDS.backReload}&bfcache=off`, run: scenarioBackTrip
      },
      {
        name: '05-back-dupinit', title: '场景 05 · bfcache 恢复 + pageshow 重复初始化（对照开关）',
        kind: 'dupinit', scenarioId: SCENARIO_IDS.dupInit, expect: 'bfcache-restored',
        url: `${baseR}/index.html?scenario=${SCENARIO_IDS.dupInit}&resumeReinit=1`, run: scenarioBackTrip
      }
    ];

    const results = [];
    for (const cfg of cfgs) {
      const r = await withChrome(cfg, cfg.run);
      results.push(r);
    }

    await sleep(800); // 等最后一批事件落盘
    const logs = {
      restore: {
        requests: readJsonl(path.join(OUT, 'restore', 'requests.jsonl')),
        events: readJsonl(path.join(OUT, 'restore', 'events.jsonl'))
      },
      reload: {
        requests: readJsonl(path.join(OUT, 'reload', 'requests.jsonl')),
        events: readJsonl(path.join(OUT, 'reload', 'events.jsonl'))
      }
    };
    log(`服务器日志：restore 请求 ${logs.restore.requests.length}/事件 ${logs.restore.events.length}；` +
      `reload 请求 ${logs.reload.requests.length}/事件 ${logs.reload.events.length}`);

    const env = {
      generatedAt: new Date().toISOString(),
      chromePath: CHROME_PATH || undefined,
      headed: HEADED,
      node: process.version,
      platform: process.platform + ' ' + process.arch,
      portRestore, portReload
    };

    const { summary, markdown } = buildReport({ results, logs, env, outDir: OUT, docReport: DOC_REPORT });
    writeFileSync(path.join(OUT, 'lab-summary.json'), JSON.stringify(summary, null, 2));
    writeFileSync(DOC_REPORT, markdown);
    log(`报告已生成：${path.relative(REPO, DOC_REPORT)}`);
    log(`结构化摘要：${path.relative(REPO, path.join(OUT, 'lab-summary.json'))}`);

    console.log('\n================ 断言摘要 ================');
    for (const r of summary.scenarios) {
      const fails = r.assertions.filter((a) => !a.pass);
      console.log(`${r.name}  ${fails.length ? '❌ ' + fails.length + ' 项未通过' : '✅ 全部通过'}  (${r.outcome || r.kind})`);
      if (fails.length) for (const a of fails) console.log(`    - ${a.id}: ${a.detail}`);
    }
    console.log('==========================================\n');
  } finally {
    await cleanup();
  }
}

main().catch((e) => {
  console.error('[lab] 致命错误:', e);
  process.exit(1);
});
