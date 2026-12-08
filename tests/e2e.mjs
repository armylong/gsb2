#!/usr/bin/env node
/**
 * 用本机 Chrome（真实浏览器 + 真实鼠标/点击）跑两段操作，并补充目录优先级与
 * 失败恢复的观测：
 *
 *  A. 快速掠过：真实鼠标依次划过三个入口（每处 80 ms），观察预热下载与未使用字节，
 *     对比“划过即下载 / 停留后预热·限额 / 关闭预热”。
 *  B. 停留再点击：停在“校准说明”直到预热完成，点击进入，测点击→内容可见时间；
 *     另在慢网下对比“关闭预热”的点击耗时。
 *  C. 重叠点击：划过“安装说明”约 300 ms（预热已开始传输）后立即点击，
 *     验证同一资源只下载一次（网络请求次数 = 1）。
 *  D. 预热失败 → 点击恢复：让校准 data.json 的预热请求返回 503，点击后应恢复。
 *  E. 目录优先：预热进行中重新加载目录，测目录首屏加载时间；点击后测“加载状态
 *     可见”的延迟。
 *
 * 网速由 server.js 的共享令牌桶模拟（目录 p0 / 用户 p1 / 预热 p2），浏览器按真实
 * TCP 接收；不是 Playwright 的 CDP 限速，因此换浏览器或本机重放都一致。
 */
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const resultsDir = join(root, 'results');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:48999';
const CHROME = process.env.CHROME_PATH
  || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const DOC_IDS = ['install', 'calibration', 'maintenance'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init) {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}
const setNet = (mode) => api('/__net', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
});
const setFault = (payload) => api('/__fault', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
});

async function openCatalog(browser, { strategy, net }) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => {
    try { sessionStorage.clear(); } catch { /* ignore */ }
  });
  await page.goto(`${BASE}/?strategy=${strategy}&net=${net}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 20000 });
  await page.waitForFunction(() => window.__labReady === true, null, { timeout: 20000 });
  await resetStats(page);
  await page.goto(`${BASE}/?strategy=${strategy}&net=${net}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 20000 });
  await page.waitForFunction(() => window.__labReady === true, null, { timeout: 20000 });
  await wait(250);
  return { context, page };
}

async function resetStats(page) {
  await page.evaluate(() => navigator.serviceWorker.controller?.postMessage({ type: 'RESET' }));
  await wait(500);
}

async function getStats(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (ev) => {
      if (ev.data?.type === 'STATS') resolve(ev.data.stats);
    };
    navigator.serviceWorker.controller.postMessage({ type: 'GET_STATS' }, [ch.port2]);
    setTimeout(() => resolve(null), 5000);
  }));
}

async function settle(page, maxMs, quietMs = 600) {
  const start = Date.now();
  let lastBytes = -1;
  let quietSince = Date.now();
  let stats = null;
  while (Date.now() - start < maxMs) {
    stats = await getStats(page);
    if (!stats) { await wait(150); continue; }
    if (stats.downloadedBytes !== lastBytes) {
      lastBytes = stats.downloadedBytes;
      quietSince = Date.now();
    }
    if (stats.prewarmPending === 0 && Date.now() - quietSince >= quietMs) break;
    await wait(150);
  }
  return stats;
}

function summarize(stats) {
  if (!stats) return {};
  return {
    downloadedBytes: stats.downloadedBytes,
    prewarmBytes: stats.prewarmBytes,
    userBytes: stats.userBytes,
    wastedBytes: stats.wastedBytes,
    cacheHits: stats.cacheHits,
    cacheHitBytes: stats.cacheHitBytes,
    prewarmFetches: stats.prewarmFetches,
    userRequests: stats.userRequests,
    prewarmFailures: stats.prewarmFailures,
    recovered: stats.recovered,
    duplicateNetwork: stats.duplicateNetwork,
    peakPrewarm: stats.peakPrewarm,
    queuePeak: stats.queuePeak,
    acceptedBytes: stats.acceptedBytes,
    networkAttempts: stats.networkAttempts,
    assetState: stats.assetState,
  };
}

