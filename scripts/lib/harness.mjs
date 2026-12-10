// 证据脚本共享的测试台：路径约定、页面性能监测注入、Chrome 会话、
// 真实鼠标点击、Resource Timing 瀑布采集与 JSON 落盘。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer, REPO_ROOT } from './static-server.mjs';
import { launchChrome, connectPage, sleep } from './cdp.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPTS_DIR = path.resolve(__dirname, '..');
export const RECORD_DIR = path.join(REPO_ROOT, 'evidence', 'records');
export const SHOT_DIR = path.join(REPO_ROOT, 'evidence', 'shots');
export const RAW_DIR = path.join(REPO_ROOT, 'tmp', 'traces');
export const PROFILE_DIR = path.join(REPO_ROOT, 'tmp', 'profiles');

for (const d of [RECORD_DIR, SHOT_DIR, RAW_DIR, PROFILE_DIR]) {
  fs.mkdirSync(d, { recursive: true });
}

export const VIEWPORT = { width: 1440, height: 900, dsf: 1 };

export const VARIANT_URLS = {
  optimized: '/optimized/',
  baseline: '/baseline/baseline.html',
};

// 注入到每个新文档的帧/长任务监测器（独立 rAF，不碰页面自身循环）。
// 时间戳全部使用 performance.now() 同一时钟，便于和页面内工作环对齐。
export const MONITOR_SOURCE = `(() => {
  if (window.__cdpMonitor) return;
  const M = window.__cdpMonitor = {
    frames: [], longtasks: [], marks: [],
    reset() { this.frames.length = 0; this.longtasks.length = 0; this.marks.length = 0; },
    mark(name) { this.marks.push({ name, t: Math.round(performance.now() * 10) / 10 }); },
  };
  let last = performance.now();
  function tick(now) {
    const dt = now - last;
    last = now;
    M.frames.push({ t: Math.round(now * 10) / 10, dt: Math.round(dt * 100) / 100 });
    if (M.frames.length > 20000) M.frames.shift();
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  try {
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        M.longtasks.push({ start: Math.round(e.startTime * 10) / 10, duration: Math.round(e.duration * 100) / 100, name: e.name || 'longtask' });
      }
    });
    po.observe({ entryTypes: ['longtask'] });
  } catch (e) { /* 旧浏览器无 longtask */ }
})();`;

export async function startServer(port = 4187) {
  return startStaticServer({ port });
}

// 启动一个真实 Chrome 并连上页面 target，开启常用域、注入监测器、固定视口。
export async function openBrowserSession({ variant, port, headless = true, monitor = true }) {
  const profileDir = path.join(PROFILE_DIR, `collect-${variant}-${process.pid}-${Date.now()}`);
  const chrome = await launchChrome({
    port,
    profileDir,
    headless,
    width: VIEWPORT.width,
    height: VIEWPORT.height,
  });
  const cdp = await connectPage(chrome.port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('LayerTree.enable');
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    deviceScaleFactor: VIEWPORT.dsf,
    mobile: false,
  });
  if (monitor) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: MONITOR_SOURCE });
  }
  return {
    chrome,
    cdp,
    profileDir,
    async close() {
      try {
        await cdp.close();
      } catch {
        /* ignore */
      }
      await chrome.close();
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } catch {
        /* profile 可能仍被占用，留在 tmp（已 gitignore） */
      }
    },
  };
}

export async function navigate(cdp, url, { waitApp = true } = {}) {
  await cdp.send('Page.navigate', { url });
  if (waitApp) {
    const { waitForExpr } = await import('./cdp.mjs');
    await waitForExpr(cdp, 'window.__app && window.__app.ready === true', {
      timeout: 20000,
      interval: 150,
      label: 'app-ready',
    });
  }
}

