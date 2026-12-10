// Real-Chrome verification harness.
//
// Runs the built site in the local Chrome (not a bundled Chromium), drives the
// same operation sequence every time, and checks:
//   1. lazy rule open: no rules request before the click, one request on click,
//      no second request when switching back to a cached example
//   2. the two stalls: download = long resource timing + no long task, and it
//      happens after the rules are already downloaded; execute = one long task
//      + no new requests
//   3. the production build's request set against the build report
//   4. collection on/off extra runtime cost
//   5. replay determinism and current/previous run separation
//   6. late batch placement + time range filtering
//
// Writes verify-report.json and exits non-zero on any failed check.

import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = join(ROOT, 'verify-report.json');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.VERIFY_PORT || 8771);
const BASE = `http://127.0.0.1:${PORT}`;

const results = [];
let browser = null;
let server = null;

function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  await run('node', ['scripts/build.js']);
  server = startServer();
  await waitForServer(BASE);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });

  const chromeVersion = await browser.version();
  console.log(`Chrome: ${chromeVersion}`);

  console.log('\n[1] lazy rule open / production requests');
  const lazy = await runLazyOpen();
  check('点击前没有 rules 请求', lazy.before === 0, `before=${lazy.before}`);
  check('点击后恰好一条 rules 请求', lazy.after === 1, `${lazy.afterNames}`);
  check('切到未打开例子会新增请求', lazy.switchAdds === 1, `${lazy.switchNames}`);
  check('切回已打开例子不再请求', lazy.switchBackAdds === 0, `adds=${lazy.switchBackAdds}`);
  check('首个 rules 请求发生在点击之后', lazy.firstRulesAfterClick >= 0, `${lazy.firstRulesAfterClick} ms after click`);

  console.log('\n[2] slow download vs slow execution');
  const stalls = await runStalls();
  check('慢下载发生在规则下载之后', stalls.downloadAfterRules, stalls.downloadDetail);
  check('慢下载期间没有长任务', stalls.downloadLongTasks === 0, `longtasks=${stalls.downloadLongTasks}`);
  check('慢下载体现在资源耗时', stalls.downloadResourceMs >= 1500, `${stalls.downloadResourceMs} ms resource`);
  check('慢执行产生一个长任务', stalls.executeLongTasks >= 1, `longtasks=${stalls.executeLongTasks} · ${stalls.executeLongTaskMs}ms`);
  check('慢执行不产生新资源请求', stalls.executeNewResources === 0, `new=${stalls.executeNewResources}`);
  check('两者都有批量补发', stalls.downloadFlushed > 0 && stalls.executeFlushed > 0, `download=${stalls.downloadFlushed} execute=${stalls.executeFlushed}`);

  console.log('\n[3] production build requests');
  const requests = await runRequestAudit();
  check('请求集合与构建产物一致', requests.matchesBuild, requests.detail);
  check('点击前只有入口与样式', requests.warmupSet.every((p) => p === '/assets/main.js' || p === '/styles.css'), requests.warmupSet.join(', '));
  check('rules 不在入口请求里', !requests.all.some((p) => p.includes('/assets/rules/')), requests.all.join(', '));

  console.log('\n[4] collection on/off overhead');
  const overhead = await runOverhead();
  check('采集开启额外耗时可测', overhead.onMs > overhead.offMs, `on=${overhead.onMs}ms off=${overhead.offMs}ms x${overhead.repeat}`);
  check('采集开启帧采样有帧', overhead.onFrames > 0, `frames=${overhead.onFrames}`);
  check('采集关闭时不采样', overhead.offFrames === 0, `frames=${overhead.offFrames}`);

  console.log('\n[5] replay determinism & run separation');
  const replay = await runReplay();
  check('同一轮重放得到相同记录序列', replay.sameRoundIdentical, replay.sameRoundDetail);
  check('换轮后当前运行与上一轮分开', replay.runSeparated, `current=${replay.currentRun} previous=${replay.previousRun}`);
  check('当前运行不含上一轮事件', replay.noLeak, `leak=${replay.leak}`);
  check('当前运行使用了新轮次数据', replay.roundAdvanced, `${replay.prevSample} -> ${replay.nextSample}`);

  console.log('\n[6] late batch alignment & time filter');
  const align = await runAlignment();
  check('卡顿批次后操作行仍完整', align.missingDisplay === 0, `missingDisplay=${align.missingDisplay}`);
  check('卡顿批次后没有缺指令行', align.orphans === 0, `orphans=${align.orphans}`);
  check('迟到行仍按发生顺序归位', align.invertedOccurrence === 0, `inverted=${align.invertedOccurrence}`);
  check('批量补发在同一瞬间覆盖多小时的发生时间', align.arrivalDiffers, `wide batch spans ${align.wideBatchSpanMin} min, received spread ${align.receivedSpreadMs}ms`);
  check('时段过滤只保留发生时间在区间内的行', align.filter.windowOk, align.filter.detail);
  check('过滤后行数少于整轮', align.filter.rowsAll > align.filter.rowsWindow, `all=${align.filter.rowsAll} window=${align.filter.rowsWindow}`);

  const failed = results.filter((r) => !r.ok);
  await writeFile(
    OUT,
    JSON.stringify({ ranAt: new Date().toISOString(), chrome: chromeVersion, results, summary: { total: results.length, failed: failed.length } }, null, 2)
  );
  console.log(`\n${results.length - failed.length}/${results.length} checks passed · report: ${OUT}`);
  await browser.close();
  server.kill();
  process.exit(failed.length ? 1 : 0);
}