async function rowCenter(page, id) {
  const box = await page.locator(`#row-${id}`).boundingBox();
  if (!box) throw new Error(`row ${id} not visible`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function mouseSweep(page, dwellMs) {
  for (const id of DOC_IDS) {
    const pt = await rowCenter(page, id);
    await page.mouse.move(pt.x, pt.y, { steps: 3 });
    await wait(dwellMs);
  }
  await page.mouse.move(20, 20);
}

async function measureHoverDwell(page, id) {
  await page.hover(`#row-${id}`);
  return Date.now();
}

/* 点击 → 内容可见。占位文案在“页面 HTML 已到达、数据未到”时出现；
 * 若整页命中缓存/预热，占位可能一闪而过，测不到就记 null，但总耗时仍可测。 */
async function timedClick(page, docId, { nav = true } = {}) {
  const navStart = Date.now();
  // 上一页残留的 __doc 会让就绪判断误判；点击前先清掉。
  await page.evaluate(() => { try { delete window.__doc; } catch { /* ignore */ } });
  const loadingMark = { at: null };
  const waitLoading = page.waitForFunction(
    () => {
      const n = document.querySelector('#loading-note');
      return n && !n.hidden && n.textContent.includes('正在读取');
    },
    null, { timeout: 15000, polling: 50 },
  ).then(() => { loadingMark.at = Date.now(); }).catch(() => {});
  if (!nav) {
    await page.click(`#row-${docId}`, { noWaitAfter: true });
    await page.waitForFunction(() => window.__doc?.ready?.() === true, null, { timeout: 30000 });
    return {
      domMs: null,
      loadingVisibleMs: null,
      clickToVisibleMs: Date.now() - navStart,
      readyAtDocMs: await page.evaluate(() => Number(document.documentElement.dataset.readyAt || 0)),
    };
  }
  const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 });
  const readyPromise = page.waitForFunction(() => window.__doc?.ready?.() === true, null, { timeout: 30000, polling: 30 });
  await page.click(`#row-${docId}`, { noWaitAfter: true });
  await navPromise;
  const domAt = Date.now();
  // 占位与就绪两个事件并发等待：命中缓存时占位可能根本不出现，不能为它死等。
  await Promise.race([waitLoading, readyPromise]);
  await readyPromise;
  const visibleAt = Date.now();
  const shownAt = await page.evaluate(() => window.__doc?.shownAt?.() || 0);
  // shownAt 是说明页模块执行时刻的绝对时间；换算成相对点击的延迟。
  const loadingVisibleMs = loadingMark.at
    ? loadingMark.at - navStart
    : (shownAt ? Math.max(0, shownAt - navStart) : null);
  return {
    domMs: domAt - navStart,
    loadingVisibleMs,
    clickToVisibleMs: visibleAt - navStart,
    readyAtDocMs: await page.evaluate(() => Number(document.documentElement.dataset.readyAt || 0)),
  };
}

/* ---------- A. 快速掠过 ---------- */
async function runSweep(makeBrowser, strategy, net, dwellMs) {
  const browser = await makeBrowser();
  const { context, page } = await openCatalog(browser, { strategy, net });
  await mouseSweep(page, dwellMs);
  // 预热限额模式下，最后一项任务可能因限额留在队列里；等稳定后读取即可。
  const stats = await settle(page, net === 'fast' ? 10000 : 35000, 900);
  const rows = await page.evaluate(() => Object.fromEntries(
    ['install', 'calibration', 'maintenance'].map((id) => [
      id,
      {
        text: document.querySelector(`[data-state="${id}"]`)?.textContent,
        phase: document.querySelector(`[data-state="${id}"]`)?.dataset.phase,
      },
    ]),
  ));
  await page.screenshot({ path: join(resultsDir, 'screens', `sweep-${strategy}-${net}-${dwellMs}.png`) });
  await context.close();
  await browser.close();
  return { strategy, net, dwellMs, stats: summarize(stats), rows };
}

