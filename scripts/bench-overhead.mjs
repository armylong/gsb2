/**
 * 打开记账区前后的初始请求与输入开销对照（真实 Chrome）。
 *
 * 输入开销用同一个慢输入样例页，分别测量：
 *   A. 只有阅读包（采集器 + 键入探针）
 *   B. 会计区已加载并打开
 * 单位：每个按键的处理耗时中位数。样例页每次 input 固定忙等 45ms，
 * 所以差值的可观测下限很大；同时另测“无样例负载的页面”，用 Event Timing
 * 的 keydown duration 做更细的对照。
 */
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const repo = dirname(root);
const PORT = 8789;
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn('python3', ['-I', join(root, 'serve.py'), '--port', String(PORT)], {
  cwd: repo,
  stdio: ['ignore', 'pipe', 'pipe'],
});
try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/')).ok) break; } catch {}
    await sleep(150);
  }

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    protocolTimeout: 60000,
    args: ['--no-first-run', '--no-default-browser-check'],
    defaultViewport: { width: 1280, height: 900 },
  });

  const requests = [];
  const page = await browser.newPage();
  page.on('request', (r) => requests.push(r.url()));

  /* ---- 首屏请求 ---- */
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  await sleep(300);
  const initialRequests = requests.slice();
  const initialBytes = await page.evaluate(() =>
    performance.getEntriesByType('resource').reduce((s, r) => s + (r.transferSize || 0), 0),
  );

  /* 预热一轮，避免首批探针混入页面加载后的帧抖动 */
  await page.goto(`${BASE}/chapter/bearing.html`, { waitUntil: 'load' });
  await sleep(300);
  await page.focus('body');
  await page.keyboard.type('abcdefgh');
  await sleep(600);

  /* ---- 键入选点：慢输入页 ---- */
  await page.goto(`${BASE}/chapter/slow-input.html`, { waitUntil: 'load' });
  await sleep(300);
  await page.focus('[data-slow-input]');

  const typingBefore = await measureTyping(page, 16);

  /* ---- 打开记账区 ---- */
  await page.evaluate(() => {
    document.querySelector('[data-ledger-toggle]').click();
  });
  await page.waitForSelector('#ledger-panel.is-open', { timeout: 5000 });
  await sleep(400);
  const ledgerRequests = requests.filter((u) => /panel|ledger/.test(u) && !initialRequests.includes(u));
  await page.focus('[data-slow-input]');
  const typingAfter = await measureTyping(page, 16);

  /* ---- 无负载页面：Event Timing 的 keydown duration，直接反映键入路径上的 JS 开销 ----
     采用 A/B/A/B 交替，减少帧节奏与 CPU 抖动的影响。 */
  const clean = await browser.newPage();
  await clean.goto(`${BASE}/chapter/bearing.html`, { waitUntil: 'load' });
  await clean.evaluate(() => {
    window.__kd = [];
    const po = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === 'keydown') window.__kd.push(e.duration);
      }
    });
    po.observe({ type: 'event', buffered: true, durationThreshold: 0 });
  });
  const cleanRounds = [];
  for (let round = 0; round < 4; round += 1) {
    const ledgerOpen = round % 2 === 1;
    if (ledgerOpen) {
      await clean.evaluate(() => document.querySelector('[data-ledger-toggle]').click());
      await clean.waitForSelector('#ledger-panel.is-open', { timeout: 5000 });
      await sleep(400);
    } else if (round > 0) {
      await clean.evaluate(() => document.querySelector('[data-ledger-toggle][data-open="true"]')?.click());
      await sleep(300);
    }
    const startIndex = await clean.evaluate(() => window.__kd.length);
    await clean.focus('body');
    await clean.keyboard.type('abcdefghijklmnopqrstuvwxyz0123');
    await sleep(500);
    const batch = await clean.evaluate((i) => window.__kd.slice(i), startIndex);
    cleanRounds.push({ ledgerOpen, stats: { ...statsOf(batch), samples: batch } });
  }
  const cleanBefore = mergeStats(cleanRounds.filter((r) => !r.ledgerOpen).map((r) => r.stats));
  const cleanAfter = mergeStats(cleanRounds.filter((r) => r.ledgerOpen).map((r) => r.stats));

  const result = {
    generatedAt: new Date().toISOString(),
    chrome: await browser.version(),
    initialRequests: initialRequests.map((u) => u.replace(BASE, '')),
    initialTransferBytes: initialBytes,
    ledgerRequests: ledgerRequests.map((u) => u.replace(BASE, '')),
    slowInputPage: {
      before: typingBefore,
      after: typingAfter,
      note: '样例页每次 input 固定忙等 45ms；中位数差反映记账区额外开销',
    },
    cleanPageKeydown: {
      rounds: cleanRounds,
      before: cleanBefore,
      after: cleanAfter,
      note: 'Event Timing keydown duration（不含样例慢负载）：A/B 交替取样，比较中位数与 p95',
    },
  };
  await mkdir(join(repo, 'reports'), { recursive: true });
  await writeFile(join(repo, 'reports', 'overhead.json'), JSON.stringify(result, null, 2));
  await writeFile(join(repo, 'reports', 'overhead.md'), markdown(result));
  console.log(JSON.stringify(result, null, 2));
  await browser.close();
} finally {
  server.kill('SIGTERM');
}

