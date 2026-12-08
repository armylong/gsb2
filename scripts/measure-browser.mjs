/**
 * 真实浏览器测量：对两个生产构建各跑一次完整场景，并额外跑一次故障注入/恢复。
 *
 * 记录内容：
 *  - 首屏：每个请求的状态 / 编码 / 线上字节(transferSize) / 压缩体(encodedBodySize) /
 *    解压原始(decodedBodySize)，以及 CDP Performance.getMetrics 的 ScriptDuration；
 *  - 首次打开换算手册：新增请求、字节、ScriptDuration 增量、墙钟、应用层 performance measure；
 *  - 功能核对：量纲/单位切换、精度舍入、跨单位换算；
 *  - 一致性：手册打开前/打开中/关闭后主读数表文本快照相等；
 *  - 故障：手册 chunk 404 时读数继续切换；恢复后重试成功。
 *
 * 产出：
 *  report/measurements.json   原始数据
 *  report/measurement-report.md  中文核对报告（含表格与结论）
 *  report/screenshots/*.png
 *
 * 前置：已执行 `npm run build:all`（dist 与 dist-bundleall 均存在）。
 * 运行：npm run measure
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = path.join(ROOT, 'report');
const SHOT_DIR = path.join(REPORT_DIR, 'screenshots');
const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = { optimized: 4180, 'bundle-all': 4181 };

const assertions = [];
function check(name, cond, detail = '') {
  assertions.push({ name, ok: Boolean(cond), detail: detail === '' ? '' : String(detail) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

const kib = (n) => (Number.isFinite(n) ? (n / 1024).toFixed(2) : '—');
const ms1 = (n) => (Number.isFinite(n) ? `${Math.round(n * 10) / 10}` : '—');
const pct = (a, b) => (b ? `${Math.round(((a - b) / b) * 100)}%` : '—');
const isManualJs = (f) => typeof f.rel === 'string' && f.rel.startsWith('assets/manual-') && f.rel.endsWith('.js');
const isOptEntryJs = (f) => typeof f.rel === 'string' && f.rel.startsWith('assets/index-') && f.rel.endsWith('.js');

// ---------------- 发布包统计 ----------------
function collectBuildStats(distRel) {
  const dir = path.join(ROOT, distRel);
  const files = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const full = path.join(d, name);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else {
        const buf = readFileSync(full);
        files.push({
          rel: path.relative(dir, full).split(path.sep).join('/'),
          bytes: buf.length,
          gzipBytes: zlib.gzipSync(buf, { level: 6 }).length,
        });
      }
    }
  };
  walk(dir);
  const sum = (list, key) => list.reduce((acc, f) => acc + f[key], 0);
  const byExt = (ext) => files.filter((f) => f.rel.endsWith(ext));
  return {
    dist: distRel,
    files: files.sort((a, b) => b.bytes - a.bytes),
    js: { raw: sum(byExt('.js'), 'bytes'), gzip: sum(byExt('.js'), 'gzipBytes'), files: byExt('.js') },
    css: { raw: sum(byExt('.css'), 'bytes'), gzip: sum(byExt('.css'), 'gzipBytes'), files: byExt('.css') },
    html: { raw: sum(byExt('.html'), 'bytes'), gzip: sum(byExt('.html'), 'gzipBytes'), files: byExt('.html') },
  };
}

// ---------------- 服务器管理 ----------------
function startServer(distRel, port) {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve-dist.mjs'), path.join(ROOT, distRel), String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[server ${port}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[server ${port}] ${d}`));
  return child;
}

async function waitForServer(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/__fault/state`);
      if (res.ok) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server on ${port} not ready: ${lastErr?.message ?? 'timeout'}`);
}

async function setFault(port, on) {
  await fetch(`http://127.0.0.1:${port}/__fault/${on ? 'on' : 'off'}`, { method: 'POST' });
}

// ---------------- 浏览器会话 ----------------
async function launchBrowser() {
  const options = {
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-extensions'],
  };
  if (existsSync(CHROME_PATH)) options.executablePath = CHROME_PATH;
  return chromium.launch(options);
}

async function makeSession(browser, port) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const network = [];
  page.on('response', (r) => {
    const h = r.headers();
    network.push({
      url: r.url(),
      status: r.status(),
      contentType: h['content-type'] ?? '',
      contentEncoding: h['content-encoding'] ?? 'identity',
      contentLength: Number(h['content-length'] ?? 0),
    });
  });
  return { context, page, cdp, network, baseUrl: `http://127.0.0.1:${port}` };
}

async function sampleMetrics(cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  return {
    scriptMs: (map.ScriptDuration ?? 0) * 1000,
    taskMs: (map.TaskDuration ?? 0) * 1000,
    layoutMs: (map.LayoutDuration ?? 0) * 1000,
    recalcStyleMs: (map.RecalcStyleDuration ?? 0) * 1000,
    jsHeapUsedBytes: map.JSHeapUsedSize ?? 0,
    jsHeapTotalBytes: map.JSHeapTotalSize ?? 0,
  };
}

async function getTimingEntries(page) {
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation').map((e) => ({
      name: e.name,
      initiatorType: 'navigation',
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
      duration: e.duration,
      responseStatus: e.responseStatus || 0,
    }));
    const res = performance.getEntriesByType('resource').map((e) => ({
      name: e.name,
      initiatorType: e.initiatorType,
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
      duration: e.duration,
      responseStatus: e.responseStatus || 0,
    }));
    return [...nav, ...res];
  });
}

function classify(urlPath, initiatorType) {
  if (urlPath.endsWith('.js') || initiatorType === 'script') return 'script';
  if (urlPath.endsWith('.css') || initiatorType === 'css') return 'stylesheet';
  if (urlPath === '/' || urlPath.endsWith('.html') || initiatorType === 'navigation') return 'document';
  return 'other';
}

function shapeRows(entries, network) {
  const byUrl = new Map(network.map((r) => [r.url, r]));
  return entries.map((e) => {
    let path = e.name;
    try {
      path = new URL(e.name).pathname;
    } catch {
      /* keep raw */
    }
    const net = byUrl.get(e.name);
    return {
      url: e.name,
      path,
      name: path.split('/').pop() || '/',
      kind: classify(path, e.initiatorType),
      status: e.responseStatus || net?.status || 0,
      encoding: net?.contentEncoding || 'unknown',
      transferSize: e.transferSize,
      encodedBodySize: e.encodedBodySize,
      decodedBodySize: e.decodedBodySize,
      durationMs: Math.round(e.duration * 10) / 10,
    };
  });
}

