// 真实浏览器端到端验证（Playwright 驱动本机缓存的 Chromium）：
//   A. 首屏脚本 <100KB、复盘资源零请求、输入可用时刻已记录
//   B. 慢链路加载复盘期间以 4 箱/秒录入，P95 ≤ 120ms，回执归属当前班次
//   C. 加载中切班 / 退出：旧流被 abort，迟到事件不覆盖新班次，旧场景不恢复
//   D. 重访 v2：独立构建打开，复盘资源哈希与 v1 不同，测量条件跨版本保留
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readdir } from 'node:fs/promises';

const BASE = process.env.BASE_URL ?? 'http://localhost:5177';
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function findChromium() {
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  const dirs = readdirSync(root)
    .filter((d) => d.startsWith('chromium-') && !d.includes('headless'))
    .sort();
  for (let i = dirs.length - 1; i >= 0; i--) {
    // 兼容两种缓存布局：新版 Google Chrome for Testing.app / 旧版 Chromium.app
    const entries = await readdir(join(root, dirs[i]), { recursive: true }).catch(() => []);
    const exe = entries
      .filter((p) => /(Contents\/MacOS\/(Chromium|Google Chrome for Testing))$/.test(p))
      .map((p) => join(root, dirs[i], p))
      .find((p) => existsSync(p));
    if (exe) return exe;
  }
  throw new Error('未找到缓存的 Chromium');
}

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      /* 等待启动 */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('服务未就绪');
}

