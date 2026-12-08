// 真实 Chrome 驱动 + CDP 测量公共库。
// 采集：每个请求的 URL/类型/状态/体积、Performance.getCounts、
// ResourceTiming 分资源类型汇总、自定义 performance.mark 计时。
import puppeteer from 'puppeteer-core';

export const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const BASE = process.env.BASE_URL || 'http://127.0.0.1:8123';
export const NARROW = { width: 420, height: 820 };
export const WIDE = { width: 1100, height: 820 };

export async function launchBrowser() {
  return puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions'],
  });
}

export async function instrumentedPage(browser, { blockUrls = [] } = {}) {
  const page = await browser.newPage();
  const client = await page.target().createCDPSession();
  await client.send('Network.enable');
  await client.send('Performance.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (blockUrls.length) {
    await client.send('Network.setBlockedURLs', { urls: blockUrls });
  }
  // 导航前注入 Long Task / 导航计时采集器（比进程级 ScriptDuration 可信）
  await page.evaluateOnNewDocument(() => {
    window.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          window.__longTasks.push({ duration: e.duration, name: e.name, startTime: e.startTime });
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch { /* longtask 不支持时忽略 */ }
  });
  const requests = [];
  const pending = new Map();
  client.on('Network.requestWillBeSent', (e) => {
    pending.set(e.requestId, { url: e.request.url, rtype: e.type, ts: e.timestamp });
  });
  client.on('Network.responseReceived', (e) => {
    const start = pending.get(e.requestId);
    requests.push({
      url: e.response.url.replace(/\?.*$/, ''),
      fullUrl: e.response.url,
      rtype: e.type || start?.rtype || 'Other',
      status: e.response.status,
      encoded: e.response.encodedDataLength,
    });
  });
  client.on('Network.loadingFailed', (e) => {
    const start = pending.get(e.requestId);
    if (start) requests.push({ url: start.url.replace(/\?.*$/, ''), fullUrl: start.url, rtype: start.rtype, status: 0, encoded: 0, failed: true });
  });
  await page.setCacheEnabled(false);
  return { page, client, requests };
}

export async function getCounters(client) {
  const { metrics: result } = await client.send('Performance.getMetrics');
  const pick = (name) => result.find((m) => m.name === name)?.value ?? 0;
  return {
    domNodes: pick('Nodes'),
    jsEventListeners: pick('JSEventListeners'),
    jsHeapUsed: pick('JSHeapUsedSize'),
  };
}

// 可靠的主线程测量：Long Tasks（>50ms 的阻塞任务）+ 导航阶段计时
export async function mainThreadProfile(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const longTasks = window.__longTasks || [];
    return {
      longTaskCount: longTasks.length,
      longTaskTotalMs: +longTasks.reduce((a, t) => a + t.duration, 0).toFixed(2),
      longTaskMaxMs: +(longTasks.reduce((m, t) => Math.max(m, t.duration), 0)).toFixed(2),
      domInteractiveMs: nav ? +nav.domInteractive.toFixed(1) : null,
      domContentLoadedMs: nav ? +nav.domContentLoadedEventEnd.toFixed(1) : null,
      loadEventMs: nav ? +nav.loadEventEnd.toFixed(1) : null,
      responseEndMs: nav ? +nav.responseEnd.toFixed(1) : null,
    };
  });
}

export async function resourceTiming(page) {
  return page.evaluate(() => {
    const rows = performance.getEntriesByType('resource').map((r) => ({
      name: r.name.replace(/\?.*$/, ''),
      initiator: r.initiatorType,
      duration: r.duration,
      transfer: r.transferSize,
    }));
    const sum = (pred) => rows.filter(pred).reduce((a, r) => a + r.duration, 0);
    return {
      rows,
      totals: {
        scripts: sum((r) => r.initiator === 'script'),
        fetch: sum((r) => r.initiator === 'fetch' || r.initiator === 'xmlhttprequest'),
        images: sum((r) => r.initiator === 'img' || r.name.endsWith('.svg')),
      },
    };
  });
}

export function classify(requests) {
  const by = (pred) => requests.filter(pred);
  const bytes = (list) => list.reduce((a, r) => a + (r.encoded || 0), 0);
  const exRe = /\/(examples|examples-loader)\.js|annotations\.json|\/images\//;
  return {
    all: requests,
    scripts: by((r) => r.rtype === 'Script'),
    images: by((r) => r.rtype === 'Image'),
    fetch: by((r) => r.rtype === 'Fetch' || r.rtype === 'XHR'),
    examplesRelated: by((r) => exRe.test(r.url)),
    exampleImages: by((r) => r.rtype === 'Image' && /\/images\//.test(r.url)),
    totalBytes: bytes(requests),
    exampleBytes: bytes(by((r) => exRe.test(r.url))),
  };
}

export async function getMarks(page) {
  return page.evaluate(() => {
    const names = ['examples:annotations-fetch', 'examples:init'];
    return Object.fromEntries(
      names.map((n) => [n, performance.getEntriesByName(n).map((e) => e.duration)])
    );
  });
}

export async function domCounts(page) {
  return page.evaluate(() => ({
    sizingPanels: document.querySelectorAll('.sizing-panel').length,
    examplesPanels: document.querySelectorAll('.examples-panel').length,
    exampleCards: document.querySelectorAll('.example-card').length,
    exampleImgs: document.querySelectorAll('.example-figure img').length,
    filterChips: document.querySelectorAll('.filter-chip').length,
    drawerOpen: document.getElementById('drawer').classList.contains('is-open'),
    store: window.__demo ? { ...window.__demo.store } : null,
    examplesInWide: document.querySelectorAll('#wide-grid .examples-panel').length,
    examplesInDrawer: document.querySelectorAll('#narrow-examples-slot .examples-panel').length,
    sizingInWide: document.querySelectorAll('#wide-grid .sizing-panel').length,
    sizingInNarrow: document.querySelectorAll('#narrow-sizing-slot .sizing-panel').length,
  }));
}

export async function setViewport(page, vp) {
  await page.setViewport(vp);
  // matchMedia change -> applyLayout -> 节点搬移 -> 双 rAF 后恢复滚动，等它全部完成
  await page.evaluate(
    () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(res, 60))))
  );
}

export function urlsOf(requests) {
  return requests.map((r) => r.url.replace(BASE, ''));
}
