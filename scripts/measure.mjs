// 真实浏览器测量：Playwright + CDP，在同一档网络/CPU 降速下复现“正文已出、按钮未响应”
// 的最早一次点击，记录界面变动时刻；同时统计首屏实际下载/解析的 JS 体积。
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = resolve(root, 'dist');
const outDir = resolve(root, 'measurements');
mkdirSync(outDir, { recursive: true });

// —— 固定降速条件（两版完全一致）——
const NETWORK = {
  name: 'Fast 4G (throttled)',
  offline: false,
  downloadThroughput: Math.round((1.6 * 1024 * 1024) / 8), // 1.6 Mbps ≈ 200 KB/s
  uploadThroughput: Math.round((750 * 1024) / 8),
  latency: 150,
};
const CPU_THROTTLE_RATE = 4; // 4 倍降速
const RUNS = 5;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

function startServer() {
  return new Promise((resolveServer) => {
    const server = createServer(async (req, res) => {
      let pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const file = resolve(distDir, `.${pathname}`);
      if (!file.startsWith(distDir) || !existsSync(file)) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      try {
        const body = await readFile(file);
        res.setHeader('Content-Type', MIME[extname(file)] || 'application/octet-stream');
        res.end(body);
      } catch {
        res.statusCode = 500;
        res.end('error');
      }
    });
    server.listen(0, '127.0.0.1', () => resolveServer(server));
  });
}

// 注入每个页面：统一采集性能标记、绘制、解析、界面变动、焦点与资源传输
const INIT_SCRIPT = `
window.__expandedAt = null;
window.__collapseAt = null;
window.__clickEvents = [];
window.__focusEvents = [];
window.__parseEvents = [];
window.__marks = {};

new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (entry.name.startsWith('island:') || entry.name.startsWith('entry:') || entry.name.startsWith('queue:')) {
      window.__marks[entry.name] = entry.startTime;
    }
  }
}).observe({ type: 'mark', buffered: true });

new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (entry.name === 'first-contentful-paint') window.__fcp = entry.startTime;
  }
}).observe({ type: 'paint', buffered: true });

new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) window.__lcp = entry.startTime;
}).observe({ type: 'largest-contentful-paint', buffered: true });

new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    window.__parseEvents.push({
      url: entry.name.split('/').pop(),
      start: entry.startTime,
      duration: entry.duration,
    });
  }
}).observe({ entryTypes: ['script'] });

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-risk-toggle]')) {
    window.__clickEvents.push({ at: performance.now() });
  }
}, true);

document.addEventListener('focusin', (e) => {
  if (e.target.closest('[data-risk-toggle]')) {
    window.__focusEvents.push({ at: performance.now() });
  }
}, true);

function watchPanel() {
  // rAF 边沿触发：不依赖具体节点身份，注水重建子树也能采到；每次 隐藏→显示 记一次展开
  let wasHidden = null;
  const tick = () => {
    const panel = document.querySelector('[data-risk-panel]');
    if (panel) {
      if (wasHidden === true && !panel.hidden) {
        window.__expandedAt = performance.now(); // 每次重新展开都刷新
      }
      if (wasHidden === false && panel.hidden) {
        window.__collapseAt = performance.now();
      }
      wasHidden = panel.hidden;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
watchPanel();

window.__resourceSummary = () => {
  const nav = performance.getEntriesByType('navigation')[0] || {};
  const js = performance
    .getEntriesByType('resource')
    .filter((r) => r.name.endsWith('.js'))
    .map((r) => ({
      file: r.name.split('/').pop(),
      transferBytes: r.transferSize,
      decodedBytes: r.decodedBodySize,
      durationMs: Math.round(r.duration),
      startMs: Math.round(r.startTime),
    }));
  const total = js.reduce(
    (acc, r) => ({
      transferBytes: acc.transferBytes + r.transferBytes,
      decodedBytes: acc.decodedBytes + r.decodedBytes,
    }),
    { transferBytes: 0, decodedBytes: 0 },
  );
  return {
    domContentLoaded: nav.domContentLoadedEventEnd ?? null,
    loadEvent: nav.loadEventEnd ?? null,
    responseEnd: nav.responseEnd ?? null,
    jsResources: js,
    totalJsTransferBytes: total.transferBytes,
    totalJsDecodedBytes: total.decodedBytes,
  };
};
`;