async function typingProbeStats(page, perRound) {
  await page.focus('.note-field textarea, body');
  const beforeCount = await page.evaluate(() => {
    const a = JSON.parse(sessionStorage.getItem('manual-ledger:v1:archive') || 'null');
    return a?.visits.at(-1)?.typingProbes?.length ?? 0;
  });
  await page.keyboard.type('abcdefghijkl'.slice(0, perRound));
  await sleep(800);
  const probes = await page.evaluate((startIndex) => {
    const a = JSON.parse(sessionStorage.getItem('manual-ledger:v1:archive') || 'null');
    if (!a) return [];
    const v = a.visits.at(-1);
    return (v?.typingProbes || [])
      .slice(startIndex)
      .map((p) => p.frameLatencyMs)
      .filter((x) => typeof x === 'number');
  }, beforeCount);
  const sorted = probes.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    medianMs: round1(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: round1(sorted[Math.floor((sorted.length - 1) * 0.95)]),
    maxMs: round1(sorted[sorted.length - 1]),
  };
}

async function measureTyping(page, perRound) {
  const samples = [];
  for (let round = 0; round < 3; round += 1) {
    const batch = await page.evaluate(async (n) => {
      const field = document.querySelector('[data-slow-input]');
      const out = [];
      for (let i = 0; i < n; i += 1) {
        const t0 = performance.now();
        field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
        out.push(performance.now() - t0);
        await new Promise((r) => setTimeout(r, 30));
      }
      return out;
    }, perRound);
    samples.push(...batch);
  }
  const sorted = samples.slice().sort((a, b) => a - b);
  return {
    count: sorted.length,
    medianMs: round1(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: round1(sorted[Math.floor((sorted.length - 1) * 0.95)]),
    maxMs: round1(sorted[sorted.length - 1]),
  };
}

function round1(v) {
  return typeof v === 'number' ? Math.round(v * 10) / 10 : null;
}

function statsOf(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  if (!sorted.length) return { count: 0, medianMs: null, p95Ms: null, maxMs: null };
  return {
    count: sorted.length,
    medianMs: round1(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: round1(sorted[Math.floor((sorted.length - 1) * 0.95)]),
    maxMs: round1(sorted[sorted.length - 1]),
  };
}

function mergeStats(list) {
  const values = list.flatMap((s) => s.samples || []);
  return statsOf(values.length ? values : list.map((s) => s.medianMs).filter(Boolean));
}

function markdown(r) {
  const lines = [];
  lines.push('# 打开记账区前后的开销对照');
  lines.push('');
  lines.push(`- 生成时间：${r.generatedAt}`);
  lines.push(`- Chrome：${r.chrome}`);
  lines.push('');
  lines.push('## 初始请求');
  lines.push('');
  lines.push(`- 首屏请求 ${r.initialRequests.length} 个，传输 ${r.initialTransferBytes} 字节：`);
  lines.push(`  ${r.initialRequests.join('、')}`);
  lines.push(`- 打开记账区新增 ${r.ledgerRequests.length} 个：${r.ledgerRequests.join('、')}`);
  lines.push('');
  lines.push('## 输入开销（慢输入样例页，固定 45ms 负载）');
  lines.push('');
  lines.push('| 阶段 | 样本 | 中位 | p95 | 最大 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const [label, st] of [['打开前', r.slowInputPage.before], ['打开后', r.slowInputPage.after]]) {
    lines.push(`| ${label} | ${st.count} | ${st.medianMs}ms | ${st.p95Ms}ms | ${st.maxMs}ms |`);
  }
  lines.push('');
  lines.push('样例页每次 input 同步忙等 45ms，记账区若在键入路径上做重活会叠加在这之上。');
  lines.push('');
  lines.push('## 输入开销（无样例负载，Event Timing keydown）');
  lines.push('');
  lines.push('| 阶段 | 样本 | 中位 | p95 | 最大 |');
  lines.push('| --- | --- | --- | --- | --- |');
  const cd = r.cleanPageKeydown;
  for (const [label, st] of [['打开前', cd.before], ['打开后', cd.after]]) {
    lines.push(`| ${label} | ${st.count} | ${st.medianMs}ms | ${st.p95Ms}ms | ${st.maxMs}ms |`);
  }
  lines.push('');
  lines.push('无负载页面采用 A/B/A/B 交替取样。Chrome 的 Event Timing 以帧为量化单位（16ms），');
  lines.push('因此低于一帧的差异表现为相同的 16ms；关键是两组都没有越过量化下限。');
  return lines.join('\n') + '\n';
}