/* ---------- B. 停留再点击 ---------- */
async function runDwellClick(makeBrowser, strategy, net, { clickDoc = 'calibration', fault = null } = {}) {
  await setFault(fault ? { mode: 'prewarm-503', pattern: fault, count: 1 } : { clear: true });
  const browser = await makeBrowser();
  const { context, page } = await openCatalog(browser, { strategy, net });

  const hoverAt = Date.now();
  if (strategy !== 'off') {
    await page.hover(`#row-${clickDoc}`);
  }
  let prewarmStats = null;
  if (strategy !== 'off') {
    const deadline = Date.now() + (net === 'fast' ? 6000 : net === 'slow' ? 20000 : 30000);
    while (Date.now() < deadline) {
      const s = await getStats(page);
      const docStates = Object.entries(s?.assetState || {}).filter(([k]) => k.startsWith(`/docs/${clickDoc}/`));
      const allDone = docStates.length > 0 && docStates.every(([, st]) => ['ready', 'used', 'failed', 'aborted', 'skipped'].includes(st));
      if (s && allDone) {
        prewarmStats = s;
        break;
      }
      await wait(120);
    }
  }
  const hoverDwellMs = Date.now() - hoverAt;

  const timing = await timedClick(page, clickDoc);
  const afterStats = await getStats(page);
  const visible = await page.evaluate(() => ({
    h1: document.querySelector('h1')?.textContent,
    hasContent: !!document.querySelector('.block, .timeline, .board'),
    sourceHint: document.documentElement.dataset.readyAt,
  }));
  await page.screenshot({ path: join(resultsDir, 'screens', `click-${strategy}-${net}-${clickDoc}${fault ? '-fault' : ''}.png`) });
  await context.close();
  await browser.close();
  await setFault({ clear: true });
  return {
    strategy, net, clickDoc, fault, hoverDwellMs,
    prewarm: summarize(prewarmStats),
    afterClick: summarize(afterStats),
    timing,
    visible,
    attempts: afterStats?.networkAttempts?.[`/docs/${clickDoc}/data.json`] ?? null,
  };
}

/* ---------- C. 重叠点击 ---------- */
async function runOverlapClick(makeBrowser, net, { delayAfterStartMs = 60, label = '立即' } = {}) {
  const browser = await makeBrowser();
  const { context, page } = await openCatalog(browser, { strategy: 'intent', net });
  await page.hover('#row-install');
  // 真实重放：等预热真正开始传输（而不是固定等待 350 ms），再按指定延迟点击。
  const deadline = Date.now() + 6000;
  let before = null;
  while (Date.now() < deadline) {
    before = await getStats(page);
    if (before && (before.prewarmBytes > 0 || Object.values(before.assetState || {}).includes('warming'))) break;
    await wait(50);
  }
  await wait(delayAfterStartMs);
  before = await getStats(page); // 点击前重新取一次，准确记录已预热字节
  const timing = await timedClick(page, 'install');
  await wait(300);
  const after = await getStats(page);
  const downloadBefore = before?.downloadedBytes ?? 0;
  const downloadAfter = after?.downloadedBytes ?? 0;
  const visible = await page.evaluate(() => ({
    readyAt: document.documentElement.dataset.readyAt,
    h1: document.querySelector('h1')?.textContent,
    hasContent: !!document.querySelector('.block'),
  }));
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '');
  await page.screenshot({ path: join(resultsDir, 'screens', `overlap-${net}-${safeLabel || 'x'}.png`) });
  await context.close();
  await browser.close();
  return {
    net, label,
    timing,
    visible,
    attempts: after?.networkAttempts?.['/docs/install/data.json'] ?? null,
    prewarmBytesBeforeClick: before?.prewarmBytes ?? 0,
    downloadedAfterClick: downloadAfter - downloadBefore,
    duplicateNetwork: after?.duplicateNetwork ?? null,
  };
}