async function newContextPage(browser, baseURL) {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  // 注意：CDP session 必须在整个页面生命周期内保持连接，detach 会撤销降速
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', NETWORK);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE_RATE });
  await page.addInitScript(INIT_SCRIPT);
  return { context, page };
}

async function collect(page) {
  const base = await page.evaluate(() => ({
    fcp: window.__fcp ?? null,
    lcp: window.__lcp ?? null,
    expandedAt: window.__expandedAt,
    collapseAt: window.__collapseAt,
    clicks: window.__clickEvents,
    focuses: window.__focusEvents,
    marks: window.__marks,
    parsed: window.__parseEvents,
    panelHidden: document.querySelector('[data-risk-panel]')?.hidden,
    ariaExpanded: document.querySelector('[data-risk-toggle]')?.getAttribute('aria-expanded'),
    hash: location.hash,
    hydrated: document.getElementById('root')?.dataset.hydrated === 'true',
    focusedIsToggle: document.activeElement?.hasAttribute('data-risk-toggle') ?? false,
  }));
  base.resources = await page.evaluate(() => window.__resourceSummary());
  return base;
}

function median(values) {
  const sorted = values.filter((v) => v != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.floor(sorted.length / 2)];
}

// 场景 A：导航后立即点击（复现“正文已出、按键没响应”的最早一次点击）
async function scenarioEarliestClick(browser, baseURL, path, variant) {
  const { context, page } = await newContextPage(browser, baseURL);
  await page.goto(path, { waitUntil: 'commit' });
  // 按钮在 SSR HTML 里，DOM 一解析到就点击 —— 用户能做出的最早点击
  await page.locator('[data-risk-toggle]').waitFor({ state: 'attached' });
  await page.locator('[data-risk-toggle]').click();
  const clickAt = await page.evaluate(() => window.__clickEvents[0]?.at ?? null);
  // lazy：等展开兑现；eager：点击发生在注水前且无排队，永远不会展开，注水完成即可结束等待
  await page
    .waitForFunction(
      (isLazy) =>
        isLazy
          ? window.__expandedAt != null
          : document.getElementById('root')?.dataset.hydrated === 'true',
      variant === 'lazy',
      { timeout: 20000 },
    )
    .catch(() => {});
  await page.waitForTimeout(300);
  const data = await collect(page);
  await context.close();
  return { scenario: 'earliest-click', path, variant, clickAt, ...data };
}

// 场景 B：深链直接打开 #sec-risk
async function scenarioDeepLink(browser, baseURL, path) {
  const { context, page } = await newContextPage(browser, baseURL);
  await page.goto(path, { waitUntil: 'load' });
  await page
    .waitForFunction(() => window.__expandedAt != null, null, { timeout: 20000 })
    .catch(() => {});
  await page.waitForTimeout(300);
  const data = await collect(page);
  await context.close();
  return { scenario: 'deep-link', path, ...data };
}

// 场景 C：bfcache 在本测量环境下不可用 —— CDP Network.enable 会让 Chrome 禁用 bfcache，
// goBack 会变成完整重载而非页面冻结恢复。真实 bfcache 行为由 scripts/verify-bfcache.mjs
// 在不挂 CDP 的浏览器里单独验证。
function bfcacheNotTestable(path) {
  return {
    scenario: 'bfcache',
    path,
    skipped: true,
    reason: 'CDP Network.enable 禁用 bfcache；改用 npm run verify:bfcache 验证',
  };
}