// 干净进入复盘页：同 URL（含 hash）的 goto 不会刷新文档，必须显式 reload，
// 否则上一个加载中的复盘视图还活着，开始按钮处于 hidden 状态。
async function openReviewPage(page, variant) {
  await page.goto(`${BASE}/${variant}/#/review`, { waitUntil: 'networkidle' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.review-view select');
}

function setProfile(page, profile) {
  return page.evaluate((p) => {
    const sels = document.querySelectorAll('.review-view select');
    sels[1].value = p;
    sels[1].dispatchEvent(new Event('change'));
  }, profile);
}

const server = spawn('node', ['server/server.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
await waitForServer(`${BASE}/api/shifts`);

const browser = await chromium.launch({ executablePath: await findChromium(), headless: true });

try {
  // ---------- A. v1 首屏 ----------
  const ctx = await browser.newContext({ acceptEncoding: 'gzip' });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));

  await page.goto(`${BASE}/v1/#/sort`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.scan-input:not([disabled])');

  const api = await page.evaluate(() => window.__WS_STATION__);
  check('A1 输入可用时刻已记录且 <1000ms', api.interactiveTs > 0 && api.interactiveTs < 1000,
    `interactiveTs=${api.interactiveTs.toFixed(1)}ms`);

  const firstScreen = await page.evaluate(() =>
    performance.getEntriesByType('resource')
      .filter((e) => e.initiatorType === 'script')
      .map((e) => ({ name: e.name.split('/').pop(), transfer: e.transferSize, decoded: e.decodedBodySize })),
  );
  const isReviewAsset = (name) => /three|worker|review/i.test(name) || name.startsWith('view-');
  const reviewOnFirstScreen = firstScreen.filter((r) => isReviewAsset(r.name));
  check('A2 首屏无复盘专用脚本/数据请求', reviewOnFirstScreen.length === 0,
    reviewOnFirstScreen.map((r) => r.name).join(',') || '0 条');
  const entryBytes = firstScreen.filter((r) => !isReviewAsset(r.name))
    .reduce((s, r) => s + r.transfer, 0);
  check('A3 首屏脚本压缩传输 ≤100KB', entryBytes <= 100 * 1024, `${(entryBytes / 1024).toFixed(2)} KB`);

  const bootLine = await page.textContent('#boot-line');
  check('A4 页面展示本次访问输入可用时刻', /输入可用/.test(bootLine ?? ''), bootLine ?? '');

  // ---------- B. 慢链路加载 + 4 箱/秒录入 ----------
  await openReviewPage(page, 'v1');
  await page.selectOption('.review-view select:first-of-type', 'S20261212-A');
  await setProfile(page, 'slow');
  await page.click('#rv-start');
  await page.waitForSelector('.progress-text');

  // 4 箱/秒，持续 20 秒 = 80 个箱号，覆盖整个慢链路下载窗口
  const measured = [];
  for (let i = 0; i < 80; i++) {
    const t0 = Date.now();
    const latency = await page.evaluate(async (n) => {
      const id = 'BX' + String(20_000_000 + n);
      return window.__WS_STATION__.submit(id);
    }, i);
    measured.push(latency);
    const wait = 250 - (Date.now() - t0);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  const sorted = [...measured].sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
  check('B1 慢链路加载期间 P95 录入→可见 ≤120ms', p95 <= 120,
    `P95=${p95.toFixed(1)}ms, max=${Math.max(...measured).toFixed(1)}ms, n=${measured.length}`);

  const shiftInfo = await page.evaluate(() => ({
    shift: window.__WS_STATION__.shiftId(),
    last: window.__WS_STATION__.lastReceipt(),
    samples: window.__WS_STATION__.getSamples(),
  }));
  check('B2 回执与箱号全部属于当前班次',
    shiftInfo.last?.shiftId === shiftInfo.shift && shiftInfo.samples >= 80,
    `shift=${shiftInfo.shift}, receiptShift=${shiftInfo.last?.shiftId}, samples=${shiftInfo.samples}`);

  // ---------- C. 加载中切班，旧流必须 abort，迟到事件被拦截 ----------
  // edge 画像下 4.2 万箱数据传输需 30 秒以上，确保切班发生在流仍然活跃时
  await openReviewPage(page, 'v1');
  await page.selectOption('.review-view select:first-of-type', 'S20261212-A');
  await setProfile(page, 'edge');
  await page.click('#rv-start');
  // 等数据流确实开始下载（进度条出现宽度），再切班
  await page.waitForFunction(
    () => parseFloat(document.querySelector('.progress-fill')?.style.width ?? '0') > 0,
    { timeout: 10000 },
  );
  await page.selectOption('.review-view select:first-of-type', 'S20261211-B');
  const epochText1 = await page.textContent('.epoch-line');
  check('C1 切班后视图切换到新会话（epoch 递增）', /epoch=2/.test(epochText1 ?? ''), epochText1 ?? '');

  // 旧会话 abort 后的迟到回调到达，应被拦在“迟到事件”区而不是写入新班次
  await page.waitForFunction(
    () => /晚到|迟到|stale|已失效|已丢弃/i.test(document.querySelector('.stale-line')?.textContent ?? ''),
    { timeout: 8000 },
  );
  const staleText = (await page.textContent('.stale-line')) ?? '';
  const epochAfterStale = (await page.textContent('.epoch-line')) ?? '';
  check('C2 旧会话迟到事件被拦截且未写入新班次',
    /晚到|迟到|stale|已失效|已丢弃/i.test(staleText) && /epoch=2/.test(epochAfterStale) && /S20261211-B/.test(epochAfterStale),
    staleText.replace(/\s+/g, ' ').slice(0, 120));

  const scanDuringSwitch = await page.evaluate(async () => {
    const before = window.__WS_STATION__.shiftId();
    const r = await window.__WS_STATION__.submit('BX30000001');
    return { before, receipt: window.__WS_STATION__.lastReceipt(), latency: r };
  });
  check('C3 切班过程中扫码仍可用且回执归属当前班次',
    scanDuringSwitch.receipt?.shiftId === scanDuringSwitch.before,
    `latency=${scanDuringSwitch.latency.toFixed(1)}ms`);

  // ---------- C2b. 退出复盘，后台无残留工作 ----------
  await page.click('#rv-exit');
  await page.waitForTimeout(500);
  const afterExit = await page.evaluate(() => {
    const canvases = document.querySelectorAll('canvas').length;
    const workers = performance.getEntriesByType('resource').filter((e) => /worker/i.test(e.name)).length;
    return { canvases, workers };
  });
  check('C4 退出后 WebGL 画布已回收', afterExit.canvases === 0, `canvas=${afterExit.canvases}`);

  // 退出后继续扫码，确认外壳输入能力不依赖复盘视图
  const afterExitScan = await page.evaluate(async () => window.__WS_STATION__.submit('BX40000002'));
  check('C5 退出复盘后扫码仍即时回执', afterExitScan <= 120, `${afterExitScan.toFixed(1)}ms`);

  // 小班次完整加载 → 三维场景实际渲染
  await openReviewPage(page, 'v1');
  await page.selectOption('.review-view select:first-of-type', 'S20261212-DEMO');
  await setProfile(page, 'lan');
  await page.click('#rv-start');
  await page.waitForSelector('.stage canvas', { timeout: 20000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('.stats-line');
    return el && /可见/.test(el.textContent ?? '');
  }, { timeout: 20000 });
  await page.click('.playback button');
  await page.waitForTimeout(1500);
  const statsText = (await page.textContent('.stats-line')) ?? '';
  const m = statsText.match(/可见\s*([\d,]+)\s*\/\s*([\d,]+)/);
  const visible = m ? Number(m[1].replace(/,/g, '')) : 0;
  check('C6 几万箱三维堆放可渲染并回放', visible > 0, statsText);

  // 资源记录抽屉
  await page.click('#perf-toggle');
  await page.waitForSelector('.perf-table');
  const perfSummary = (await page.textContent('.perf-body')) ?? '';
  check('C7 页面可查看浏览器资源记录与长任务统计', /长任务/.test(perfSummary) && /首屏脚本压缩传输/.test(perfSummary));

  // ---------- D. 重访 v2 独立构建 ----------
  // 先在 v1 保存测量条件
  await page.evaluate(() => {
    localStorage.setItem('ws-station:conditions', JSON.stringify({
      device: '主管工位 · 主屏', linkProfile: 'edge', cpuThrottle: '4× 降速',
      note: '跨版本对比测试', updatedAt: Date.now(),
    }));
  });
  // 同一浏览器存储分区内新开页面访问 v2 —— 对应真实浏览器重访，localStorage 同源共享
  const page2 = await ctx.newPage();
  await page2.goto(`${BASE}/v2/#/sort`, { waitUntil: 'networkidle' });
  await page2.waitForSelector('.scan-input');
  const api2 = await page2.evaluate(() => window.__WS_STATION__);
  check('D1 v2 构建独立打开且版本标记不同', api2.variant === 'v2' && api2.version !== api.version,
    `v2=${api2.version} marker=${api2.reviewMarker}`);
  const condKept = await page2.evaluate(() => JSON.parse(localStorage.getItem('ws-station:conditions') ?? '{}'));
  check('D2 测量条件跨构建版本保留', condKept.note === '跨版本对比测试' && condKept.linkProfile === 'edge',
    JSON.stringify(condKept));

  await openReviewPage(page2, 'v2');
  await page2.selectOption('.review-view select:first-of-type', 'S20261212-DEMO');
  await setProfile(page2, 'lan');
  await page2.click('#rv-start');
  await page2.waitForSelector('.stage canvas', { timeout: 20000 });
  check('D3 v2 变化后的复盘资源可正确打开并渲染', (await page2.locator('.stage canvas').count()) === 1);

  const appReview = (variant) =>
    readdirSync(`dist/${variant}/assets`)
      .filter((f) => /worker/i.test(f) || (f.startsWith('view-') && f.endsWith('.js')))
      .sort();
  const stripHash = (f) => f.replace(/-[A-Za-z0-9_-]{8}\./, '.');
  const v1Assets = appReview('v1');
  const v2Assets = appReview('v2');
  check('D4 两版本应用侧复盘资源哈希不同但类型对应',
    JSON.stringify(v1Assets.map(stripHash)) === JSON.stringify(v2Assets.map(stripHash)) &&
      JSON.stringify(v1Assets) !== JSON.stringify(v2Assets),
    `v1=${v1Assets.join(',')} | v2=${v2Assets.join(',')}`);

  // v2 上同样跑一轮录入，确认两个构建都满足延迟
  await page2.goto(`${BASE}/v2/#/sort`, { waitUntil: 'networkidle' });
  const lat2 = [];
  for (let i = 0; i < 40; i++) {
    lat2.push(await page2.evaluate((n) => window.__WS_STATION__.submit('BX' + String(30_000_000 + n)), i));
    await new Promise((r) => setTimeout(r, 250));
  }
  const p95v2 = [...lat2].sort((a, b) => a - b)[Math.ceil(0.95 * lat2.length) - 1];
  check('D5 v2 构建 P95 录入→可见 ≤120ms', p95v2 <= 120, `P95=${p95v2.toFixed(1)}ms`);

  check('E 全程无页面脚本异常', pageErrors.length === 0, pageErrors.join('; '));

  await ctx.close();
} finally {
  await browser.close();
  server.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  console.log('失败项:', failed.map((f) => f.name).join('; '));
  process.exit(1);
}