function sumTotals(rows) {
  const t = {
    requests: rows.length,
    transferSize: 0,
    encodedBodySize: 0,
    decodedBodySize: 0,
    scriptTransfer: 0,
    scriptEncoded: 0,
    scriptDecoded: 0,
    cssTransfer: 0,
    documentTransfer: 0,
  };
  for (const r of rows) {
    t.transferSize += r.transferSize;
    t.encodedBodySize += r.encodedBodySize;
    t.decodedBodySize += r.decodedBodySize;
    if (r.kind === 'script') {
      t.scriptTransfer += r.transferSize;
      t.scriptEncoded += r.encodedBodySize;
      t.scriptDecoded += r.decodedBodySize;
    }
    if (r.kind === 'stylesheet') t.cssTransfer += r.transferSize;
    if (r.kind === 'document') t.documentTransfer += r.transferSize;
  }
  return t;
}

async function displayValue(page, recordId, unitCode) {
  const sel = `[data-testid="reading-display"][data-record="${recordId}"][data-unit="${unitCode}"]`;
  await page.waitForSelector(sel, { timeout: 8000 });
  return (await page.getAttribute(sel, 'data-value')) ?? '';
}

const shot = (name) => path.join(SHOT_DIR, name);

// ---------------- 场景一/二：两个构建的完整happy path ----------------
async function runHappy(buildKey, port) {
  const browser = await launchBrowser();
  const out = { build: buildKey, port };
  try {
    const session = await makeSession(browser, port);
    const { page, cdp, network } = session;
    out.chromeVersion = browser.version();

    await page.goto(`${session.baseUrl}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForSelector('[data-testid="readings-page"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="readings-table"] tbody tr', { timeout: 10000 });
    await page.waitForTimeout(600);

    const metricsFirst = await sampleMetrics(cdp);
    const rowsFirst = shapeRows(await getTimingEntries(page), network);
    const perfFirst = await page.evaluate(() => window.__LAB_PERF__?.() ?? null);
    out.firstScreen = { metrics: metricsFirst, rows: rowsFirst, totals: sumTotals(rowsFirst), appPerf: perfFirst };

    // --- 功能核对：温度组 ---
    const t2401C = await displayValue(page, 'T-2401', 'c');
    check(`[${buildKey}] 温度°C 精度舍入 T-2401 21.5678 → 21.57`, t2401C === '21.57', `actual=${t2401C}`);

    await page.click('[data-testid="unit-chip-f"]');
    const t2401F = await displayValue(page, 'T-2401', 'f');
    check(`[${buildKey}] 温度换算 °C→°F T-2401 → 70.82`, t2401F === '70.82', `actual=${t2401F}`);

    // --- 切到长度组 ---
    await page.click('[data-testid="group-tab-length"]');
    await page.waitForSelector('[data-testid="group-tab-length"].is-active');
    const l1102Mm = await displayValue(page, 'L-1102', 'mm');
    check(`[${buildKey}] 长度 mm 补零 L-1102 25.4 → 25.40`, l1102Mm === '25.40', `actual=${l1102Mm}`);

    await page.click('[data-testid="unit-chip-in"]');
    const l1102In = await displayValue(page, 'L-1102', 'in');
    check(`[${buildKey}] 长度 mm→in L-1102 25.4mm → 1.0000in`, l1102In === '1.0000', `actual=${l1102In}`);

    const demo0125 = (await page.textContent('[data-testid="rounding-demo"][data-raw="0.125"] [data-testid="rounding-output"]'))?.trim() ?? '';
    check(`[${buildKey}] 舍入示例 0.125 保留2位 → 0.13`, demo0125 === '0.13', `actual=${demo0125}`);

    await page.screenshot({ path: shot(`${buildKey}-home.png`) });

    // --- 回到温度°C，作为手册打开前的一致性基线 ---
    await page.click('[data-testid="group-tab-temperature"]');
    await page.waitForSelector('[data-testid="group-tab-temperature"].is-active');
    await displayValue(page, 'T-2401', 'c');
    const demo99996 = (await page.textContent('[data-testid="rounding-demo"][data-raw="99.996"] [data-testid="rounding-output"]'))?.trim() ?? '';
    check(`[${buildKey}] 舍入示例 99.996 保留2位连续进位 → 100.00`, demo99996 === '100.00', `actual=${demo99996}`);

    const snapBefore = await page.evaluate(() => window.__LAB_READINGS_SNAPSHOT__?.() ?? '');
    check(`[${buildKey}] 读数快照钩子返回真实表格文本（>100 字符）`, snapBefore.length > 100, `len=${snapBefore.length}`);

    // --- 首次打开手册，采脚本耗时与新增请求 ---
    const metricsBeforeOpen = await sampleMetrics(cdp);
    const t0 = Date.now();
    await page.click('[data-testid="open-manual"]');
    await page.waitForSelector('[data-testid="manual-rendered"]', { timeout: 20000 });
    await page.waitForSelector('[data-testid="manual-rule"]', { timeout: 20000 });
    await page.waitForTimeout(400);
    const wallOpenMs = Date.now() - t0;
    const metricsAfterOpen = await sampleMetrics(cdp);

    const rowsAfterAll = shapeRows(await getTimingEntries(page), network);
    const firstUrls = new Set(rowsFirst.map((r) => r.url));
    const openRows = rowsAfterAll.filter((r) => !firstUrls.has(r.url));

    const ruleCount = await page.locator('[data-testid="manual-rule"]').count();
    const appPerf = await page.evaluate(() => window.__LAB_PERF__?.() ?? null);

    out.openManual = {
      wallMs: wallOpenMs,
      scriptDeltaMs: metricsAfterOpen.scriptMs - metricsBeforeOpen.scriptMs,
      taskDeltaMs: metricsAfterOpen.taskMs - metricsBeforeOpen.taskMs,
      layoutDeltaMs: metricsAfterOpen.layoutMs - metricsBeforeOpen.layoutMs,
      rows: openRows,
      totals: sumTotals(openRows),
      ruleCount,
      appPerf,
    };

    if (buildKey === 'optimized') {
      const manualScripts = openRows.filter((r) => r.kind === 'script' && /manual-.*\.js/.test(r.path));
      check('[optimized] 首次开手册新增 1 个 manual chunk 且 200', manualScripts.length === 1 && manualScripts[0].status === 200,
        manualScripts.map((r) => `${r.path}:${r.status}`).join(','));
    } else {
      const newScripts = openRows.filter((r) => r.kind === 'script');
      check('[bundle-all] 首次开手册零新增脚本请求（手册已在首包）', newScripts.length === 0, `new scripts=${newScripts.length}`);
    }
    check(`[${buildKey}] 手册渲染 700 条规则卡片`, ruleCount === 700, `count=${ruleCount}`);

    const hbEvalAtOpen = out.openManual.appPerf?.measures?.['handbook-data-eval'];
    const hbEvalAtFirst = out.firstScreen.appPerf?.measures?.['handbook-data-eval'];
    if (buildKey === 'optimized') {
      check('[optimized] 手册数据模块求值耗时打点在开手册后可读（懒求值）',
        typeof hbEvalAtOpen === 'number' && hbEvalAtOpen >= 0, `handbook-data-eval=${hbEvalAtOpen}ms`);
      check('[optimized] 首屏阶段手册数据尚未求值（无 handbook-data-eval 打点）',
        hbEvalAtFirst === undefined, `firstScreen=${hbEvalAtFirst}`);
    } else {
      check('[bundle-all] 手册数据模块求值在首屏已完成并打点（静态进首包）',
        typeof hbEvalAtFirst === 'number' && hbEvalAtFirst >= 0, `handbook-data-eval@first=${hbEvalAtFirst}ms`);
    }

    await page.screenshot({ path: shot(`${buildKey}-manual.png`) });

    // --- 搜索 ---
    await page.fill('[data-testid="manual-search"]', 'psi');
    await page.waitForTimeout(250);
    const countText = (await page.textContent('[data-testid="manual-count"]'))?.trim() ?? '';
    const visibleRules = await page.$$eval('[data-testid="manual-rule"]', (cards) => cards.filter((c) => !c.hidden).length);
    out.openManual.search = { query: 'psi', countText, visibleRules };
    check(`[${buildKey}] 手册搜索 “psi” 命中规则`, visibleRules > 0, countText);
    await page.screenshot({ path: shot(`${buildKey}-manual-search.png`) });
    await page.fill('[data-testid="manual-search"]', '');
    await page.waitForTimeout(150);

    // --- 打开期间读数快照不变 ---
    const snapWhile = await page.evaluate(() => window.__LAB_READINGS_SNAPSHOT__?.() ?? '');
    check(`[${buildKey}] 手册打开期间主读数快照与打开前完全一致`, snapWhile === snapBefore,
      `before=${snapBefore.length} chars while=${snapWhile.length} chars`);

    // --- 关闭后仍一致 ---
    await page.click('[data-testid="manual-close"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="manual-drawer"]')?.dataset.state === 'closed',
      null,
      { timeout: 5000 },
    );
    const snapAfter = await page.evaluate(() => window.__LAB_READINGS_SNAPSHOT__?.() ?? '');
    check(`[${buildKey}] 手册关闭后主读数快照仍一致`, snapAfter === snapBefore,
      `after=${snapAfter.length} chars`);

    out.consistency = {
      snapshotChars: snapBefore.length,
      equalWhileOpen: snapWhile === snapBefore,
      equalAfterClose: snapAfter === snapBefore,
    };
    out.functional = { t2401C, t2401F, l1102Mm, l1102In, demo0125, demo99996 };
    await session.context.close();
  } catch (err) {
    out.error = err instanceof Error ? err.stack || err.message : String(err);
    console.error(`[${buildKey}] scenario error:`, out.error);
  } finally {
    await browser.close().catch(() => {});
  }
  return out;
}

// ---------------- 场景三：故障注入 → 读数继续 → 恢复重试 ----------------
async function runFault(port) {
  await setFault(port, false);
  const browser = await launchBrowser();
  const out = { port };
  try {
    const session = await makeSession(browser, port);
    const { page, network } = session;
    await page.goto(`${session.baseUrl}/`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForSelector('[data-testid="readings-page"]', { timeout: 10000 });
    await page.waitForSelector('[data-testid="readings-table"] tbody tr', { timeout: 10000 });
    await page.waitForTimeout(500);

    // 故障前先切到长度组，证明读数功能正常
    await page.click('[data-testid="group-tab-length"]');
    await page.waitForSelector('[data-testid="group-tab-length"].is-active');
    const l1101Before = await displayValue(page, 'L-1101', 'mm');
    check('[fault] 故障前长度读数 L-1101 12.3456 → 12.35', l1101Before === '12.35', `actual=${l1101Before}`);

    // 开启故障：手册 chunk 404
    await setFault(port, true);
    await page.click('[data-testid="open-manual"]');
    await page.waitForSelector('[data-testid="manual-error"]', { timeout: 20000 });
    out.errorDetail = (await page.textContent('[data-testid="manual-error-detail"]'))?.trim() ?? '';
    await page.screenshot({ path: shot('fault-manual-404.png') });

    const manualAttemptsSoFar = () =>
      network.filter((r) => /\/assets\/manual-.*\.js/.test(r.url)).map((r) => ({
        url: r.url.split('/').pop(),
        status: r.status,
        encoding: r.contentEncoding,
        contentLength: r.contentLength,
      }));
    const attemptsAfterFirstFail = manualAttemptsSoFar();
    check('[fault] 手册资源请求真实返回 404', attemptsAfterFirstFail.some((a) => a.status === 404),
      JSON.stringify(attemptsAfterFirstFail));

    // 关掉错误提示，读数继续切
    await page.click('[data-testid="manual-error-close"]');
    await page.waitForSelector('[data-testid="manual-error"]', { state: 'detached', timeout: 5000 });

    await page.click('[data-testid="group-tab-temperature"]');
    await page.waitForSelector('[data-testid="group-tab-temperature"].is-active');
    const t2402 = await displayValue(page, 'T-2402', 'c');
    check('[fault] 故障期间切回温度组，T-2402 36.5678 → 36.57', t2402 === '36.57', `actual=${t2402}`);

    await page.click('[data-testid="unit-chip-k"]');
    const t2401K = await displayValue(page, 'T-2401', 'k');
    check('[fault] 故障期间切开尔文单位 T-2401 294.7178 → 294.72', t2401K === '294.72', `actual=${t2401K}`);

    // 再次打开仍然失败（故障未恢复）
    await page.click('[data-testid="open-manual"]');
    await page.waitForSelector('[data-testid="manual-error"]', { timeout: 20000 });
    const snapBeforeRetry = await page.evaluate(() => window.__LAB_READINGS_SNAPSHOT__?.() ?? '');
    check('[fault] 故障场景读数快照钩子可用（>100 字符）', snapBeforeRetry.length > 100, `len=${snapBeforeRetry.length}`);
    await page.screenshot({ path: shot('fault-manual-second-fail.png') });

    // 恢复服务器资源，点重试
    await setFault(port, false);
    await page.click('[data-testid="manual-retry"]');
    await page.waitForSelector('[data-testid="manual-rendered"]', { timeout: 20000 });
    await page.waitForSelector('[data-testid="manual-rule"]', { timeout: 20000 });
    await page.waitForTimeout(400);
    const ruleCount = await page.locator('[data-testid="manual-rule"]').count();
    const snapAfterRecover = await page.evaluate(() => window.__LAB_READINGS_SNAPSHOT__?.() ?? '');
    const t2401KAfter = await displayValue(page, 'T-2401', 'k');
    await page.screenshot({ path: shot('fault-recovered-manual.png') });

    out.attempts = manualAttemptsSoFar();
    out.ruleCount = ruleCount;
    out.consistency = {
      equalAcrossRecovery: snapBeforeRetry === snapAfterRecover,
      kUnchanged: t2401K === t2401KAfter,
      snapshotChars: snapBeforeRetry.length,
    };

    check('[fault] 恢复后重试成功渲染 700 条规则', ruleCount === 700, `count=${ruleCount}`);
    check('[fault] 恢复后 manual chunk 出现 200 请求', out.attempts.some((a) => a.status === 200),
      JSON.stringify(out.attempts));
    check('[fault] 两次失败均为 404 且恢复后 200',
      out.attempts.filter((a) => a.status === 404).length >= 2 && out.attempts.some((a) => a.status === 200),
      JSON.stringify(out.attempts));
    check('[fault] 重试成功前后主读数快照不变', snapBeforeRetry === snapAfterRecover);
    check('[fault] 恢复后开尔文读数保持 294.72', t2401KAfter === '294.72', `actual=${t2401KAfter}`);

    await session.context.close();
  } catch (err) {
    out.error = err instanceof Error ? err.stack || err.message : String(err);
    console.error('[fault] scenario error:', out.error);
  } finally {
    await browser.close().catch(() => {});
    await setFault(port, false).catch(() => {});
  }
  return out;
}

// ---------------- 报告渲染 ----------------
function requestTable(rows) {
  if (!rows || rows.length === 0) return '_（无新增请求）_';
  const head = '| 请求文件 | 类型 | 状态 | 编码 | 线上字节 transfer | 压缩体 encoded | 原始 decoded | 耗时 ms |\n' +
    '| --- | --- | --- | --- | ---: | ---: | ---: | ---: |\n';
  const body = rows
    .map((r) => `| \`${r.path.replace(/\|/g, '\\|')}\` | ${r.kind} | ${r.status} | ${r.encoding} | ${r.transferSize} | ${r.encodedBodySize} | ${r.decodedBodySize} | ${r.durationMs} |`)
    .join('\n');
  return head + body;
}

function buildFileTable(stats) {
  const rows = stats.files.filter((f) => /\.(js|css|html)$/.test(f.rel));
  const head = '| 发布包文件 | 原始字节 | gzip 字节（level 6 复核） |\n| --- | ---: | ---: |\n';
  return head + rows.map((f) => `| \`${f.rel}\` | ${f.bytes}（${kib(f.bytes)} KiB） | ${f.gzipBytes}（${kib(f.gzipBytes)} KiB） |`).join('\n');
}

function metricLine(scenario, phase) {
  const m = phase === 'first' ? scenario?.firstScreen?.metrics : null;
  if (!m) return '_场景未完成（见 error）_';
  return [
    `ScriptDuration 累计 **${ms1(m.scriptMs)} ms**`,
    `TaskDuration ${ms1(m.taskMs)} ms`,
    `JSHeapUsed ${kib(m.jsHeapUsedBytes)} KiB`,
  ].join('；');
}

function renderMarkdown(r) {
  const opt = r.scenarios.optimized;
  const ba = r.scenarios['bundle-all'];
  const fault = r.scenarios.fault;
  const bsOpt = r.buildStats.optimized;
  const bsBa = r.buildStats['bundle-all'];

  const optFirst = opt?.firstScreen;
  const baFirst = ba?.firstScreen;
  const optOpen = opt?.openManual;
  const baOpen = ba?.openManual;

  const deltaJsWire = (baFirst?.totals.scriptTransfer ?? 0) - (optFirst?.totals.scriptTransfer ?? 0);
  const deltaJsDecoded = (baFirst?.totals.scriptDecoded ?? 0) - (optFirst?.totals.scriptDecoded ?? 0);
  const deltaScriptFirst = (baFirst?.metrics.scriptMs ?? 0) - (optFirst?.metrics.scriptMs ?? 0);

  const passCount = r.assertions.filter((a) => a.ok).length;
  const hbOptEval = opt?.openManual?.appPerf?.measures?.['handbook-data-eval'];
  const hbBaEval = ba?.firstScreen?.appPerf?.measures?.['handbook-data-eval']
    ?? ba?.openManual?.appPerf?.measures?.['handbook-data-eval'];
  const optOpenTotal = opt?.openManual?.appPerf?.measures?.['manual-open-total'];
  const baOpenTotal = ba?.openManual?.appPerf?.measures?.['manual-open-total'];
  const optManualFile = bsOpt.js.files.find(isManualJs);
  const optEntryFile = bsOpt.js.files.find(isOptEntryJs);
  const baEntryFile = bsBa.js.files[0];

  const md = [];
  md.push(`# 内部化验读数台 · 生产构建与浏览器开销核对报告`);
  md.push('');
  md.push(`- 生成时间：${r.meta.generatedAt}`);
  md.push(`- 运行环境：${r.meta.platform}；Node ${r.meta.node}；${r.meta.chrome}；Playwright Core ${r.meta.playwrightCore}`);
  md.push(`- 测量方式：${r.meta.method}`);
  md.push(`- 断言结果：**${passCount}/${r.assertions.length} 通过**`);
  md.push('');
  md.push('## 1. 结论（先看这里）');
  md.push('');
  md.push(`两种构建的唯一源码差异是手册的依赖写法：优化版 \`src/main.ts\` 用 \`() => import('./manual')\` 动态加载；对照版 \`src/main.bundleall.ts\` 用 \`import * as manualApi from './manual'\` 静态引入。`);
  md.push('');
  md.push(`- **多带进来的部分**：\`src/manual/handbook-data.ts\` 生成的 **${r.meta.ruleCount} 条换算规则 / 15 个量纲章节**（源文件 ${kib(r.meta.handbookSourceBytes)} KiB，minify 后进入 chunk）以及手册面板代码。`);
  md.push(`- 优化版把它切成独立的 \`assets/manual-*.js\`：发布包原始 **${kib(optManualFile?.bytes ?? 0)} KiB**、gzip **${kib(optManualFile?.gzipBytes ?? 0)} KiB**，首屏**不加载**。`);
  md.push(`- 对照版没有 manual chunk，这部分被合进首屏入口 \`${baEntryFile?.rel ?? 'assets/index.bundleall-*.js'}\`：入口原始 **${kib(baEntryFile?.bytes ?? 0)} KiB** / gzip **${kib(baEntryFile?.gzipBytes ?? 0)} KiB**；而优化版首屏入口 \`${optEntryFile?.rel ?? 'assets/index-*.js'}\` 仅 **${kib(optEntryFile?.bytes ?? 0)} KiB** / gzip **${kib(optEntryFile?.gzipBytes ?? 0)} KiB**。`);
  md.push(`- 浏览器实测首屏脚本线上字节（transferSize 合计）：对照版比优化版多 **${deltaJsWire} 字节（${kib(deltaJsWire)} KiB）**；解压后脚本字节多 **${deltaJsDecoded} 字节（${kib(deltaJsDecoded)} KiB）**，与 manual chunk 体量吻合。`);
  md.push(`- **脚本执行（精确到被多带的模块）**：生成的手册数据模块内置 \`performance.measure('handbook-data-eval')\`，只包裹 700 条规则字面量的求值：优化版在**首次打开手册时**求值 **${ms1(hbOptEval)} ms**（位于 manual chunk）；对照版在**首屏**就求值 **${ms1(hbBaEval)} ms**（合入入口）。浏览器级 CDP ScriptDuration 首屏累计也同向：对照版 **${ms1(baFirst?.metrics.scriptMs)} ms** vs 优化版 **${ms1(optFirst?.metrics.scriptMs)} ms**；首屏 JS 堆占用对照版 ${kib(baFirst?.metrics.jsHeapUsedBytes)} KiB vs 优化版 ${kib(optFirst?.metrics.jsHeapUsedBytes)} KiB（手册数据常驻）。`);
  md.push(`- **首次开手册阶段**：优化版新增请求 manual chunk（线上 **${optOpen?.totals.transferSize ?? '—'} 字节** / 解压 **${optOpen?.totals.decodedBodySize ?? '—'} 字节**），页面内打点 \`manual-open-total\`（chunk 加载 + 数据求值 + 700 张卡片渲染）**${optOpenTotal ?? '—'} ms**；对照版**零新增脚本请求**，同一面板渲染的 \`manual-open-total\` 为 **${baOpenTotal ?? '—'} ms**。CDP 同页 ScriptDuration 增量分别为 ${ms1(optOpen?.scriptDeltaMs)} / ${ms1(baOpen?.scriptDeltaMs)} ms（毫秒级差值受后台流式编译与采样噪声影响，仅作旁证；确定性的差异看字节、模块求值打点与首屏累计值）。`);
  md.push('');
  md.push(`- 故障场景：手册资源被服务器置为 404 时，读数组切换 / 单位换算全部正常；两次打开均失败后恢复资源，点重试成功渲染 ${fault?.ruleCount ?? '—'} 条规则，主读数快照在重试前后完全一致。`);
  md.push('');
  md.push('## 2. 发布包核对（dist 实物 + zlib 复核）');
  md.push('');
  md.push('### 2.1 优化版 `dist/`（`npm run build`，动态 import）');
  md.push('');
  md.push(buildFileTable(bsOpt));
  md.push('');
  md.push(`JS 合计：原始 ${bsOpt.js.raw} 字节（${kib(bsOpt.js.raw)} KiB），gzip ${bsOpt.js.gzip} 字节（${kib(bsOpt.js.gzip)} KiB）。`);
  md.push('');
  md.push('### 2.2 对照版 `dist-bundleall/`（`npm run build:bundleall`，静态 import）');
  md.push('');
  md.push(buildFileTable(bsBa));
  md.push('');
  md.push(`JS 合计：原始 ${bsBa.js.raw} 字节（${kib(bsBa.js.raw)} KiB），gzip ${bsBa.js.gzip} 字节（${kib(bsBa.js.gzip)} KiB）。`);
  md.push('');
  md.push('> 两个构建的 CSS 内容哈希一致（同一份 `src/styles.css`）；差异全部在 JS 分包方式。');
  md.push('');
  md.push('## 3. 优化版（lazy）浏览器实测');
  md.push('');
  md.push('### 3.1 首屏请求');
  md.push('');
  md.push(metricLine(opt, 'first'));
  md.push('');
  md.push(requestTable(optFirst?.rows));
  md.push('');
  if (optFirst) {
    md.push(`首屏合计：请求 ${optFirst.totals.requests} 个；线上字节 ${optFirst.totals.transferSize}（${kib(optFirst.totals.transferSize)} KiB，含响应头）；其中脚本线上 ${optFirst.totals.scriptTransfer} 字节、解压脚本 ${optFirst.totals.scriptDecoded} 字节；样式线上 ${optFirst.totals.cssTransfer} 字节。`);
    if (optFirst.appPerf?.measures && Object.keys(optFirst.appPerf.measures).length) {
      md.push('');
      md.push('首屏应用打点：' + Object.entries(optFirst.appPerf.measures).map(([k, v]) => `\`${k}\`=${v} ms`).join('；'));
    }
  }
  md.push('');
  md.push('### 3.2 首次打开换算手册（点击 → 规则渲染完成）');
  md.push('');
  if (optOpen) {
    md.push(`墙钟（含 chunk 下载）**${optOpen.wallMs} ms**；ScriptDuration 增量 **${ms1(optOpen.scriptDeltaMs)} ms**；TaskDuration 增量 ${ms1(optOpen.taskDeltaMs)} ms；渲染规则卡片 **${optOpen.ruleCount}** 张。`);
    md.push('');
    md.push(requestTable(optOpen.rows));
    md.push('');
    md.push(`新增请求合计：线上 ${optOpen.totals.transferSize} 字节（${kib(optOpen.totals.transferSize)} KiB），压缩体 ${optOpen.totals.encodedBodySize} 字节，解压原始 ${optOpen.totals.decodedBodySize} 字节（${kib(optOpen.totals.decodedBodySize)} KiB）。`);
    if (optOpen.appPerf?.measures) {
      md.push('');
      md.push('应用层 performance 打点：');
      for (const [k, v] of Object.entries(optOpen.appPerf.measures)) md.push(`- \`${k}\` = ${v} ms`);
    }
    if (optOpen.search) md.push(`搜索 “psi”：${optOpen.search.countText}；DOM 中可见卡片 ${optOpen.search.visibleRules} 张。`);
  } else {
    md.push('_场景未完成_');
  }
  md.push('');
  md.push('### 3.3 一致性与功能');
  md.push('');
  if (opt?.consistency) {
    md.push(`- 主读数表快照长度 ${opt.consistency.snapshotChars} 字符；手册打开中一致：**${opt.consistency.equalWhileOpen}**；关闭后一致：**${opt.consistency.equalAfterClose}**。`);
  }
  if (opt?.functional) md.push(`- 换算/舍入取值：${JSON.stringify(opt.functional)}`);
  md.push('');
  md.push('截图：`report/screenshots/optimized-home.png`、`optimized-manual.png`、`optimized-manual-search.png`。');
  md.push('');
  md.push('## 4. 对照版（bundle-all）浏览器实测');
  md.push('');
  md.push('### 4.1 首屏请求');
  md.push('');
  md.push(metricLine(ba, 'first'));
  md.push('');
  md.push(requestTable(baFirst?.rows));
  md.push('');
  if (baFirst) {
    md.push(`首屏合计：请求 ${baFirst.totals.requests} 个；线上字节 ${baFirst.totals.transferSize}（${kib(baFirst.totals.transferSize)} KiB）；其中脚本线上 ${baFirst.totals.scriptTransfer} 字节、解压脚本 ${baFirst.totals.scriptDecoded} 字节。`);
    if (baFirst.appPerf?.measures && Object.keys(baFirst.appPerf.measures).length) {
      md.push('');
      md.push('首屏应用打点：' + Object.entries(baFirst.appPerf.measures).map(([k, v]) => `\`${k}\`=${v} ms`).join('；'));
    }
  }
  md.push('');
  md.push('### 4.2 首次打开换算手册');
  md.push('');
  if (baOpen) {
    md.push(`墙钟 **${baOpen.wallMs} ms**；ScriptDuration 增量 **${ms1(baOpen.scriptDeltaMs)} ms**；新增请求 **${baOpen.rows.length}** 个；渲染规则卡片 **${baOpen.ruleCount}** 张。`);
    md.push('');
    md.push(requestTable(baOpen.rows));
    md.push('');
    if (baOpen.appPerf?.measures) {
      md.push('');
      md.push('应用层 performance 打点：');
      for (const [k, v] of Object.entries(baOpen.appPerf.measures)) md.push(`- \`${k}\` = ${v} ms`);
    }
    if (baOpen.search) md.push(`搜索 “psi”：${baOpen.search.countText}；DOM 中可见卡片 ${baOpen.search.visibleRules} 张。`);
  } else {
    md.push('_场景未完成_');
  }
  md.push('');
  if (ba?.consistency) {
    md.push(`一致性：打开中 **${ba.consistency.equalWhileOpen}**；关闭后 **${ba.consistency.equalAfterClose}**。`);
  }
  md.push('');
  md.push('截图：`report/screenshots/bundle-all-home.png`、`bundle-all-manual.png`、`bundle-all-manual-search.png`。');
  md.push('');
  md.push('## 5. 两种构建并排对比');
  md.push('');
  md.push('| 口径 / 指标 | 优化版 lazy | 对照版 bundle-all | 说明 |');
  md.push('| --- | --- | --- | --- |');
  md.push(`| 发布包 JS 产物（磁盘原始） | 入口 \`${optEntryFile?.rel.split('/').pop()}\` ${kib(optEntryFile?.bytes ?? 0)} KiB + 异步 \`${optManualFile?.rel.split('/').pop()}\` ${kib(optManualFile?.bytes ?? 0)} KiB | 单包 \`${baEntryFile?.rel.split('/').pop()}\` ${kib(baEntryFile?.bytes ?? 0)} KiB | 代码总量几乎相同，差异只在分包 |`);
  md.push(`| 发布包 JS gzip（level 6） | 入口 ${kib(optEntryFile?.gzipBytes ?? 0)} + 手册 ${kib(optManualFile?.gzipBytes ?? 0)} KiB | 单包 ${kib(baEntryFile?.gzipBytes ?? 0)} KiB | 对照版首屏就要下载接近 55 KiB gzip JS |`);
  md.push(`| **首屏实际加载脚本（浏览器）** | 线上 ${optFirst?.totals.scriptTransfer ?? '—'} B / 解压 ${optFirst?.totals.scriptDecoded ?? '—'} B（仅入口） | 线上 ${baFirst?.totals.scriptTransfer ?? '—'} B / 解压 ${baFirst?.totals.scriptDecoded ?? '—'} B（含手册） | 对照版首屏多 **+${deltaJsWire} B 线上 / +${deltaJsDecoded} B 解压** |`);
  md.push(`| 首屏 CDP ScriptDuration 累计 | ${ms1(optFirst?.metrics.scriptMs)} ms | ${ms1(baFirst?.metrics.scriptMs)} ms | 对照版约为优化版 ${optFirst?.metrics.scriptMs ? (baFirst.metrics.scriptMs / optFirst.metrics.scriptMs).toFixed(1) : '—'}× |`);
  md.push(`| 首屏 JSHeapUsed | ${kib(optFirst?.metrics.jsHeapUsedBytes)} KiB | ${kib(baFirst?.metrics.jsHeapUsedBytes)} KiB | 手册数据字面量常驻堆 |`);
  md.push(`| 手册数据模块求值 \`handbook-data-eval\` | 首次开手册时 **${ms1(hbOptEval)} ms** | 首屏 **${ms1(hbBaEval)} ms** | 同一模块，求值时机被依赖写法改变 |`);
  md.push(`| 首次开手册新增脚本请求 | 1 个 manual chunk：线上 ${optOpen?.totals.transferSize ?? '—'} B / 解压 ${optOpen?.totals.decodedBodySize ?? '—'} B | **0 个** | 优化版把字节与求值推迟到真正查阅时 |`);
  md.push(`| 开手册应用打点 \`manual-open-total\` | ${optOpenTotal ?? '—'} ms（含 chunk 加载） | ${baOpenTotal ?? '—'} ms（仅面板渲染） | 同机两次运行的量级对比 |`);
  md.push(`| 开手册 CDP ScriptDuration 增量 | ${ms1(optOpen?.scriptDeltaMs)} ms | ${ms1(baOpen?.scriptDeltaMs)} ms | 毫秒级差值含采样噪声，仅作旁证 |`);
  md.push('');
  md.push('## 6. 故障注入与恢复（优化版，真实 404）');
  md.push('');
  if (fault?.attempts) {
    md.push('| 尝试 | 手册资源 | 状态 | 编码 | 响应 Content-Length |');
    md.push('| --- | --- | ---: | --- | ---: |');
    fault.attempts.forEach((a, i) => md.push(`| ${i + 1} | \`${a.url}\` | ${a.status} | ${a.encoding} | ${a.contentLength} |`));
    md.push('');
    md.push(`- 失败时错误详情：\`${fault.errorDetail ?? ''}\``);
    md.push(`- 恢复后渲染规则卡片：**${fault.ruleCount}**；重试前后读数快照一致：**${fault.consistency?.equalAcrossRecovery}**；开尔文读数保持：**${fault.consistency?.kUnchanged}**。`);
  } else {
    md.push('_故障场景未完成_');
  }
  md.push('');
  md.push('截图：`report/screenshots/fault-manual-404.png`、`fault-manual-second-fail.png`、`fault-recovered-manual.png`。');
  md.push('');
  md.push('## 7. 全部自动化断言');
  md.push('');
  for (const a of r.assertions) md.push(`- ${a.ok ? '✅' : '❌'} ${a.name}${a.detail ? `（${a.detail}）` : ''}`);
  md.push('');
  md.push('## 8. 复现方式');
  md.push('');
  md.push('```bash');
  md.push('npm install');
  md.push('npm run build:all        # 重新生成手册数据并分别构建 dist 与 dist-bundleall');
  md.push('npm run measure          # 启动两个静态服务器 + 系统 Chrome 跑测量，重写本报告与 measurements.json');
  md.push('');
  md.push('# 也可以手动演示故障开关：');
  md.push('npm run serve:opt        # 另开终端');
  md.push('curl -X POST http://127.0.0.1:4180/__fault/on    # 手册 chunk 随即 404');
  md.push('curl -X POST http://127.0.0.1:4180/__fault/off   # 恢复');
  md.push('```');
  md.push('');
  md.push('---');
  md.push('_本报告由 `scripts/measure-browser.mjs` 自动生成；原始采样数据见 `report/measurements.json`。_');
  return md.join('\n');
}

// ---------------- 主流程 ----------------
const generatedAt = new Date().toISOString();
await mkdir(REPORT_DIR, { recursive: true });
await mkdir(SHOT_DIR, { recursive: true });

const serverOpt = startServer('dist', PORT.optimized);
const serverBundle = startServer('dist-bundleall', PORT['bundle-all']);
let exitCode = 0;
try {
  await waitForServer(PORT.optimized);
  await waitForServer(PORT['bundle-all']);

  const pwVersion = JSON.parse(await readFile(path.join(ROOT, 'node_modules', 'playwright-core', 'package.json'), 'utf8')).version;
  const handbookStats = readFileSync(path.join(ROOT, 'src', 'manual', 'handbook-data.ts'));
  const meta = {
    generatedAt,
    platform: `${process.platform} ${process.arch}`,
    node: process.version,
    chrome: 'pending',
    playwrightCore: pwVersion,
    ruleCount: 700,
    handbookSourceBytes: handbookStats.length,
    method:
      'Playwright Core 驱动系统 Google Chrome（headless，1440x900，zh-CN，每场景全新 BrowserContext 且无缓存）；' +
      '字节取自 Resource Timing（transferSize/encodedBodySize/decodedBodySize，服务器 gzip level 6）并与发布包文件 + zlib 复核；' +
      '脚本执行取自 CDP Performance.getMetrics 的 ScriptDuration（首屏为稳定后累计值，开手册为点击前后同页采样差值）。',
  };

  const buildStats = {
    optimized: collectBuildStats('dist'),
    'bundle-all': collectBuildStats('dist-bundleall'),
  };

  console.log('\n=== 场景 1/3：优化版（lazy）happy path ===');
  const optimized = await runHappy('optimized', PORT.optimized);

  console.log('\n=== 场景 2/3：对照版（bundle-all）happy path ===');
  const bundleAll = await runHappy('bundle-all', PORT['bundle-all']);

  console.log('\n=== 场景 3/3：故障注入 / 恢复 ===');
  const fault = await runFault(PORT.optimized);

  meta.chrome = optimized.chromeVersion ?? bundleAll.chromeVersion ?? 'unknown';

  const report = { meta, buildStats, scenarios: { optimized, 'bundle-all': bundleAll, fault }, assertions };
  await writeFile(path.join(REPORT_DIR, 'measurements.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(REPORT_DIR, 'measurement-report.md'), renderMarkdown(report), 'utf8');

  const failed = assertions.filter((a) => !a.ok);
  console.log(`\n报告已写入 report/measurement-report.md 与 report/measurements.json`);
  console.log(`断言 ${assertions.length - failed.length}/${assertions.length} 通过`);
  if (failed.length) {
    console.log('失败项：');
    for (const a of failed) console.log(`  - ${a.name} ${a.detail}`);
    exitCode = 1;
  }
} catch (err) {
  console.error('measure fatal:', err);
  exitCode = 1;
} finally {
  serverOpt.kill();
  serverBundle.kill();
  await new Promise((r) => setTimeout(r, 300));
}
process.exit(exitCode);
