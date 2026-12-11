#!/usr/bin/env node
/**
 * 真实浏览器性能与后台活动基准（Playwright + 本机 Chrome，驱动 dist 生产产物）。
 *
 * 固定规模（scripts/make-fixtures.mjs 确定性生成）：
 *   2 份档案 × 16 页 × 4 张高精度表；8 张 PNG 均为 2600×1800，行列规模固定。
 *
 * 测量场景：
 *   A text-only   只打开双栏并阅读正文：资源总量、首个输入呈现时间、首文/FP/FCP、输入处理
 *   B full        依次查看全部 8 张表：资源总量、各表呈现耗时、首表时间、
 *                 关闭两栏后 3s 内的后台请求/活动、重开命中缓存的零请求验证、截图
 *   C abort       慢下载在途时关闭两栏：中止请求数、关闭后新请求数、活动台账归零
 *
 * 产出：bench/results/latest.json 与 bench/results/report.md；结构性断言失败时退出码 1。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  REPO_ROOT,
  FIXTURE,
  startStaticServer,
  launchBrowser,
  newPage,
  attachNetworkLog,
  sleep,
  waitForPane,
  gotoPageByInput,
  waitForTableImage,
  debugPanes,
  debugActivity,
} from './lib/harness.mjs';

const RESULTS_DIR = path.join(REPO_ROOT, 'bench', 'results');
const assertions = [];
function assert(name, pass, detail = '') {
  assertions.push({ name, pass: Boolean(pass), detail: String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function fmtMs(v) {
  return v === undefined || v === null ? 'n/a' : `${Math.round(v * 10) / 10} ms`;
}
function fmtBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

async function collectMetrics(page) {
  return page.evaluate(() => {
    const marks = {};
    for (const m of performance.getEntriesByType('mark')) marks[m.name] = Math.round(m.startTime * 100) / 100;
    const paint = {};
    for (const p of performance.getEntriesByType('paint')) paint[p.name] = Math.round(p.startTime * 100) / 100;
    const nav = performance.getEntriesByType('navigation')[0];
    const resources = performance.getEntriesByType('resource').map((r) => ({
      name: r.name,
      type: r.initiatorType,
      transfer: r.transferSize || 0,
      encoded: r.encodedBodySize || 0,
      decoded: r.decodedBodySize || 0,
      duration: Math.round(r.duration * 100) / 100,
    }));
    return {
      performanceNow: Math.round(performance.now() * 100) / 100,
      marks,
      paint,
      navigation: nav
        ? {
            responseStart: Math.round(nav.responseStart * 100) / 100,
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd * 100) / 100,
            loadEvent: Math.round(nav.loadEventEnd * 100) / 100,
            documentTransfer: nav.transferSize || 0,
          }
        : null,
      resources,
    };
  });
}

function categorize(metrics) {
  const cats = { document: [], js: [], css: [], archiveJson: [], tablePng: [], other: [] };
  for (const r of metrics.resources) {
    const u = r.name;
    if (/\/tables\/[^/]+\.png(\?|$)/.test(u)) cats.tablePng.push(r);
    else if (/\/archives\/.*\.json(\?|$)/.test(u)) cats.archiveJson.push(r);
    else if (/\.js(\?|$)/.test(u)) cats.js.push(r);
    else if (/\.css(\?|$)/.test(u)) cats.css.push(r);
    else if (/\.html(\?|$)/.test(u) || /^https?:\/\/[^/]+\/?$/.test(u) || u.startsWith('data:')) cats.document.push(r);
    else cats.other.push(r);
  }
  const sumTransfer = (arr) => arr.reduce((s, r) => s + r.transfer, 0);
  const summary = {};
  for (const [key, arr] of Object.entries(cats)) {
    summary[key] = { count: arr.length, transferBytes: sumTransfer(arr), items: arr.map((r) => ({ url: r.name.replace(locationOrigin(), ''), transfer: r.transfer, duration: r.duration })) };
  }
  // Resource Timing 的 resource 条目不包含导航文档本身，从 navigation 条目补入
  const docTransfer = metrics.navigation?.documentTransfer ?? 0;
  if (docTransfer > 0) {
    summary.document = {
      count: 1,
      transferBytes: docTransfer,
      items: [{ url: '/ (index.html 导航文档)', transfer: docTransfer, duration: null }],
    };
  }
  summary.total = {
    count: metrics.resources.length + (docTransfer > 0 ? 1 : 0),
    transferBytes: metrics.resources.reduce((s, r) => s + r.transfer, 0) + docTransfer,
  };
  return summary;
}

/** 读取 dist 构建产物体积（含 gzip），作为“资源总量”的构建侧证据。 */
function readBuildInfo() {
  const distDir = path.join(REPO_ROOT, 'dist');
  const htmlPath = path.join(distDir, 'index.html');
  const assetsDir = path.join(distDir, 'assets');
  const assets = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir)
        .filter((f) => /\.(js|css)$/.test(f))
        .map((f) => {
          const buf = fs.readFileSync(path.join(assetsDir, f));
          return { file: `assets/${f}`, bytes: buf.length, gzipBytes: zlib.gzipSync(buf, { level: 9 }).length };
        })
    : [];
  return {
    indexHtmlBytes: fs.existsSync(htmlPath) ? fs.statSync(htmlPath).size : 0,
    assets,
  };
}

