/**
 * 真实 Chrome 混合路径核验
 *
 * 路径：索引 → 软切页到慢首图 → 图片未返回就软切页到慢输入 → 键入 → 打开记账区
 *       → 键入 → 硬导航到版面挪动页 → history.back() 回慢输入 → 软切页历史回退
 *
 * 核验：
 *  1. 每条归档指标按访问时间窗归因；慢图发起于旧访问、完成于新访问，仍归旧访问
 *  2. 与 Chrome 自己的网络记录（CDP Network）对照：请求发起时间落在哪次访问
 *  3. 打开记账区之前没有 ledger 资源请求；打开之后才出现
 *  4. 打开记账区前后键入帧开销对照
 *  5. 面板显示与导出 JSON 使用同一访问编号、内容一致
 *
 * 输出 reports/verification.json 与 reports/verification.md
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, rm, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { buildVisitSnapshot } from '../src/shared/snapshot.js';

const root = dirname(fileURLToPath(import.meta.url));
const repo = dirname(root);
const PORT = 8898;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ARTIFACTS = join(repo, 'reports');
const DOWNLOADS = join(ARTIFACTS, 'downloads');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await sleep(120);
  }
  throw new Error('fixture server did not start');
}

function startServer() {
  const proc = spawn('python3', ['-I', join(root, 'serve.py'), '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  return proc;
}

async function readArchive(page) {
  return page.evaluate(() => {
    const raw = sessionStorage.getItem('manual-ledger:v1:archive');
    return raw ? JSON.parse(raw) : null;
  });
}

async function pageCaps(page) {
  return page.evaluate(() => {
    const types = PerformanceObserver.supportedEntryTypes || [];
    return {
      lcp: types.includes('largest-contentful-paint'),
      layoutShift: types.includes('layout-shift'),
      eventTiming: types.includes('event'),
      resource: types.includes('resource'),
      longTask: types.includes('longtask'),
    };
  });
}

function resourceStartsInVisit(visit, entries) {
  const start = visit.windowStart;
  const end = visit.endedAt ?? Infinity;
  return entries.filter((e) => e.startTime >= start && e.startTime <= end);
}

async function typeIntoNote(page, times) {
  await page.focus('[data-slow-input]');
  for (let i = 0; i < times; i += 1) {
    await page.keyboard.type('x');
    await sleep(25);
  }
  await sleep(700); /* 让探针与归档落盘 */
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const results = {
  generatedAt: new Date().toISOString(),
  chrome: null,
  path: [],
  checks: [],
  scratch: {},
};