/* ---------- E. 目录优先级 ---------- */
async function runCatalogPriority(makeBrowser, net) {
  const results = [];
  for (const mode of ['off', 'eager']) {
    const browser = await makeBrowser();
    const { context, page } = await openCatalog(browser, { strategy: mode, net });
    if (mode === 'eager') {
      // 先触发三册预热，让预热流量处于饥饿状态
      await mouseSweep(page, 60);
      await wait(350);
    }
    // 重新进入目录时不再复用 openCatalog 的首次加载结果，单独计时
    const t0 = Date.now();
    await page.goto(`${BASE}/?strategy=${mode}&net=${net}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const domMs = Date.now() - t0;
    await page.waitForFunction(() => window.__labReady === true, null, { timeout: 30000 });
    const readyMs = Date.now() - t0;
    const stats = await getStats(page);
    const rowVisible = await page.locator('#row-calibration').isVisible();
    let timing;
    try {
      timing = await timedClick(page, 'calibration');
    } catch (err) {
      // 目录点击失败也要记录，而不是让整轮实测崩掉
      timing = { error: String(err.message || err), clickToVisibleMs: null, domMs: null, loadingVisibleMs: null };
    }
    await context.close();
    await browser.close();
    results.push({
      mode, net, domMs, catalogReadyMs: readyMs, rowVisible,
      prewarmActiveAtNav: !!stats && stats.prewarmPending > 0,
      prewarmPending: stats?.prewarmPending ?? null,
      clickTiming: timing,
    });
  }
  return results;
}

/* ---------- 失败注入 ---------- */
async function runFaultRecovery(makeBrowser, net) {
  return runDwellClick(makeBrowser, 'intent', net, {
    clickDoc: 'calibration',
    fault: '/docs/calibration/data.json',
  });
}

async function main() {
  await mkdir(join(resultsDir, 'screens'), { recursive: true });
  await setFault({ clear: true });
  await setNet('fast');

  const launch = () => chromium.launch({ executablePath: CHROME, headless: true });
  const probe = await launch();
  const chrome = probe.version();
  await probe.close();
  const makeBrowser = launch;
  const runs = { sweeps: [], dwellSweeps: [], clicks: [], overlap: [], fault: [], priority: [] };

  try {
    // A. 快速掠过（慢网）
    await setNet('slow');
    for (const strategy of ['eager', 'intent', 'off']) {
      runs.sweeps.push(await runSweep(makeBrowser, strategy, 'slow', 80));
    }
    // 停留较久再掠过：验证限额（第 3 册应被跳过）
    for (const strategy of ['eager', 'intent']) {
      runs.dwellSweeps.push(await runSweep(makeBrowser, strategy, 'slow', 420));
    }

    // B. 停留再点击（慢网 + 快速网对照）
    for (const strategy of ['eager', 'intent', 'off']) {
      runs.clicks.push(await runDwellClick(makeBrowser, strategy, 'slow'));
    }
    await setNet('fast');
    runs.clicks.push(await runDwellClick(makeBrowser, 'intent', 'fast'));

    // C. 重叠点击
    await setNet('slow');
    runs.overlap.push(await runOverlapClick(makeBrowser, 'slow', { delayAfterStartMs: 60, label: '刚开始传输' }));
    runs.overlap.push(await runOverlapClick(makeBrowser, 'slow', { delayAfterStartMs: 1500, label: '传输中段' }));

    // D. 预热失败 → 点击恢复
    runs.fault.push(await runFaultRecovery(makeBrowser, 'slow'));

    // E. 目录优先（预热进行中 vs 关闭预热）
    runs.priority.push(...await runCatalogPriority(makeBrowser, 'slow'));
  } finally {
    await setFault({ clear: true });
    await setNet('fast');
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const out = { generatedAt: stamp, base: BASE, chrome, runs };
  await writeFile(join(resultsDir, `run-${stamp}.json`), JSON.stringify(out, null, 2));
  await writeFile(join(resultsDir, 'latest.json'), JSON.stringify(out, null, 2));
  const md = toMarkdown(out);
  await writeFile(join(resultsDir, 'latest.md'), md);
  await writeFile(join(resultsDir, `run-${stamp}.md`), md);
  console.log(md);
  console.log('\n结果已写入 results/latest.json 与 results/latest.md');
}

const kB = (n) => (Number.isFinite(n) ? `${(n / 1024).toFixed(1)} KB` : '—');
const ms = (n) => (Number.isFinite(n) ? `${n} ms` : '—');

function toMarkdown(out) {
  const r = out.runs;
  const L = [];
  L.push('# 链接预热实测结果', '');
  L.push(`- 生成时间：${out.generatedAt}`);
  L.push(`- Chrome：${out.chrome}（真实浏览器，本机执行）`);
  L.push(`- 服务器：${out.base}；服务端共享令牌桶限速，优先级 p0 目录 / p1 用户 / p2 预热`);
  L.push('');

  L.push('## A. 快速掠过三个入口（慢网 48 KB/s；真实鼠标每处停留 80 ms）', '');
  L.push('| 策略 | 网络下载 | 其中预热 | 未使用字节 | 缓存命中 | 重复下载 | 并发峰值 | 队列峰值 | 行状态 |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const s of r.sweeps) {
    const st = s.stats || {};
    L.push(`| ${s.strategy} | ${kB(st.downloadedBytes)} | ${kB(st.prewarmBytes)} | ${kB(st.wastedBytes)} | ${st.cacheHits ?? 0} | ${st.duplicateNetwork ?? 0} | ${st.peakPrewarm ?? 0} | ${st.queuePeak ?? 0} | ${Object.entries(s.rows).map(([k, v]) => `${k}:${v.text}`).join('<br>')} |`);
  }
  L.push('');
  L.push('### A2. 每处停留 420 ms（超过 150 ms 触发阈值）', '');
  L.push('| 策略 | 预热下载 | 未使用字节 | 预算占用 | 并发峰值 | 队列峰值 | 行状态 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const s of r.dwellSweeps) {
    const st = s.stats || {};
    L.push(`| ${s.strategy} | ${kB(st.prewarmBytes)} | ${kB(st.wastedBytes)} | ${kB(st.acceptedBytes)} | ${st.peakPrewarm ?? 0} | ${st.queuePeak ?? 0} | ${Object.entries(s.rows).map(([k, v]) => `${k}:${v.text}`).join('<br>')} |`);
  }
  L.push('');

  L.push('## B. 停留在“校准说明”后点击（慢网）', '');
  L.push('| 策略 | 网络 | 预热下载 | 点击后新增下载 | 未使用字节 | 缓存命中字节 | 加载占位可见 ms | 点击→内容可见 ms | 页面内容 |');
  L.push('|---|---|---|---|---|---|---|---|---|');
  for (const c of r.clicks) {
    const p = c.prewarm || {}, a = c.afterClick || {};
    const extra = Math.max(0, (a.downloadedBytes || 0) - (p.downloadedBytes || 0));
    L.push(`| ${c.strategy} | ${c.net} | ${kB(p.prewarmBytes)} | ${kB(extra)} | ${kB(a.wastedBytes)} | ${kB(a.cacheHitBytes)} | ${ms(c.timing.loadingVisibleMs)} | ${ms(c.timing.clickToVisibleMs)} | ${c.visible.h1 || '—'} |`);
  }
  L.push('');

  L.push('## C. 预热与点击重叠（慢网；划过“安装说明”，预热开始后点击）', '');
  L.push('| 点击时机 | data.json 网络请求次数 | 点击→内容可见 ms | 预热已下载 | 点击后新增网络字节 | 重复下载项 |');
  L.push('|---|---|---|---|---|---|');
  for (const o of r.overlap) {
    L.push(`| ${o.label || '立即'} | ${o.attempts ?? '—'} | ${ms(o.timing.clickToVisibleMs)} | ${kB(o.prewarmBytesBeforeClick)} | ${kB(o.downloadedAfterClick)} | ${o.duplicateNetwork ?? '—'} |`);
  }
  L.push('');

  L.push('## D. 预热失败后点击恢复（校准 data.json 预热返回 503）', '');
  L.push('| 预热失败 | 恢复次数 | 点击→内容可见 ms | 页面内容 |');
  L.push('|---|---|---|---|');
  for (const f of r.fault) {
    const a = f.afterClick || {};
    L.push(`| ${a.prewarmFailures ?? '—'} | ${a.recovered ?? '—'} | ${ms(f.timing.clickToVisibleMs)} | ${f.visible.h1 || f.visible.hasContent ? '已恢复' : '未恢复'} |`);
  }
  L.push('');

  L.push('## E. 目录优先级（慢网，预热进行中重新加载目录）', '');
  L.push('| 场景 | 目录 DOM 就绪 ms | 目录可交互 ms | 导航时预热仍在传输 | 点击→内容可见 ms |');
  L.push('|---|---|---|---|---|');
  for (const p of r.priority) {
    const click = p.clickTiming.error ? `失败（${p.clickTiming.error}）` : ms(p.clickTiming.clickToVisibleMs);
    L.push(`| ${p.mode === 'eager' ? '预热占用带宽中' : '无预热（对照）'} | ${ms(p.domMs)} | ${ms(p.catalogReadyMs)} | ${p.prewarmActiveAtNav ? '是' : '否'} | ${click} |`);
  }
  L.push('');
  L.push('> 未使用字节 = 预热下载且页面从未真正请求过的字节；重复下载项应保持 0。');
  return L.join('\n');
}

main().catch((err) => { console.error(err); process.exit(1); });
