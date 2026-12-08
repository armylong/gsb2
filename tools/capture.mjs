// tools/capture.mjs —— 真实 Chrome（puppeteer-core 驱动本机 Chrome）多点对齐采集
//
// 对每个 构建 × 视口 运行同一条操作脚本：
//   阶段 A 首屏加载：按页面 performance.now() 目标时刻密集截图（覆盖慢 chunk 到达前后）
//   阶段 B 用户操作：展开步骤 2 / 步骤 4 → 点击零件热点 3 → 全部展开 → 终态
// 同时保存：
//   - 每张视口截图（文件名带页面时钟 t）
//   - 视口配置、Chrome 版本、控制台/页面错误
//   - 网络请求 Node 侧日志 + 页面 Resource Timing（含 transferSize/时间）
//   - LayoutShift 记录（含 hadRecentInput 与 sources 前后矩形）
//   - 每 100ms 的关键区域几何采样（布局位移曲线）
//   - 应用事件标记与阶段边界（用于把“用户主动展开”单独归类）

import puppeteer from 'puppeteer-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance as nodePerf } from 'node:perf_hooks';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const DEFAULT_OUT = path.join(ROOT, 'artifacts', 'runs', 'manual');

export const VARIANTS = ['baseline', 'split-bad', 'split-fixed'];

export const VIEWPORTS = [
  { key: 'desktop', width: 1280, height: 800, label: '桌面 1280×800' },
  { key: 'narrow', width: 390, height: 844, label: '窄屏 390×844' },
];

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export function findChrome() {
  const hit = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!hit) {
    throw new Error(
      '未找到 Chrome/Chromium。请安装 Google Chrome，或设置环境变量 CHROME_PATH 指向可执行文件。'
    );
  }
  return hit;
}

export async function launchBrowser() {
  return puppeteer.launch({
    executablePath: findChrome(),
    headless: true,
    protocolTimeout: 60000,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--force-color-profile=srgb',
      '--disable-features=Translate',
    ],
  });
}

// 注入到每个新文档、早于页面脚本执行的探针（必须自包含，不能引用外层变量）
function injectedProbe() {
  if (window.__probeInstalled) return;
  window.__probeInstalled = true;

  const emit = (type, data) => {
    try {
      window.__probeEvent(Object.assign({ type, t: performance.now() }, data || {}));
    } catch (_) { /* 绑定未就绪时静默 */ }
  };

  // 页面业务代码通过 window.__mark 打事件点
  window.__mark = (name, extra) => emit('app-mark', Object.assign({ name }, extra || {}));

  const regionOf = (node) => {
    let el = node && node.nodeType === 1 ? node : (node && node.parentElement) || null;
    while (el) {
      if (el.getAttribute && el.getAttribute('data-region')) return el.getAttribute('data-region');
      el = el.parentElement;
    }
    return null;
  };

  const describeNode = (node) => {
    if (!node) return null;
    if (node.nodeType === 3) {
      return { kind: 'text', text: (node.nodeValue || '').slice(0, 40), region: regionOf(node) };
    }
    if (node.nodeType !== 1) return { kind: 'other', nodeType: node.nodeType };
    let cls = '';
    try { cls = typeof node.className === 'string' ? node.className : (node.className && node.className.baseVal) || ''; } catch (_) {}
    return {
      tag: node.tagName ? node.tagName.toLowerCase() : null,
      id: node.id || null,
      cls,
      region: regionOf(node),
      text: (node.textContent || '').trim().slice(0, 60),
    };
  };

  const roundRect = (r) => (r ? {
    x: Math.round(r.x * 100) / 100,
    y: Math.round(r.y * 100) / 100,
    w: Math.round(r.width * 100) / 100,
    h: Math.round(r.height * 100) / 100,
  } : null);

  // 布局位移记录（含用户输入标记与受影响节点前后矩形）
  try {
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        emit('layout-shift', {
          entryT: e.startTime,
          value: Math.round(e.value * 1e6) / 1e6,
          hadRecentInput: !!e.hadRecentInput,
          sources: (e.sources || []).map((s) => ({
            node: describeNode(s.node),
            previousRect: roundRect(s.previousRect),
            currentRect: roundRect(s.currentRect),
          })),
        });
      }
    });
    po.observe({ type: 'layout-shift', buffered: true });
  } catch (err) {
    emit('probe-error', { where: 'layout-shift', message: String(err) });
  }

  // 关键区域几何采样：用于绘制位移曲线与给截图叠加区域框
  const SELECTORS = [
    '#parts-slot',
    '#parts-section',
    '#procedure-section',
    '#acceptance-section',
    'header.site-header',
    '.controls-bar',
    'details.step[data-step="2"]',
    'details.step[data-step="4"]',
    '#part-detail',
  ];
  window.__samples = [];
  const sample = () => {
    try {
      const rec = {
        t: Math.round(performance.now() * 100) / 100,
        y: Math.round(window.scrollY * 100) / 100,
        vw: window.innerWidth,
        vh: window.innerHeight,
        r: {},
      };
      for (const sel of SELECTORS) {
        const el = document.querySelector(sel);
        if (el) {
          const b = el.getBoundingClientRect();
          rec.r[sel] = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
        }
      }
      window.__samples.push(rec);
    } catch (_) { /* ignore */ }
  };
  sample();
  setInterval(sample, 100);

  window.__probeReady = true;
  emit('probe-ready', { now: performance.now() });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageNow(page) {
  return page.evaluate(() => performance.now());
}