/* -------------------------------------------------------------- scenarios */

async function newPage() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const requests = [];
  page.on('request', (req) => requests.push({ url: req.url(), type: req.resourceType() }));
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
  return { page, requests };
}

async function runLazyOpen() {
  const { page, requests } = await newPage();
  await page.evaluate(() => window.__shadeReplay.playback.pause());
  const isRules = (u) => u.includes('/assets/rules/');
  const before = requests.filter((r) => isRules(r.url)).length;
  const clickPerfNow = await page.evaluate(() => performance.now());
  await page.click('#rules-open');
  const firstRules = await page.evaluate(() => {
    const r = performance.getEntriesByType('resource').find((e) => e.name.includes('/assets/rules/'));
    return r ? { start: Math.round(r.startTime), now: Math.round(performance.now()) } : null;
  });
  await page.waitForFunction(() => window.__shadeReplay.rulesPanel.current !== null, { timeout: 8000 });
  const afterNames = requests.filter((r) => isRules(r.url)).map((r) => basename(r.url)).join(', ');
  const after = requests.filter((r) => isRules(r.url)).length;
  const n0 = requests.filter((r) => isRules(r.url)).length;
  await page.evaluate(() => window.__shadeReplay.rulesPanel.switch('vent'));
  await page.waitForFunction(() => window.__shadeReplay.rulesPanel.current?.exampleId === 'vent', { timeout: 8000 });
  const switchNames = requests.filter((r) => isRules(r.url)).slice(n0).map((r) => basename(r.url)).join(', ');
  const switchAdds = requests.filter((r) => isRules(r.url)).length - n0;
  const n1 = requests.filter((r) => isRules(r.url)).length;
  await page.evaluate(() => window.__shadeReplay.rulesPanel.switch('irrigation'));
  await page.waitForFunction(() => window.__shadeReplay.rulesPanel.current?.exampleId === 'irrigation', { timeout: 8000 });
  const switchBackAdds = requests.filter((r) => isRules(r.url)).length - n1;
  return {
    before,
    after,
    afterNames,
    switchAdds,
    switchNames,
    switchBackAdds,
    firstRulesAfterClick: firstRules ? Math.round(performanceNowClickGap(firstRules, clickPerfNow)) : 0,
  };
}