// 场景 D：注水完成后再点（对照按钮已响应时的点击延迟）
async function scenarioPostHydrationClick(browser, baseURL, path, variant) {
  const { context, page } = await newContextPage(browser, baseURL);
  await page.goto(path, { waitUntil: 'load' });

  if (variant === 'eager') {
    // 对照版：首屏即注水，直接等就绪
    await page
      .waitForFunction(
        () => document.getElementById('root')?.dataset.hydrated === 'true',
        null,
        { timeout: 20000 },
      )
      .catch(() => {});
  } else {
    // 延迟版：island 按需加载，先点一次把它激活（这次点击由排队兑现）
    await page.locator('[data-risk-toggle]').click();
    await page
      .waitForFunction(
        () => document.getElementById('root')?.dataset.hydrated === 'true',
        null,
        { timeout: 20000 },
      )
      .catch(() => {});
    // 再收起，制造一个干净的折叠态，随后测量“已响应状态下”的第二次点击
    await page.locator('[data-risk-toggle]').click();
    await page.waitForFunction(() => document.querySelector('[data-risk-panel]').hidden, null, {
      timeout: 5000,
    }).catch(() => {});
  }

  // 在页面内同步派发并计时：记录真实点击时刻，rAF 轮询到面板可见即返回，
  // 不受跨进程调度或“收起→展开”边沿间隔过短的影响
  const measured = await page.evaluate(() => {
    return new Promise((resolve) => {
      const toggle = document.querySelector('[data-risk-toggle]');
      const clickAt = performance.now();
      toggle.click();
      const start = performance.now();
      const check = () => {
        const panel = document.querySelector('[data-risk-panel]');
        if (panel && !panel.hidden) {
          resolve({ clickAt, expandedAt: performance.now(), latency: performance.now() - start });
        } else if (performance.now() - start > 5000) {
          resolve({ clickAt, expandedAt: null, latency: null });
        } else {
          requestAnimationFrame(check);
        }
      };
      requestAnimationFrame(check);
    });
  });
  const data = await collect(page);
  await context.close();
  return {
    scenario: 'post-hydration-click',
    path,
    variant,
    clickAt: measured.clickAt,
    postClickLatency: measured.latency,
    ...data,
    // 用本次点击的真实展开时刻覆盖全局轮询值，避免拿到上一次展开的残留
    expandedAt: measured.expandedAt,
  };
}

function summarizeRuns(runs) {
  const first = runs[0] || {};
  return {
    runs,
    median: {
      fcp: median(runs.map((r) => r.fcp)),
      lcp: median(runs.map((r) => r.lcp)),
      clickAt: median(runs.map((r) => r.clickAt)),
      expandedAt: median(runs.map((r) => r.expandedAt)),
      clickToExpand: median(
        runs.map((r) =>
          r.clickAt != null && r.expandedAt != null ? r.expandedAt - r.clickAt : null,
        ),
      ),
      fcpToExpand: median(
        runs.map((r) => (r.fcp != null && r.expandedAt != null ? r.expandedAt - r.fcp : null)),
      ),
      hydratedMark: median(runs.map((r) => r.marks?.['island:hydrated'] ?? null)),
      loadStartMark: median(runs.map((r) => r.marks?.['island:load-start'] ?? null)),
      loadEndMark: median(runs.map((r) => r.marks?.['island:load-end'] ?? null)),
      // 场景 D 的页面内点击延迟（注水后按钮已响应，应是个位数/几十毫秒）
      postClickLatency: median(runs.map((r) => r.postClickLatency ?? null)),
      honored: first.panelHidden === false,
      queuedClickCount: first.clicks?.length ?? null,
      totalJsTransferBytes: first.resources?.totalJsTransferBytes ?? null,
      totalJsDecodedBytes: first.resources?.totalJsDecodedBytes ?? null,
    },
  };
}