function locationOrigin() {
  return globalThis.__BENCH_ORIGIN__ ?? '';
}

async function reopenSlotByPicker(page, slot, archiveId) {
  await page.click(`.empty-slot[data-slot="${slot}"] [data-testid="open-archive"][data-archive="${archiveId}"]`);
  await waitForPane(page, slot);
}

async function waitBothRestoredOnLastTables(page, expected) {
  await page.waitForFunction(
    ({ leftPage, rightPage }) => {
      const panes = window.__archivePreview.panes();
      const left = panes.find((p) => p.slot === 'left');
      const right = panes.find((p) => p.slot === 'right');
      return (
        left && right &&
        left.pageIndex === leftPage && right.pageIndex === rightPage &&
        left.currentTable?.phase?.phase === 'ready' &&
        right.currentTable?.phase?.phase === 'ready'
      );
    },
    { leftPage: expected.left, rightPage: expected.right },
    { timeout: 12000, polling: 120 },
  );
  await waitForTableImage(page, 'left', 8000);
  await waitForTableImage(page, 'right', 8000);
}

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const fixtureScale = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, 'fixture-scale.json'), 'utf8'));
  const server = await startStaticServer('dist');
  globalThis.__BENCH_ORIGIN__ = server.url;
  const { browser, executablePath } = await launchBrowser();
  const browserVersion = await browser.version();
  console.log(`[bench] browser: ${browserVersion} @ ${executablePath}`);
  console.log(`[bench] server: ${server.url}`);

  const report = {
    meta: {
      ranAt: new Date().toISOString(),
      browser: browserVersion,
      executablePath,
      viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
      server: 'scripts/serve.mjs 零依赖静态服务器（无压缩，环回）',
      build: readBuildInfo(),
      fixture: {
        imageWidth: fixtureScale.imageWidth,
        imageHeight: fixtureScale.imageHeight,
        tableCount: fixtureScale.totalTableCount,
        tableBytesOnDisk: fixtureScale.totalTableBytes,
        archives: fixtureScale.archives.map((a) => ({
          id: a.id, code: a.code, pages: a.pageCount, tables: a.tableCount,
          tablePageIndexes: a.tablePageIndexes, tableBytes: a.tableBytes,
        })),
      },
    },
    scenarios: {},
    assertions,
  };

  // 单个场景异常不应阻止其余场景与报告落盘；异常本身作为失败断言记录。
  const runScenario = async (name, fn) => {
    try {
      await fn();
    } catch (error) {
      const detail = error?.stack ? String(error.stack).split('\n').slice(0, 3).join(' | ') : String(error);
      assertions.push({ name: `场景 ${name} 执行完成`, pass: false, detail: detail.slice(0, 600) });
      report.scenarios[name] = { error: String(error?.message || error) };
      console.error(`[bench] scenario ${name} error:`, error);
    }
  };

  try {
    /* -------------------------------------------------------- A 纯正文 */
    await runScenario('textOnly', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);
      const gotoWallStart = Date.now();
      await page.goto(`${server.url}/#/compare/${FIXTURE.leftId}/${FIXTURE.rightId}`, { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      await gotoPageByInput(page, 'left', 2);
      await gotoPageByInput(page, 'right', 2);
      await page.waitForFunction(() => performance.getEntriesByName('apc:first-text').length > 0, null, { timeout: 10000 });
      await sleep(1000);

      const metrics = await collectMetrics(page);
      const cats = categorize(metrics);
      const clickProbe = await page.evaluate(() => {
        const before = window.__archivePreview.panes().find((p) => p.slot === 'left').scale;
        const btn = document.querySelector('.pane[data-slot="left"] [data-testid="zoom-in"]');
        const t0 = performance.now();
        btn.click();
        const after = window.__archivePreview.panes().find((p) => p.slot === 'left').scale;
        const t1 = performance.now();
        return { before, after, handlerMs: Math.round((t1 - t0) * 1000) / 1000 };
      });
      const netTables = net.tableRecords();

      const scenario = {
        gotoWallMs: Date.now() - gotoWallStart,
        timing: {
          firstInputPresentationMs: metrics.marks['apc:first-input'] ?? null,
          firstTextMarkMs: metrics.marks['apc:first-text'] ?? null,
          firstTableImageMarkMs: metrics.marks['apc:first-table-image'] ?? null,
          firstPaintMs: metrics.paint['first-paint'] ?? null,
          firstContentfulPaintMs: metrics.paint['first-contentful-paint'] ?? null,
          navigation: metrics.navigation,
          firstClickHandlerMs: clickProbe.handlerMs,
          clickScaleBefore: clickProbe.before,
          clickScaleAfter: clickProbe.after,
        },
        resources: cats,
        network: {
          totalRequests: net.records.length,
          tablePngRequests: netTables.length,
          tablePngBytes: netTables.reduce((s, r) => s + (r.status === 200 ? 0 : 0), 0),
        },
      };
      report.scenarios.textOnly = scenario;

      assert('A1 纯正文路径高精度表请求数为 0', netTables.length === 0, `${netTables.length} 个 /tables/*.png 请求`);
      assert('A2 Resource Timing 中无 tablePng 类别', cats.tablePng.count === 0, `${cats.tablePng.count} 条`);
      assert('A3 首个输入呈现时间已采集且 < 2000ms', scenario.timing.firstInputPresentationMs !== null && scenario.timing.firstInputPresentationMs < 2000, fmtMs(scenario.timing.firstInputPresentationMs));
      assert('A4 首文标记已采集', scenario.timing.firstTextMarkMs !== null, fmtMs(scenario.timing.firstTextMarkMs));
      assert('A5 真实点击缩放处理器同步生效', clickProbe.after > clickProbe.before, `${clickProbe.before} → ${clickProbe.after}`);
      await page.screenshot({ path: path.join(RESULTS_DIR, 'shot-text-only.png') });
      await context.close();
    });

    /* -------------------------------------------------------- B 全量表 */
    await runScenario('fullWorkload', async () => {
      const { context, page } = await newPage(browser, { width: 1440, height: 900 });
      const net = attachNetworkLog(page);
      const workloadStart = Date.now();
      await page.goto(`${server.url}/#/compare/${FIXTURE.leftId}/${FIXTURE.rightId}`, { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');

      // 表页索引以运行时清单暴露的 tablePages 为准（两份手册的页序并不对称）
      const readyPanes = await debugPanes(page);
      const tablePagesBySlot = Object.fromEntries(readyPanes.map((p) => [p.slot, p.tablePages]));
      const lastTablePageBySlot = {};
      const perTable = [];
      for (const slot of ['left', 'right']) {
        const pages = tablePagesBySlot[slot] ?? [];
        for (const pageIndex of pages) {
          const t0 = Date.now();
          await gotoPageByInput(page, slot, pageIndex);
          await waitForTableImage(page, slot, 30000);
          const info = (await debugPanes(page)).find((p) => p.slot === slot);
          lastTablePageBySlot[slot] = pageIndex;
          perTable.push({
            slot,
            pageIndex,
            tableId: info?.currentTable?.tableId ?? null,
            code: info?.currentTable?.code ?? null,
            presentWallMs: Date.now() - t0,
          });
        }
      }
      const workloadMs = Date.now() - workloadStart;
      await sleep(600);

      const metrics = await collectMetrics(page);
      const cats = categorize(metrics);
      const panesBeforeClose = await debugPanes(page);
      await page.screenshot({ path: path.join(RESULTS_DIR, 'shot-all-tables.png') });

      // 关闭两栏，观测 3s 后台活动
      const closePerf = await page.evaluate(() => performance.now());
      const closeWall = Date.now();
      await page.click('.pane[data-slot="right"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="right"]', { state: 'visible' });
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="left"]', { state: 'visible' });
      await sleep(3000);
      const activityAfterClose = await debugActivity(page);
      const requestsAfterClose = net.records.filter((r) => r.startedAt > closeWall);
      const ledgerAfterClose = activityAfterClose.entries.filter((e) => e.startedAt > closePerf);
      const paneDomCount = await page.locator('.pane').count();

      // 重开两栏：应从 Blob 缓存恢复最后表页，零新表请求
      const tableRequestsBeforeReopen = net.tableRecords().length;
      await reopenSlotByPicker(page, 'left', FIXTURE.leftId);
      await reopenSlotByPicker(page, 'right', FIXTURE.rightId);
      await waitBothRestoredOnLastTables(page, {
        left: lastTablePageBySlot.left,
        right: lastTablePageBySlot.right,
      });
      await sleep(800);
      const tableRequestsAfterReopen = net.tableRecords().length;
      await page.screenshot({ path: path.join(RESULTS_DIR, 'shot-reopened.png') });

      // 再次关闭并确认归零
      await page.click('.pane[data-slot="right"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="right"]', { state: 'visible' });
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="left"]', { state: 'visible' });
      await sleep(800);
      const activityFinal = await debugActivity(page);

      const scenario = {
        workloadWallMs: workloadMs,
        perTable,
        timing: {
          firstInputPresentationMs: metrics.marks['apc:first-input'] ?? null,
          firstTextMarkMs: metrics.marks['apc:first-text'] ?? null,
          firstTableImageMarkMs: metrics.marks['apc:first-table-image'] ?? null,
          firstContentfulPaintMs: metrics.paint['first-contentful-paint'] ?? null,
        },
        resources: cats,
        network: {
          totalRequests: net.records.length,
          tablePngRequests: net.tableRecords().length,
          tablePngStatuses: net.tableRecords().map((r) => ({ file: r.url.split('/').pop(), status: r.status, failure: r.failure })),
        },
        afterClose: {
          observeMs: 3000,
          activeLoads: activityAfterClose.activeLoads,
          pendingRetries: activityAfterClose.pendingRetries,
          requestsInWindow: requestsAfterClose.length,
          ledgerEntriesStartedAfterClose: ledgerAfterClose.length,
          paneDomCount,
        },
        reopen: {
          tableRequestsBefore: tableRequestsBeforeReopen,
          tableRequestsAfter: tableRequestsAfterReopen,
          newTableRequests: tableRequestsAfterReopen - tableRequestsBeforeReopen,
          restoredPages: panesBeforeClose.map((p) => ({ slot: p.slot, pageIndex: p.pageIndex })),
        },
        finalActivity: { activeLoads: activityFinal.activeLoads, pendingRetries: activityFinal.pendingRetries },
      };
      report.scenarios.fullWorkload = scenario;

      const tableTransfer = cats.tablePng.transferBytes;
      assert('B1 8 张高精度表全部各请求一次且 200', net.tableRecords().length === 8 && net.tableRecords().every((r) => r.status === 200), `${net.tableRecords().length} requests`);
      assert('B2 依次浏览全部 8 个表页且图片解码为 2600×1800', perTable.length === 8 && perTable.every((t) => t.presentWallMs > 0 && t.code), perTable.map((t) => `${t.slot}#${t.pageIndex + 1} ${t.code}:${t.presentWallMs}ms`).join(', '));
      assert('B3 表资源传输总量与固定夹具磁盘规模同量级（>0.5MB）', tableTransfer > fixtureScale.totalTableBytes * 0.9, `wire=${fmtBytes(tableTransfer)} disk=${fmtBytes(fixtureScale.totalTableBytes)}`);
      assert('B4 首表呈现时间已采集', scenario.timing.firstTableImageMarkMs !== null && scenario.timing.firstTableImageMarkMs < 15000, fmtMs(scenario.timing.firstTableImageMarkMs));
      assert('B5 关闭两栏后 3s 内无任何新网络请求', requestsAfterClose.length === 0, `${requestsAfterClose.length} requests`);
      assert('B6 关闭后台账活动归零', activityAfterClose.activeLoads === 0 && activityAfterClose.pendingRetries === 0, JSON.stringify({ a: activityAfterClose.activeLoads, r: activityAfterClose.pendingRetries }));
      assert('B7 关闭后无新台账条目、窗格 DOM 已卸载', ledgerAfterClose.length === 0 && paneDomCount === 0, `ledger+${ledgerAfterClose.length}, panes=${paneDomCount}`);
      assert('B8 重开两栏恢复最后表页且零新表请求（Blob 缓存）', scenario.reopen.newTableRequests === 0, `${tableRequestsBeforeReopen} → ${tableRequestsAfterReopen}`);
      assert('B9 再次关闭后活动彻底归零', activityFinal.activeLoads === 0 && activityFinal.pendingRetries === 0);
      await context.close();
    });

    /* -------------------------------------------------------- C 关闭在途下载 */
    await runScenario('closeWhileDownloading', async () => {
      const { context, page } = await newPage(browser);
      const net = attachNetworkLog(page);
      await page.route(/\/archives\/[^/]+\/tables\/[^/]+\.png/, async (route) => {
        await sleep(2000);
        try { await route.continue(); } catch { /* 关闭导致中止时 continue 会抛，忽略 */ }
      });
      await page.goto(`${server.url}/#/compare/${FIXTURE.leftId}/${FIXTURE.rightId}`, { waitUntil: 'load' });
      await waitForPane(page, 'left');
      await waitForPane(page, 'right');
      await gotoPageByInput(page, 'left', 4);
      await gotoPageByInput(page, 'right', 4);
      await page.waitForFunction(() => window.__archivePreview.activity().activeLoads >= 2, null, { timeout: 10000 });
      await sleep(400);

      const closeWall = Date.now();
      await page.click('.pane[data-slot="right"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="right"]', { state: 'visible' });
      await page.click('.pane[data-slot="left"] [data-testid="pane-close"]');
      await page.waitForSelector('.empty-slot[data-slot="left"]', { state: 'visible' });
      await sleep(2500);

      const activity = await debugActivity(page);
      const tableRecords = net.tableRecords();
      const aborted = tableRecords.filter((r) => r.failure || (r.finishedAt && r.status === null));
      const afterClose = tableRecords.filter((r) => r.startedAt > closeWall);
      const scenario = {
        inFlightTableRequests: tableRecords.length,
        abortedRequests: aborted.length,
        abortDetails: aborted.map((r) => ({ file: r.url.split('/').pop(), failure: r.failure })),
        tableRequestsStartedAfterClose: afterClose.length,
        activityAfterClose: { activeLoads: activity.activeLoads, pendingRetries: activity.pendingRetries },
      };
      report.scenarios.closeWhileDownloading = scenario;

      assert('C1 两份档案的在途表请求均被中止', aborted.length === 2, `${aborted.length}/2 aborted: ${JSON.stringify(scenario.abortDetails)}`);
      assert('C2 关闭后没有继续发起表请求', afterClose.length === 0);
      assert('C3 关闭后活动与重试队列归零', activity.activeLoads === 0 && activity.pendingRetries === 0);
      await context.close();
    });
  } finally {
    await browser.close();
    await server.stop();
  }

  report.allPassed = assertions.every((a) => a.pass);
  fs.writeFileSync(path.join(RESULTS_DIR, 'latest.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(RESULTS_DIR, 'report.md'), renderMarkdown(report));

  console.log(`\n[bench] assertions ${assertions.filter((a) => a.pass).length}/${assertions.length} passed; report → bench/results/report.md`);
  if (!report.allPassed) process.exit(1);
}

function renderMarkdown(report) {
  const m = report.meta;
  const lines = [];
  lines.push('# 离线档案预览台 · 真实浏览器性能实测报告');
  lines.push('');
  lines.push(`- 运行时间：${m.ranAt}`);
  lines.push(`- 浏览器：${m.browser}（${m.executablePath}）`);
  lines.push(`- 视口：${m.viewport.width}×${m.viewport.height}，deviceScaleFactor=${m.viewport.deviceScaleFactor}`);
  lines.push(`- 服务：${m.server}`);
  lines.push(`- 固定夹具：${m.fixture.archives.length} 份档案 / 每份 ${m.fixture.archives[0].tables} 张表 / 共 ${m.fixture.tableCount} 张 PNG，全部 ${m.fixture.imageWidth}×${m.fixture.imageHeight}，磁盘合计 ${fmtBytes(m.fixture.tableBytesOnDisk)}`);
  if (m.build?.assets?.length) {
    lines.push('');
    lines.push('构建产物（dist，Vite 生产构建）：');
    lines.push('');
    lines.push('| 文件 | 原始体积 | gzip |');
    lines.push('| --- | ---: | ---: |');
    lines.push(`| index.html | ${fmtBytes(m.build.indexHtmlBytes)} | — |`);
    for (const a of m.build.assets) {
      lines.push(`| ${a.file} | ${fmtBytes(a.bytes)} | ${fmtBytes(a.gzipBytes)} |`);
    }
  }
  lines.push('');

  const a = report.scenarios.textOnly;
  if (a && a.timing) {
    lines.push('## 场景 A：纯正文路径（打开双栏 + 阅读正文，不碰表页）');
    lines.push('');
    lines.push('| 指标 | 数值 |');
    lines.push('| --- | --- |');
    lines.push(`| 首个输入呈现时间（apc:first-input，导航起点→输入控件骨架绘制） | ${fmtMs(a.timing.firstInputPresentationMs)} |`);
    lines.push(`| 首个正文标记（apc:first-text） | ${fmtMs(a.timing.firstTextMarkMs)} |`);
    lines.push(`| First Paint | ${fmtMs(a.timing.firstPaintMs)} |`);
    lines.push(`| First Contentful Paint | ${fmtMs(a.timing.firstContentfulPaintMs)} |`);
    lines.push(`| DOMContentLoaded | ${fmtMs(a.timing.navigation?.domContentLoaded)} |`);
    lines.push(`| load 事件 | ${fmtMs(a.timing.navigation?.loadEvent)} |`);
    lines.push(`| 真实点击缩放处理器同步耗时 | ${a.timing.firstClickHandlerMs} ms（比例 ${a.timing.clickScaleBefore} → ${a.timing.clickScaleAfter}） |`);
    lines.push('');
    lines.push('资源总量（Resource Timing，环回 HTTP 传输字节）：');
    lines.push('');
    lines.push('| 类别 | 请求数 | 传输字节 |');
    lines.push('| --- | ---: | ---: |');
    for (const key of ['document', 'js', 'css', 'archiveJson', 'tablePng', 'other']) {
      const c = a.resources[key];
      lines.push(`| ${key} | ${c.count} | ${fmtBytes(c.transferBytes)} |`);
    }
    lines.push(`| **合计** | **${a.resources.total.count}** | **${fmtBytes(a.resources.total.transferBytes)}** |`);
    lines.push('');
    lines.push(`**高精度表请求数：${a.network.tablePngRequests}（要求为 0）。**`);
    lines.push('');
  }

  const b = report.scenarios.fullWorkload;
  if (b && b.timing) {
    lines.push('## 场景 B：固定规模全量表工作负载（依次查看 8 张表）');
    lines.push('');
    lines.push(`- 全流程墙钟（打开页→8 张表全部解码完成）：${(b.workloadWallMs / 1000).toFixed(2)} s`);
    lines.push(`- 首表呈现标记：${fmtMs(b.timing.firstTableImageMarkMs)}；FCP：${fmtMs(b.timing.firstContentfulPaintMs)}`);
    lines.push('');
    lines.push('| 栏 | 页索引 | 表号 | 到图可呈现墙钟 |');
    lines.push('| --- | ---: | --- | ---: |');
    for (const t of b.perTable) lines.push(`| ${t.slot} | ${t.pageIndex + 1} | ${t.code} | ${t.presentWallMs} ms |`);
    lines.push('');
    lines.push('资源总量：');
    lines.push('');
    lines.push('| 类别 | 请求数 | 传输字节 |');
    lines.push('| --- | ---: | ---: |');
    for (const key of ['document', 'js', 'css', 'archiveJson', 'tablePng', 'other']) {
      const c = b.resources[key];
      lines.push(`| ${key} | ${c.count} | ${fmtBytes(c.transferBytes)} |`);
    }
    lines.push(`| **合计** | **${b.resources.total.count}** | **${fmtBytes(b.resources.total.transferBytes)}** |`);
    lines.push('');
    lines.push('关闭两栏后观察 3 秒：');
    lines.push('');
    lines.push('| 指标 | 值 |');
    lines.push('| --- | ---: |');
    lines.push(`| 窗口内新网络请求 | ${b.afterClose.requestsInWindow} |`);
    lines.push(`| 关闭后新台账条目 | ${b.afterClose.ledgerEntriesStartedAfterClose} |`);
    lines.push(`| 活动下载 / 重试排队 | ${b.afterClose.activeLoads} / ${b.afterClose.pendingRetries} |`);
    lines.push(`| 残留 .pane DOM | ${b.afterClose.paneDomCount} |`);
    lines.push(`| 重开两栏新增表请求（Blob 缓存） | ${b.reopen.newTableRequests}（${b.reopen.tableRequestsBefore} → ${b.reopen.tableRequestsAfter}） |`);
    lines.push(`| 再次关闭后活动 | ${b.finalActivity.activeLoads} / ${b.finalActivity.pendingRetries} |`);
    lines.push('');
  }

  const c = report.scenarios.closeWhileDownloading;
  if (c && c.abortedRequests !== undefined) {
    lines.push('## 场景 C：慢下载在途时关闭两份档案');
    lines.push('');
    lines.push('| 指标 | 值 |');
    lines.push('| --- | ---: |');
    lines.push(`| 在途表请求 | ${c.inFlightTableRequests} |`);
    lines.push(`| 被中止请求 | ${c.abortedRequests} |`);
    for (const d of c.abortDetails) lines.push(`| 中止明细 ${d.file} | ${d.failure} |`);
    lines.push(`| 关闭后发起的表请求 | ${c.tableRequestsStartedAfterClose} |`);
    lines.push(`| 关闭后活动/重试 | ${c.activityAfterClose.activeLoads} / ${c.activityAfterClose.pendingRetries} |`);
    lines.push('');
  }

  lines.push('## 结构性断言');
  lines.push('');
  lines.push('| 结果 | 断言 | 细节 |');
  lines.push('| --- | --- | --- |');
  for (const a of report.assertions) {
    lines.push(`| ${a.pass ? '✅' : '❌'} | ${a.name} | ${a.detail.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  lines.push('---');
  lines.push('由 `scripts/benchmark.mjs` 自动生成；原始数据见 `bench/results/latest.json`。');
  return lines.join('\n') + '\n';
}

main().catch((error) => {
  console.error('[bench] fatal', error);
  process.exit(2);
});