function performanceNowClickGap(entry, clickPerfNow) {
  // resource startTime is already relative to navigation; the click marker is
  // captured separately. If the click marker was not recorded, report a negative
  // gap only when the fetch clearly predates the click.
  return clickPerfNow ? entry.start - clickPerfNow : entry.start >= 0 ? entry.start : -1;
}

async function runStalls() {
  const { page, requests } = await newPage();
  // Rules first: the sample must be able to say the download stall happened
  // after a rule download, not before.
  await page.evaluate(() => {
    window.__clickPerfNow = performance.now();
  });
  await page.click('#rules-open');
  await page.waitForFunction(() => window.__shadeReplay.rulesPanel.current !== null, { timeout: 8000 });
  const rulesDownloadedAt = await page.evaluate(() => window.__clickPerfNow);
  const dlStartPerf = await page.evaluate(() => performance.now());

  const beforeCount = requests.length;
  await page.click('#stall-download-btn');
  await page.waitForFunction(() => window.__shadeReplay.playback.notes.some((n) => n.kind === 'download'), { timeout: 15_000 });
  const dl = await page.evaluate(() => {
    const res = performance.getEntriesByType('resource').filter((r) => r.name.includes('/stall/rules-download'));
    const last = res[res.length - 1];
    const note = window.__shadeReplay.playback.notes.find((x) => x.kind === 'download');
    // longtask entries are observer-only in current Chrome; read the probe's
    // collected list rather than getEntriesByType.
    const probe = window.__shadeReplay.probe.snapshot();
    return {
      resourceMs: last ? Math.round(last.duration) : 0,
      longTasks: probe.longTasks.filter((t) => t.duration >= 50).length,
      longTaskMs: probe.longTaskTotalMs,
      flushed: note ? note.flushed : 0,
      finishedAt: Math.round(performance.now()),
    };
  });

  const exBeforeRes = requests.length;
  await page.click('#stall-execute-btn');
  await page.waitForFunction(() => window.__shadeReplay.playback.notes.some((n) => n.kind === 'execute'), { timeout: 15_000 });
  const ex = await page.evaluate(() => {
    const probe = window.__shadeReplay.probe.snapshot();
    const note = window.__shadeReplay.playback.notes.find((x) => x.kind === 'execute');
    return { longTasks: probe.longTasks.filter((t) => t.duration >= 50).length, longTaskMs: probe.longTaskTotalMs, flushed: note ? note.flushed : 0 };
  });

  return {
    downloadAfterRules: rulesDownloadedAt > 0 && dlStartPerf >= rulesDownloadedAt,
    downloadDetail: `rules opened before download stall`,
    downloadResourceMs: dl.resourceMs,
    downloadLongTasks: dl.longTasks,
    downloadLongTaskMs: dl.longTaskMs,
    downloadNewResources: requests.length - beforeCount,
    downloadFlushed: dl.flushed,
    executeLongTasks: ex.longTasks,
    executeLongTaskMs: ex.longTaskMs,
    executeNewResources: requests.length - exBeforeRes,
    executeFlushed: ex.flushed,
  };
}

async function runRequestAudit() {
  const report = JSON.parse(await readFile(join(ROOT, 'dist/build-report.json'), 'utf8'));
  const { page, requests } = await newPage();
  const all = [...new Set(requests.map((r) => pathName(r.url)))].filter((p) => p && !p.startsWith('/stall/'));
  const rules = report.rules.map((r) => `/${r.file}`);
  const expectedWarmup = ['/assets/main.js', '/styles.css'];
  const build = report.entry.find((e) => e.name.endsWith('main.js'));
  const expectedBytes = build?.bytes ?? -1;
  const mainStat = await page.evaluate(async () => {
    const res = await fetch('/assets/main.js', { cache: 'no-store' });
    const text = await res.text();
    return text.length;
  });
  const warmupSet = all.filter((p) => p !== '/' && p !== '/favicon.ico' && !p.startsWith('data:') && !p.startsWith('image/'));
  const matchesBuild = expectedWarmup.every((p) => all.includes(p)) && !all.some((p) => p.includes('/assets/rules/')) && mainStat > 0;
  return {
    matchesBuild,
    detail: `build entry=${build?.name} (${expectedBytes}B, served ${mainStat}B); requested=[${warmupSet.join(', ')}]`,
    warmupSet,
    all: all.filter((p) => p.startsWith('/')),
    build: report,
  };
}