// 真实鼠标点击：取元素视口中心，mouseMoved/pressed/released 三帧背靠背
// 顺序发出（同一 tick 内 ws.send，避免多次 CDP 往返期间过渡动画把目标移走）。
export async function clickSelector(cdp, selector) {
  const rect = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  })()`);
  if (!rect) throw new Error(`点击目标不存在: ${selector}`);
  const x = Math.round(rect.x * 10) / 10;
  const y = Math.round(rect.y * 10) / 10;
  const moved = cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  const pressed = cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1,
  });
  const released = cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1,
  });
  await Promise.all([moved, pressed, released]);
  return { x, y };
}

export async function waitDrawerState(cdp, { docId = null, open = true, sections = 1, timeout = 20000 } = {}) {
  const { waitForExpr } = await import('./cdp.mjs');
  return waitForExpr(
    cdp,
    `(() => {
      const s = window.__lab && window.__lab.drawerState ? window.__lab.drawerState() : null;
      if (!s) return null;
      if (${open} && !s.open) return null;
      if (${docId ? `s.docId === ${JSON.stringify(docId)}` : 'true'} === false) return null;
      if (s.sectionCount < ${sections}) return null;
      return s;
    })()`,
    { timeout, interval: 150, label: `drawer ${docId || ''}` }
  );
}

export function classifyAsset(name) {
  const base = name.split('/').pop() || name;
  if (base.includes('baseline-bundle')) return 'baseline-bundle.js';
  if (base.startsWith('index-') && base.endsWith('.js')) return 'entry-index.js';
  if (base.startsWith('drawer-loader')) return 'drawer-loader.js';
  if (base.startsWith('short-')) return 'doc-short.js';
  if (base.startsWith('long-')) return 'doc-long.js';
  if (base.startsWith('figures-')) return 'shared-figures.js';
  if (base.endsWith('.css')) return 'styles.css';
  if (base.startsWith('favicon') || name.startsWith('data:')) return 'favicon';
  return base;
}

// 取 Resource Timing 瀑布（相对 navigationStart 的毫秒），只保留本站资源
export async function resourceWaterfall(cdp, baseUrl) {
  const rows = await cdp.eval(`performance.getEntriesByType('resource').map(r => ({
    name: r.name,
    path: r.name.startsWith('${baseUrl}') ? r.name.slice('${baseUrl}'.length) : r.name,
    kind: 'unknown',
    startMs: Math.round(r.startTime * 10) / 10,
    durationMs: Math.round(r.duration * 10) / 10,
    transferSize: r.transferSize || 0,
    encodedBodySize: r.encodedBodySize || 0,
    decodedBodySize: r.decodedBodySize || 0,
    initiatorType: r.initiatorType,
  }))`);
  for (const r of rows) r.kind = classifyAsset(r.path);
  rows.sort((a, b) => a.startMs - b.startMs);
  return rows;
}

export async function getMonitor(cdp) {
  return cdp.eval(`JSON.parse(JSON.stringify(window.__cdpMonitor || { frames: [], longtasks: [], marks: [] }))`);
}

export async function getAppRings(cdp) {
  return cdp.eval(`(() => {
    const app = window.__app;
    const view = app && app.stage && app.stage.view;
    const drawer = app && app.drawer;
    return {
      frameWork: view && view.timing ? view.timing.frameRing.slice(-900) : [],
      scrollRuns: drawer && drawer.strategy && drawer.strategy.stats && drawer.strategy.stats.ring
        ? drawer.strategy.stats.ring.slice(-500)
        : [],
    };
  })()`);
}

export async function screenshot(cdp, file) {
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
  return file;
}

export function writeRecord(name, data) {
  const file = path.join(RECORD_DIR, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

export function writeRawTrace(name, events) {
  const file = path.join(RAW_DIR, name);
  fs.writeFileSync(file, JSON.stringify(events));
  return file;
}

export function loadRecord(name) {
  return JSON.parse(fs.readFileSync(path.join(RECORD_DIR, name), 'utf8'));
}