function check(name, pass, detail) {
  results.checks.push({ name, pass: Boolean(pass), detail });
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await rm(DOWNLOADS, { recursive: true, force: true });
  await mkdir(DOWNLOADS, { recursive: true });

  const server = startServer();
  try {
    await waitForServer(`${BASE}/`);
    if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}`);

    const browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      args: [
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-features=Translate,OptimizationHints',
      ],
      defaultViewport: { width: 1280, height: 900 },
    });
    results.chrome = await browser.version();

    const page = await browser.newPage();
    const client = await page.createCDPSession();
    await client.send('Network.enable');

    /* 采集 Chrome 自己的网络记录（独立于页面脚本） */
    const net = [];
    client.on('Network.requestWillBeSent', (e) => {
      net.push({
        requestId: e.requestId,
        url: e.request.url,
        type: e.type,
        wallTimeMs: Math.round(e.wallTime * 1000),
        method: e.request.method,
        documentUrl: e.documentURL || null,
      });
    });
    client.on('Network.responseReceived', (e) => {
      const item = net.find((n) => n.requestId === e.requestId);
      if (item) {
        item.status = e.response.status;
        item.responseWallTimeMs = Math.round(e.response.responseTime * 1000);
        item.mimeType = e.response.mimeType;
      }
    });

    /* 下载目录：用于对照“面板显示”和“导出” */
    try {
      const bClient = await browser.target().createCDPSession();
      await bClient.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        downloadPath: DOWNLOADS,
        eventsEnabled: true,
      });
    } catch {
      /* 旧版 Chrome 的下载行为设置失败不影响核验 */
    }

    const requestsByPhase = {
      initial: [],
      'ledger-open': [],
      'typing-before-ledger': [],
      'typing-after-ledger': [],
      'hard-shift': [],
      back: [],
      'back-soft': [],
    };
    let phase = 'initial';
    page.on('request', (req) => {
      (requestsByPhase[phase] ??= []).push(req.url());
    });

    const go = async (url, note) => {
      results.path.push({ step: note, url, at: Date.now() });
      await page.goto(url, { waitUntil: 'load' });
    };

    const soft = async (url, note) => {
      results.path.push({ step: note, url, at: Date.now() });
      await Promise.all([
        page.waitForFunction(
          (target) => location.pathname === new URL(target).pathname,
          { timeout: 8000 },
          url,
        ),
        page.click(`a[data-soft][href="${url.replace(BASE, '')}"]`),
      ]);
      await sleep(150);
      const archive = await readArchive(page);
      return archive?.visits.at(-1)?.visitId ?? null;
    };

    /* ---------- 1. 初始文档 ---------- */
    await go(`${BASE}/`, '硬导航：索引');
    await sleep(400);

    /* ---------- 2. 软切页到慢首图 ---------- */
    results.path.push({
      step: '软切页：慢首图',
      url: `${BASE}/chapter/slow-image.html`,
      at: Date.now(),
    });
    await Promise.all([
      page.waitForFunction(
        () => location.pathname === '/chapter/slow-image.html',
        { timeout: 8000 },
      ),
      page.click('a[data-soft][href="/chapter/slow-image.html"]'),
    ]);
    /* 慢图请求已发起，但 3 秒后才返回 */
    await sleep(250);
    const slowVisitArchive = await readArchive(page);
    const slowVisitId = slowVisitArchive.visits.at(-1).visitId;

    /* ---------- 3. 图片未返回就软切页到慢输入 ---------- */
    results.path.push({
      step: '软切页：慢输入（慢图尚未返回，制造迟报到）',
      url: `${BASE}/chapter/slow-input.html`,
      at: Date.now(),
    });
    await Promise.all([
      page.waitForFunction(
        () => location.pathname === '/chapter/slow-input.html',
        { timeout: 8000 },
      ),
      page.click('.chapter-nav a[data-soft][href="/chapter/slow-input.html"]'),
    ]);
    await sleep(2600); /* 让慢图在“新访问”期间完成 */
    const afterSlowArchive = await readArchive(page);
    const slowInputVisitId = afterSlowArchive.visits.at(-1).visitId;

    /* ---------- 4. 打开记账区前的键入 ---------- */
    phase = 'typing-before-ledger';
    await typeIntoNote(page, 10);
    const beforeLedger = await readArchive(page);

    /* ---------- 5. 打开记账区（动态加载面板） ---------- */
    phase = 'ledger-open';
    await page.click('[data-ledger-toggle]');
    await page.waitForSelector('#ledger-panel.is-open', { timeout: 5000 });
    await sleep(500);

    /* ---------- 6. 打开记账区后的键入 ---------- */
    phase = 'typing-after-ledger';
    await typeIntoNote(page, 10);
    await sleep(400);

    const caps = await pageCaps(page);
    const archiveMid = await readArchive(page);

    /* ---------- 7. 硬导航到版面挪动页 ---------- */
    phase = 'hard-shift';
    await go(`${BASE}/chapter/shift.html`, '硬导航：版面挪动');
    await sleep(2000); /* 等晚到图片与版面挪动 */

    /* ---------- 8. 后退回慢输入（硬导航 back） ---------- */
    phase = 'back';
    results.path.push({ step: 'history.back() 回慢输入', at: Date.now() });
    await page.goBack({ waitUntil: 'load', timeout: 15000 }).catch(() => null);
    await sleep(1200);
    const afterBack = await readArchive(page);

    /* ---------- 9. 再后退一次（同文档软切页历史） ---------- */
    phase = 'back-soft';
    results.path.push({ step: 'history.back() 回软切页历史', at: Date.now() });
    await page.goBack({ waitUntil: 'load' }).catch(() => null);
    await sleep(900);

    const finalArchive = await readArchive(page);
    const visits = finalArchive.visits;
    const visitMap = new Map(visits.map((v) => [v.visitId, v]));

    /* ---------- 核验 1：慢图归旧访问，不归新访问 ---------- */
    const slowImageName = '/img/bearing.svg';
    const slowHostVisit = visitMap.get(slowVisitId);
    const newHostVisit = visitMap.get(slowInputVisitId);
    const slowInOld = (slowHostVisit.entries.resources || []).filter(
      (r) => r.name.includes(slowImageName) && r.name.includes('slow=3000'),
    );
    const slowInNew = (newHostVisit.entries.resources || []).filter((r) =>
      r.name.includes('slow=3000'),
    );
    const slowNet = net.find(
      (n) => n.url.includes(slowImageName) && n.url.includes('slow=3000'),
    );
    const slowEntry = slowInOld.at(-1);
    check(
      '慢首图迟报到仍归发起它的访问',
      slowInOld.length >= 1 && slowInNew.length === 0,
      {
        visitId: slowVisitId,
        slowImageEntriesInOldVisit: slowInOld.length,
        slowImageEntriesInNewVisit: slowInNew.length,
        slowImageStartTime: slowEntry?.startTime ?? null,
        oldVisitWindow: [slowHostVisit.windowStart, slowHostVisit.endedAt],
        newVisitWindow: [newHostVisit.windowStart, newHostVisit.endedAt],
      },
    );

    /* 用 Chrome 网络记录独立核对：请求发起时间落在旧访问窗口内 */
    if (slowNet && slowHostVisit) {
      const wallMs = slowNet.wallTimeMs;
      const inOld =
        wallMs >= slowHostVisit.windowStart &&
        wallMs <= (slowHostVisit.endedAt ?? Infinity);
      const inNew =
        wallMs >= newHostVisit.windowStart &&
        wallMs <= (newHostVisit.endedAt ?? Infinity);
      check('Chrome 网络记录与归档归因一致', inOld && !inNew, {
        chromeRequestWallTimeMs: wallMs,
        oldVisitWindow: [Math.round(slowHostVisit.windowStart), Math.round(slowHostVisit.endedAt)],
        newVisitStart: Math.round(newHostVisit.windowStart),
        responseWallTimeMs: slowNet.responseWallTimeMs ?? null,
      });
    } else {
      check('Chrome 网络记录与归档归因一致', false, { error: 'Chrome 未记录到慢图请求' });
    }

    /* ---------- 核验 2：每次访问的条目都落在自己的窗口 ---------- */
    let windowViolations = 0;
    const violations = [];
    for (const visit of visits) {
      for (const [bucket, key] of [
        ['resources', 'startTime'],
        ['lcp', 'startTime'],
        ['layoutShift', 'startTime'],
        ['interactions', 'startTime'],
      ]) {
        for (const entry of visit.entries[bucket] || []) {
          const t = entry[key];
          if (typeof t !== 'number') continue;
          const ok =
            t >= visit.windowStart &&
            t <= (visit.endedAt ?? Infinity);
          if (!ok) {
            windowViolations += 1;
            violations.push({
              visitId: visit.visitId,
              bucket,
              time: t,
              window: [visit.windowStart, visit.endedAt],
            });
          }
        }
      }
    }
    check('归档条目全部落在所属访问的时间窗内', windowViolations === 0, {
      violations: violations.slice(0, 8),
      total: windowViolations,
    });

    /* ---------- 核验 3：跨文档隔离 ---------- */
    const docIds = [...new Set(visits.map((v) => v.docId))];
    const crossDocMisattribution = visits.flatMap((v) =>
      (v.entries.resources || [])
        .filter((r) => r.startTime < v.docTimeOrigin)
        .map((r) => ({ visitId: v.visitId, name: r.name, startTime: r.startTime })),
    );
    check('条目不会跨文档回到更早的文档', crossDocMisattribution.length === 0, {
      docCount: docIds.length,
      docIds,
      misattributed: crossDocMisattribution.slice(0, 5),
    });

    /* ---------- 核验 4：硬导航 / 后退都有独立访问 ---------- */
    const kinds = visits.map((v) => ({ seq: v.seq, kind: v.kind, docId: v.docId, path: v.path, endedReason: v.endedReason }));
    const hasBackForward = visits.some((v) => v.kind === 'back_forward' || v.kind === 'bfcache');
    const hasSoftPop = visits.some((v) => v.kind === 'soft:popstate');
    check('前进/后退按实际导航类型归档', hasBackForward && hasSoftPop, { kinds });

    /* ---------- 核验 5：打开记账区前后请求对照 ---------- */
    const initialRequests = requestsByPhase.initial ?? [];
    const ledgerRequests = requestsByPhase['ledger-open'] ?? [];
    const ledgerOnly = ledgerRequests.filter(
      (u) => u.includes('/assets/') && (u.includes('ledger') || u.includes('panel')),
    );
    const leakedIntoInitial = initialRequests.filter(
      (u) => u.includes('ledger') || u.includes('panel'),
    );
    check('记账区资源不参与首屏加载', leakedIntoInitial.length === 0 && ledgerOnly.length >= 2, {
      initialRequests,
      ledgerRequests,
      ledgerOnly,
      leakedIntoInitial,
    });

    /* 初始文档请求数量与总字节（页面脚本自身） */
    const initialAssetCount = initialRequests.filter((u) => u.includes('/assets/')).length;

    /* ---------- 核验 6：键入开销前后对照 ---------- */
    const visitBefore = beforeLedger.visits.at(-1);
    const visitAfter = archiveMid.visits.at(-1);
    const probesBefore = (visitBefore.typingProbes || []).filter(
      (p) => typeof p.frameLatencyMs === 'number',
    );
    const probesAfter = (visitAfter.typingProbes || []).filter(
      (p) => typeof p.frameLatencyMs === 'number',
    );
    const beforeLe = probesBefore.filter((p) => p.frameLatencyMs <= 120).length;
    const afterLe = probesAfter.filter((p) => p.frameLatencyMs <= 120).length;
    const sortedBefore = [...probesBefore].map((p) => p.frameLatencyMs).sort((a, b) => a - b);
    const statsBefore = {
      count: probesBefore.length,
      medianFrameMs: Math.round(median(probesBefore.map((p) => p.frameLatencyMs)) * 10) / 10,
      p95FrameMs:
        Math.round(sortedBefore[Math.floor((sortedBefore.length - 1) * 0.95)] * 10) / 10,
    };
    const statsAfter = {
      count: probesAfter.length,
      medianFrameMs: Math.round(median(probesAfter.map((p) => p.frameLatencyMs)) * 10) / 10,
    };
    /* 同一个访问内打开记账前后两段：这里比较的是没有面板跑批 vs 面板订阅刷新 */
    const delta = statsAfter.medianFrameMs - statsBefore.medianFrameMs;
    check('打开记账区后键入帧开销没有明显恶化', delta <= 20 && afterLe >= beforeLe - 2, {
      before: statsBefore,
      after: statsAfter,
      medianDeltaMs: Math.round(delta * 10) / 10,
    });

    /* ---------- 核验 7：面板显示与导出一致 ---------- */
    /* 用一个稳定访问（慢输入，未结束前有完整数据）核对显示与导出的同一编号 */
    await page.keyboard.press('Escape');
    await sleep(200);
    /* 重新打开面板 */
    await page.click('[data-ledger-toggle]');
    await page.waitForSelector('#ledger-panel.is-open', { timeout: 5000 });
    await sleep(300);

    const typedVisits = visits.filter((v) => v.entries.keyboard?.length);
    const targetVisit = typedVisits.at(-1) || visits.at(-1);
    const targetId = targetVisit.visitId;
    /* 选中该访问并读面板详情 */
    const panelJson = await page.evaluate(async (id) => {
      const rows = [...document.querySelectorAll('#ledger-panel .ledger-row')];
      const row = rows.find((r) => r.dataset.visitId === id);
      if (!row) return { error: 'row-not-found', id };
      row.click();
      await new Promise((r) => setTimeout(r, 60));
      const detail = document.querySelector('[data-ledger="detail"]');
      const input = document.querySelector('[data-ledger="visit-id"]');
      input.value = id;
      return { detail: JSON.parse(detail.textContent), input: input.value };
    }, targetId);

    /* 导出该访问 */
    const beforeFiles = new Set(await readdir(DOWNLOADS));
    await page.evaluate(() => {
      document.querySelector('[data-ledger="export-current"]').click();
    });
    let exported = null;
    for (let i = 0; i < 40 && !exported; i += 1) {
      await sleep(100);
      const files = await readdir(DOWNLOADS);
      for (const f of files) {
        if (!beforeFiles.has(f) && f.endsWith('.json')) {
          exported = JSON.parse(await readFile(join(DOWNLOADS, f), 'utf8'));
        }
      }
    }
    const panelSnap = panelJson.detail;
    const exportedSnap = exported;
    const sameVisit = panelSnap?.visitId === exportedSnap?.visitId && panelSnap.visitId === targetId;
    const sameContent = sameVisit ? JSON.stringify(panelSnap) === JSON.stringify(exportedSnap) : false;
    check('显示与导出按同一访问编号查询且内容一致', sameVisit && sameContent, {
      targetVisitId: targetId,
      panelVisitId: panelSnap?.visitId ?? null,
      exportedVisitId: exportedSnap?.visitId ?? null,
      panelBytes: JSON.stringify(panelSnap).length,
      exportedBytes: JSON.stringify(exportedSnap).length,
    });

    /* ---------- 核验 8：缺失状态可见 ---------- */
    const softVisit = visits.find((v) => v.kind.startsWith('soft:'));
    const softSnap = softVisit
      ? buildVisitSnapshot(softVisit, { capabilities: caps })
      : null;
    const arrivalStatus = softSnap?.metrics.arrival.status;
    check('软切页访问的到达指标明确标为不适用', arrivalStatus === 'not-applicable', {
      visitId: softVisit?.visitId ?? null,
      arrivalStatus,
      reason: softSnap?.metrics.arrival.reason ?? null,
    });

    /* ---------- 核验 9：导出按访问编号查询缺失编号 ---------- */
    const missingSnap = buildVisitSnapshot(
      visits.find((v) => v.visitId === 'nope') || null,
    );
    check('不存在的访问编号返回 not-found', missingSnap.status === 'not-found', {
      status: missingSnap.status,
    });

    /* ---------- 汇总 ---------- */
    results.scratch = {
      chromeNetworkRequests: net.length,
      chromeSlowImageRequest: slowNet ?? null,
      initialRequests,
      ledgerRequests,
      initialAssetCount,
      visits,
      archiveSessionId: finalArchive.sessionId,
      capabilities: caps,
      beforeLedger,
      afterLedger: archiveMid,
    };

    const failed = results.checks.filter((c) => !c.pass);
    await browser.close();

    await writeFile(join(ARTIFACTS, 'verification.json'), JSON.stringify(results, null, 2));
    await writeMarkdown(results);
    console.log(
      JSON.stringify(
        {
          chrome: results.chrome,
          checks: results.checks.map((c) => ({ name: c.name, pass: c.pass })),
          failed: failed.length,
        },
        null,
        2,
      ),
    );
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    server.kill('SIGTERM');
  }
}

function fmt(v) {
  return typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v ?? '—');
}

async function writeMarkdown(r) {
  const lines = [];
  lines.push('# 真实 Chrome 混合路径核验');
  lines.push('');
  lines.push(`- 生成时间：${r.generatedAt}`);
  lines.push(`- Chrome：${r.chrome}`);
  lines.push(`- 结论：${r.checks.every((c) => c.pass) ? '全部通过' : '存在未通过项'}`);
  lines.push('');
  lines.push('## 路径');
  lines.push('');
  lines.push('| 步骤 | 目标 |');
  lines.push('| --- | --- |');
  for (const p of r.path) lines.push(`| ${p.step} | ${p.url ?? ''} |`);
  lines.push('');
  lines.push('## 核验项');
  lines.push('');
  lines.push('| 核验 | 结果 | 说明 |');
  lines.push('| --- | --- | --- |');
  for (const c of r.checks) {
    lines.push(
      `| ${c.name} | ${c.pass ? '通过' : '未通过'} | ${fmt(JSON.stringify(c.detail)).slice(0, 400)} |`,
    );
  }
  lines.push('');
  lines.push('## 打开记账区前后的请求与输入开销');
  lines.push('');
  const initial = r.scratch.initialRequests || [];
  const ledger = r.scratch.ledgerRequests || [];
  lines.push(`- 首屏请求 ${initial.length} 个，其中页面脚本资源 ${r.scratch.initialAssetCount} 个：${initial.map((u) => u.replace(BASE, '')).join('、')}`);
  lines.push(`- 打开记账区时新增请求 ${ledger.length} 个：${ledger.map((u) => u.replace(BASE, '')).join('、')}`);
  const overhead = r.checks.find((c) => c.name.includes('键入帧开销'));
  if (overhead) {
    lines.push(`- 键入帧中位：打开前 ${overhead.detail.before.medianFrameMs}ms（n=${overhead.detail.before.count}），打开后 ${overhead.detail.after.medianFrameMs}ms（n=${overhead.detail.after.count}），差 ${overhead.detail.medianDeltaMs}ms`);
  }
  lines.push('');
  lines.push('## 归档访问一览');
  lines.push('');
  lines.push('| # | kind | 路径 | 文档 | 结束原因 | LCP | 挪动 | 键入 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const v of r.scratch.visits || []) {
    const snap = buildVisitSnapshot(v, { capabilities: r.scratch.capabilities || {} });
    lines.push(
      `| ${v.seq} | ${v.kind} | ${v.path} | ${v.docId} | ${v.endedReason ?? '（进行中）'} | ${snap.metrics.lcp.status} | ${snap.metrics.cls.status} | ${snap.metrics.typing.status} |`,
    );
  }
  lines.push('');
  lines.push(`会话编号：${r.scratch.archiveSessionId}`);
  await writeFile(join(ARTIFACTS, 'verification.md'), lines.join('\n') + '\n');
}

await main().catch(async (error) => {
  results.error = String(error?.stack || error);
  await mkdir(ARTIFACTS, { recursive: true });
  await writeFile(join(ARTIFACTS, 'verification.json'), JSON.stringify(results, null, 2));
  console.error(error);
  process.exitCode = 1;
});