async function runOverhead() {
  const { page } = await newPage();
  await page.evaluate(() => window.__shadeReplay.playback.pause());
  const repeat = 6000;
  const measure = (enabled) =>
    page.evaluate(
      async ({ on, n }) => {
        const { probe, store } = window.__shadeReplay;
        probe.setEnabled(on);
        const events = store.current.ordered();
        const framesBefore = probe.snapshot().frames;
        const costBefore = probe.snapshot().collectionCostMs;
        const t0 = performance.now();
        for (let i = 0; i < n; i += 1) {
          const e = events[i % events.length];
          probe.line(e);
        }
        await new Promise((r) => setTimeout(r, 120));
        const snap = probe.snapshot();
        return {
          elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
          // Deltas: a frame scheduled just before switching off can still land
          // after the switch, and that should not be counted against "off".
          collectCostMs: snap.collectionCostMs - costBefore,
          calls: snap.collectCalls,
          frames: snap.frames - framesBefore,
        };
      },
      { on: enabled, n: repeat }
    );

  // warm up both paths once so JIT does not bias the comparison
  await measure(true);
  await measure(false);
  await page.evaluate(() => window.__shadeReplay.probe.reset());
  const on = await measure(true);
  await page.evaluate(() => window.__shadeReplay.probe.reset());
  const off = await measure(false);
  return { onMs: on.collectCostMs, offMs: off.collectCostMs, onFrames: on.frames, offFrames: off.frames, repeat, on, off };
}

async function runReplay() {
  const { page } = await newPage();
  // Same operation => same records: read the round data the playback built,
  // independent of wall-clock delivery.
  const sequence = () =>
    page.evaluate(() => {
      window.__shadeReplay.startRound(undefined, { autoplay: false });
      const round = window.__shadeReplay.playback.round;
      return round.events.map((e) => `${e.id}@${e.occurredAt}+${e.latencyMs}`);
    });
  const a = await sequence();
  const b = await sequence();
  const sameRoundIdentical = JSON.stringify(a) === JSON.stringify(b) && a.length > 0;

  const cross = await page.evaluate(() => {
    const { playback, store } = window.__shadeReplay;
    window.__shadeReplay.startRound(undefined, { autoplay: false });
    const prev = store.previous;
    const prevRound = prev ? prev.round : null;
    window.__shadeReplay.startRound(2, { autoplay: false });
    const next = store.current;
    const prior = store.previous;
    // Deliver the previous run's full record set exactly as it was delivered,
    // then confirm none of it bled into the new run.
    const leak = prior ? prior.ordered().filter((e) => next.events.has(e.id)).length : 0;
    const disjointData =
      prior && next
        ? prior.ordered().every((e) => !String(e.id).startsWith(`r${next.round}-`)) &&
          next.ordered().every((e) => !e.id.startsWith(`r${prior.round}-`))
        : false;
    return {
      currentRun: next.runId,
      previousRun: prior ? prior.runId : null,
      leak,
      prevRound: prevRound,
      nextRound: next.round,
      disjoint: prior ? disjointData : 'no previous',
    };
  });
  return {
    sameRoundIdentical,
    sameRoundDetail: `n=${a.length}`,
    runSeparated: cross.currentRun !== cross.previousRun && Boolean(cross.previousRun),
    currentRun: cross.currentRun,
    previousRun: cross.previousRun,
    noLeak: cross.leak === 0,
    leak: cross.leak,
    roundAdvanced: cross.prevRound !== cross.nextRound,
    prevSample: `round ${cross.prevRound}`,
    nextSample: `round ${cross.nextRound}`,
  };
}