async function waitUntilPageTime(page, target) {
  for (;;) {
    const t = await pageNow(page);
    if (t >= target) return t;
    await sleep(Math.min(25, Math.max(2, target - t)));
  }
}

function sanitize(s) {
  return String(s).replace(/[^a-z0-9_\-]+/gi, '-').replace(/^-+|-+$/g, '');
}

export async function runScenario(browser, options) {
  const { baseUrl, variant, viewport, outRoot, runId } = options;
  const dir = path.join(outRoot, variant, viewport.key);
  const shotsDir = path.join(dir, 'shots');
  await mkdir(shotsDir, { recursive: true });

  const page = await browser.newPage();
  await page.setViewport({ width: viewport.width, height: viewport.height, deviceScaleFactor: 1 });

  const probeEvents = [];
  const nodeNet = [];
  const consoleErrors = [];
  const pageErrors = [];
  const phases = [];
  const shots = [];
  let shotSeq = 0;

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push({ at: nodePerf.now(), text: msg.text() });
    }
  });
  page.on('pageerror', (err) => pageErrors.push({ at: nodePerf.now(), message: String(err && err.message || err) }));
  page.on('request', (req) => {
    nodeNet.push({
      phase: 'request', atNode: Math.round(nodePerf.now() * 100) / 100,
      url: req.url(), type: req.resourceType(), method: req.method(),
    });
  });
  page.on('response', (res) => {
    nodeNet.push({
      phase: 'response', atNode: Math.round(nodePerf.now() * 100) / 100,
      url: res.url(), status: res.status(),
      contentLength: Number(res.headers()['content-length'] || 0) || null,
    });
  });
  page.on('requestfailed', (req) => {
    nodeNet.push({
      phase: 'failed', atNode: Math.round(nodePerf.now() * 100) / 100,
      url: req.url(), error: req.failure() && req.failure().errorText,
    });
  });

  await page.exposeFunction('__probeEvent', (payload) => {
    probeEvents.push({ recvNode: Math.round(nodePerf.now() * 100) / 100, ...payload });
  });
  await page.evaluateOnNewDocument(injectedProbe);

  const scenarioStartWall = new Date().toISOString();
  const navResponse = await page.goto(`${baseUrl}/${variant}/index.html`, {
    waitUntil: 'domcontentloaded',
    timeout: 30000,
  });

  const takeShot = async (trigger, phase, extra = {}) => {
    shotSeq += 1;
    const meta = await page.evaluate(() => ({
      t: performance.now(), y: window.scrollY, vw: innerWidth, vh: innerHeight,
    }));
    const file = `${String(shotSeq).padStart(3, '0')}_t${Math.round(meta.t)}_${sanitize(trigger)}.png`;
    await page.screenshot({ path: path.join(shotsDir, file), type: 'png' });
    const rec = {
      seq: shotSeq,
      file,
      trigger,
      phase,
      tPage: Math.round(meta.t),
      scrollY: Math.round(meta.y),
      viewport: { w: meta.vw, h: meta.vh },
      ...extra,
    };
    shots.push(rec);
    return rec;
  };

  // ---- 阶段 A：首屏加载时间轴截图（在慢 chunk 预计到达 1.6–1.9s 处加密） ----
  const tickTargets = [0, 150, 300, 450, 600, 800, 1000, 1200, 1400,
    1500, 1600, 1700, 1800, 1900, 2000, 2100, 2300, 2600];
  phases.push({ phase: 'initial', t: 0, note: '导航开始（页面时钟零点）' });

  for (const target of tickTargets) {
    await waitUntilPageTime(page, target);
    await takeShot(`tick-${target}`, 'initial', { tickTarget: target });
  }

  // 等待零件模块挂载标记（split 构建受服务端 1600ms 延迟影响）
  const mountDeadline = Date.now() + 9000;
  let mountEvent = null;
  while (Date.now() < mountDeadline) {
    mountEvent = probeEvents.find((e) => e.type === 'app-mark' && e.name === 'parts:mounted');
    if (mountEvent) break;
    await sleep(80);
  }
  const mountT = mountEvent ? mountEvent.t : null;

  // 终态稳定后截“初始终态”基准图（用户操作前，scrollY=0）
  await sleep(700);
  const settledShot = await takeShot('settled', 'initial-settled', { mountT });

  // ---- 阶段 B：同一套用户操作（三种构建、两个视口完全一致） ----
  const userStartT = await pageNow(page);
  phases.push({ phase: 'user', t: Math.round(userStartT), note: '开始用户操作脚本' });
  await takeShot('user-before', 'user');

  await page.click('details.step[data-step="2"] > summary');
  await sleep(260);
  const step2Shot = await takeShot('expand-step2', 'user', { action: 'expand-step-2' });

  await page.click('details.step[data-step="4"] > summary');
  await sleep(260);
  const step4Shot = await takeShot('expand-step4', 'user', { action: 'expand-step-4' });

  // 点击 SVG 图中 3 号热点的徽章圆心（验证延后模块的交互）
  await page.click('svg .hotspot[data-part="3"] .hit-ring');
  await sleep(260);
  const partShot = await takeShot('part-detail-3', 'user', { action: 'open-part-3' });

  await page.click('#expand-all');
  await sleep(420);
  const allShot = await takeShot('expand-all', 'user', { action: 'expand-all' });

  await sleep(300);
  const userFinalShot = await takeShot('user-final', 'user-final', { action: 'done' });
  phases.push({ phase: 'user-done', t: Math.round(await pageNow(page)), note: '用户操作结束' });

  // 等待探针事件回调落盘
  await sleep(300);

  const probeData = await page.evaluate(() => ({
    samples: window.__samples || [],
    probeReady: !!window.__probeReady,
    resources: performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      startTime: Math.round(e.startTime * 100) / 100,
      duration: Math.round(e.duration * 100) / 100,
      requestStart: e.requestStart ? Math.round(e.requestStart * 100) / 100 : null,
      responseStart: e.responseStart ? Math.round(e.responseStart * 100) / 100 : null,
      responseEnd: Math.round(e.responseEnd * 100) / 100,
      transferSize: e.transferSize || 0,
      encodedBodySize: e.encodedBodySize || 0,
      decodedBodySize: e.decodedBodySize || 0,
    })),
    paints: performance.getEntriesByType('paint').map((e) => ({ name: e.name, startTime: Math.round(e.startTime * 100) / 100 })),
    navigation: (() => {
      const n = performance.getEntriesByType('navigation')[0];
      return n ? {
        domContentLoadedEventEnd: Math.round(n.domContentLoadedEventEnd * 100) / 100,
        loadEventEnd: Math.round(n.loadEventEnd * 100) / 100,
        responseEnd: Math.round(n.responseEnd * 100) / 100,
        transferSize: n.transferSize || 0,
      } : null;
    })(),
  }));

  const chromeVersion = await browser.version();

  const manifest = {
    runId,
    scenarioStartWall,
    variant,
    viewport,
    baseUrl: `${baseUrl}/${variant}/index.html`,
    chromeVersion,
    userAgent: await page.evaluate(() => navigator.userAgent),
    navigationStatus: navResponse ? navResponse.status() : null,
    phases,
    shots,
    events: probeEvents,
    nodeNet,
    consoleErrors,
    pageErrors,
    mountT,
    shotsDir: path.relative(outRoot, shotsDir),
  };

  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(path.join(dir, 'probe.json'), JSON.stringify(probeData, null, 2));

  await page.close();

  return { dir, manifest, probeData, shotsDir };
}

// CLI：对已在运行的服务器采集全部组合
async function cli() {
  const args = process.argv.slice(2);
  const getArg = (name, def) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : def;
  };
  const base = getArg('--base', 'http://127.0.0.1:8123');
  const outRoot = path.resolve(getArg('--out', DEFAULT_OUT));
  const runId = getArg('--run-id', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
  await mkdir(outRoot, { recursive: true });
  const browser = await launchBrowser();
  try {
    for (const variant of VARIANTS) {
      for (const vp of VIEWPORTS) {
        console.log(`[capture] ${variant} @ ${vp.key} (${vp.width}x${vp.height})`);
        const r = await runScenario(browser, { baseUrl: base, variant, viewport: vp, outRoot, runId });
        console.log(`[capture]   shots=${r.manifest.shots.length} shifts=${r.manifest.events.filter((e) => e.type === 'layout-shift').length} mountT=${r.manifest.mountT}`);
      }
    }
  } finally {
    await browser.close();
  }
  console.log(`[capture] 完成，输出：${outRoot}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  cli().catch((err) => { console.error('[capture] 失败：', err); process.exit(1); });
}