async function main() {
  if (!existsSync(distDir)) {
    console.error('缺少 dist/，请先运行 npm run build');
    process.exit(1);
  }
  const server = await startServer();
  const port = server.address().port;
  const baseURL = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ headless: true });

  const variants = [
    { name: 'eager', path: '/pages/eager/' },
    { name: 'lazy', path: '/pages/lazy/' },
  ];

  const report = {
    conditions: {
      network: NETWORK.name,
      latencyMs: NETWORK.latency,
      downloadKbps: Math.round(NETWORK.downloadThroughput / 128),
      cpuThrottleRate: CPU_THROTTLE_RATE,
      runsPerCell: RUNS,
      userAgent: await browser.version(),
    },
    variants: {},
    functional: {},
  };

  for (const v of variants) {
    process.stdout.write(`\n[${v.name}] 场景 A 最早点击 ×${RUNS} …`);
    const aRuns = [];
    for (let i = 0; i < RUNS; i++) {
      aRuns.push(await scenarioEarliestClick(browser, baseURL, v.path, v.name));
      process.stdout.write(' ✓');
    }
    process.stdout.write(`\n[${v.name}] 场景 D 注水后点击 ×${RUNS} …`);
    const dRuns = [];
    for (let i = 0; i < RUNS; i++) {
      dRuns.push(await scenarioPostHydrationClick(browser, baseURL, v.path, v.name));
      process.stdout.write(' ✓');
    }
    report.variants[v.name] = {
      earliestClick: summarizeRuns(aRuns),
      postHydrationClick: summarizeRuns(dRuns),
    };
  }

  process.stdout.write('\n功能验证：深链 / bfcache / 只展开一次 …');
  report.functional.eagerDeepLink = await scenarioDeepLink(browser, baseURL, '/pages/eager/#sec-risk');
  report.functional.lazyDeepLink = await scenarioDeepLink(browser, baseURL, '/pages/lazy/#sec-risk');
  report.functional.lazyBfcache = bfcacheNotTestable('/pages/lazy/');
  report.functional.eagerBfcache = bfcacheNotTestable('/pages/eager/');

  const lazyA = report.variants.lazy.earliestClick.runs[0];
  const eagerA = report.variants.eager.earliestClick.runs[0];
  report.functional.singleExpandGuard = {
    lazy: {
      queuedClickCount: lazyA.clicks.length,
      honoredAndExpanded: lazyA.panelHidden === false,
      ariaExpanded: lazyA.ariaExpanded,
      hashAfter: lazyA.hash,
      focusedIsToggle: lazyA.focusedIsToggle,
    },
    eager: {
      clickCount: eagerA.clicks.length,
      expanded: eagerA.panelHidden === false,
      note: '对照版无排队脚本，注水前的点击发生在未注水按钮上，React 不会收到该事件',
    },
  };
  process.stdout.write(' ✓\n');

  await browser.close();
  server.close();

  const outFile = resolve(outDir, 'timing-report.json');
  writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log('\n测量报告已写入:', outFile);
  printConsoleSummary(report);
}

function printConsoleSummary(r) {
  const fmt = (v) => (v == null ? '—' : Math.round(v));
  const row = (m) => ({
    FCP: fmt(m.fcp),
    LCP: fmt(m.lcp),
    点击时刻: fmt(m.clickAt),
    展开时刻: fmt(m.expandedAt),
    '点击→展开(ms)': fmt(m.clickToExpand),
    'FCP→展开(ms)': fmt(m.fcpToExpand),
    '注水后点击延迟(ms)': fmt(m.postClickLatency),
    注水完成: fmt(m.hydratedMark),
    已兑现: m.honored ? '是' : '否',
  });
  for (const name of ['eager', 'lazy']) {
    console.log(`\n=== ${name} · 最早点击（中位数，单位 ms）===`);
    console.table(row(r.variants[name].earliestClick.median));
    console.log(`=== ${name} · 注水后点击（中位数，单位 ms）===`);
    console.table(row(r.variants[name].postHydrationClick.median));
    const res = r.variants[name].earliestClick.runs[0].resources;
    console.log(
      `[${name}] 首屏 JS 实际传输 ${(res.totalJsTransferBytes / 1024).toFixed(1)} KiB / ` +
        `解码后 ${(res.totalJsDecodedBytes / 1024).toFixed(1)} KiB，共 ${res.jsResources.length} 个 JS`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