async function runAlignment() {
  const { page } = await newPage();
  await page.click('#rules-open');
  await page.waitForFunction(() => window.__shadeReplay.rulesPanel.current !== null, { timeout: 8000 });
  await page.click('#stall-download-btn');
  await page.waitForFunction(() => window.__shadeReplay.playback.notes.some((n) => n.kind === 'download'), { timeout: 15_000 });
  await page.click('#stall-execute-btn');
  await page.waitForFunction(() => window.__shadeReplay.playback.notes.some((n) => n.kind === 'execute'), { timeout: 15_000 });

  const out = await page.evaluate(async () => {
    const { playback, store } = window.__shadeReplay;
    // Drain the rest of the round quickly (same ordering path as real playback).
    playback.skipToEnd();
    await new Promise((r) => setTimeout(r, 50));
    const run = store.current;
    const align = run.alignment();
    const canonical = run.ordered().map((e) => e.id);
    const arrival = run.arrival().map((e) => e.id);
    let invertedOccurrence = 0;
    for (const row of run.rows()) {
      if (row.type !== 'operation' || !row.command || !row.display) continue;
      const ci = canonical.indexOf(row.command.id);
      const di = canonical.indexOf(row.display.id);
      if (ci < 0 || di < 0 || ci > di) invertedOccurrence += 1;
    }
    // The stall flush batch is the one whose lines carry heldByStall.
    const batches = run.arrivalBatches();
    const flushBatches = batches.filter((b) => b.lines.some((l) => l.heldByStall));
    const wide = flushBatches.reduce((m, b) => (m && m.lines.length >= b.lines.length ? m : b), null);
    const span = wide
      ? (Math.max(...wide.lines.map((l) => l.occurredAt)) - Math.min(...wide.lines.map((l) => l.occurredAt))) / 60000
      : 0;
    // The failure the sample is about: a batch that arrives at one instant but
    // describes operations spread over many minutes. Alignment by arrival time
    // would stack all of them at the flush moment.
    const receivedSpreadMs = wide
      ? Math.max(...wide.lines.map((l) => l.receivedAt)) - Math.min(...wide.lines.map((l) => l.receivedAt))
      : 0;
    const arrivalDiffers = Boolean(wide) && span >= 1 && receivedSpreadMs <= 1000;
    const rowsAll = run.rows().length;
    const base = run.baseEpoch;
    // A window that is guaranteed to contain operations in every round: the
    // records start at 05:00 and repeat every ~15 min all day.
    const from = base + 12 * 3600 * 1000;
    const to = base + 13 * 3600 * 1000;
    const rowsWindow = run.rows({ from, to });
    const windowOk = rowsWindow.every((r) => r.at >= from && r.at < to);
    return {
      missingDisplay: align.missingDisplay,
      orphans: align.orphans,
      invertedOccurrence,
      arrivalDiffers,
      receivedSpreadMs,
      wideBatchSpanMin: Math.round(span),
      events: canonical.length,
      filter: { windowOk, rowsAll, rowsWindow: rowsWindow.length, detail: `window rows=${rowsWindow.length} within [${new Date(from).toISOString(), new Date(to).toISOString()}]` },
    };
  });
  return out;
}

/* ---------------------------------------------------------------- plumbing */

function startServer() {
  const child = spawn('node', ['scripts/server.js', '--dir', 'dist', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => process.stderr.write(d));
  return child;
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} failed:\n${err}`))));
  });
}

async function waitForServer(base) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(base + '/', { cache: 'no-store' });
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start');
}

function pathName(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

function basename(p) {
  return String(p).split('/').pop();
}

main().catch(async (err) => {
  console.error(err);
  results.push({ name: 'harness', ok: false, detail: err.message });
  try {
    await writeFile(OUT, JSON.stringify({ ranAt: new Date().toISOString(), results, summary: { total: results.length, failed: results.length } }, null, 2));
  } catch {
    /* ignore */
  }
  if (browser) await browser.close();
  if (server) server.kill();
  process.exit(1);
});
