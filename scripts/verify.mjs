#!/usr/bin/env node
/**
 * 真实浏览器（Chromium/Playwright）复核脚本。
 *
 * 前置：npx vite build && node scripts/server.mjs（本脚本会自行拉起 2Mbps/120ms 服务）
 *
 * 覆盖：
 *  1. 冷开工单不下载录音；10 个分散位置 × 两版各 2s 的真实传输总量 <= 6 MiB（服务端字节计数）
 *  2. 两版听到同一次敲键：离线调度复算的发声工单时刻与标注相差 <= 80ms
 *  3. 慢网竞态：快速连点多个位置/版本，仅最后一次确认的位置/版本发声，迟到响应被丢弃
 *  4. 缺录(gap) 与 取片失败(blocked) 状态可区分；断线后已缓存分片可继续听；恢复后续播原时刻
 *  5. 重开工单/刷新后状态持久化；窄屏布局可用；键盘操作可达
 *
 * 输出 verify-results/browser.json，退出码非 0 表示有 FAIL。
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'verify-results');
const PORT = 5191;
const BASE = `http://127.0.0.1:${PORT}`;
const LIMIT_BYTES = 6 * 1024 * 1024;
const TIMING_LIMIT_MS = 80;

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.error('未安装 playwright（optionalDependencies）。纯 Node 复算可改跑：npm run verify:calc');
  process.exit(2);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function api(path, opts) {
  const resp = await fetch(`${BASE}${path}`, opts);
  return resp.json();
}

function startServer() {
  const child = spawn(
    process.execPath,
    ['scripts/server.mjs', '--root', 'dist', '--port', String(PORT), '--bandwidth', '2000000', '--latency', '0.12'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('服务器启动超时')), 10000);
    child.stdout.on('data', (d) => {
      if (String(d).includes('静态服务')) {
        clearTimeout(t);
        resolve(child);
      }
    });
    child.on('exit', (code) => reject(new Error(`服务器退出 ${code}`)));
  });
}

const results = [];
function record(name, pass, detail = {}) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : '  ' + JSON.stringify(detail)}`);
}

async function waitFor(page, fn, { timeout = 8000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const v = await page.evaluate(fn);
      if (v) return v;
      last = v;
    } catch (e) {
      last = String(e?.message ?? e);
    }
    await sleep(100);
  }
  throw new Error(`等待超时: ${label} (last=${JSON.stringify(last)})`);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const server = await startServer();

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const failedRequests = [];
  page.on('requestfailed', (r) => failedRequests.push({ url: r.url(), err: r.failure()?.errorText }));

  try {
    // ---------- 0. 冷开：只下清单，不碰录音 ----------
    await api('/__stats/reset', { method: 'POST' });
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await waitFor(page, () => !!window.reviewApp?._debugState().manifest);
    const cold = await api('/__stats');
    const coldAudioReqs = cold.rangeRequests; // Range 请求只可能来自音频分片
    record('冷开工单不下载录音', coldAudioReqs === 0, {
      requests: cold.requests,
      rangeRequests: cold.rangeRequests,
      bytes: cold.bytes,
    });

    const manifest = await page.evaluate(() => window.reviewApp._debugState().manifest);
    const wo = manifest.workOrders[0];

    // ---------- 1. 流量预算：10 位置 × 两版各 2s ----------
    await api('/__stats/reset', { method: 'POST' });
    const span = wo.durationSec;
    const targets = [];
    for (let i = 0; i < 10; i++) {
      const t = span * (0.05 + (0.9 * i) / 9);
      const s = wo.strikes
        .filter((x) => x.versions.pre.available && x.versions.post.available)
        .map((x) => ({ x, d: Math.abs(x.jobTimeSec - t) }))
        .sort((a, b) => a.d - b.d)[0].x;
      if (!targets.find((y) => y.id === s.id)) targets.push(s);
    }
    for (const s of targets) {
      for (const v of ['pre', 'post']) {
        await page.evaluate(
          ({ id, ver }) => {
            const app = window.reviewApp;
            const eng = app._debugEnsureEngine();
            return eng.play(app._debugState().manifest.workOrders[0].strikes.find((x) => x.id === id).jobTimeSec, ver);
          },
          { id: s.id, ver: v },
        );
        await sleep(900); // 2s 分片在 2Mbps 下约 0.26s + 120ms RTT，留足时间
        await page.evaluate(() => window.reviewApp._debugEngine().stop());
      }
    }
    const budgetStats = await api('/__stats');
    record(
      '10 位置 × 两版各 2s 传输 <= 6 MiB',
      budgetStats.bytes <= LIMIT_BYTES,
      {
        bytes: budgetStats.bytes,
        mib: +(budgetStats.bytes / 1024 / 1024).toFixed(4),
        requests: budgetStats.requests,
        rangeRequests: budgetStats.rangeRequests,
        limitBytes: LIMIT_BYTES,
      },
    );

    // ---------- 2. 时序：两版敲键发声时刻 vs 标注 <= 80ms ----------
    const timing = await page.evaluate(async (limitMs) => {
      const app = window.reviewApp;
      const engine = app._debugEnsureEngine();
      const store = engine.chunkStore;
      const m = app._debugState().manifest;
      const work = m.workOrders[0];
      const sampleRate = m.sampleRate;
      const out = [];
      const checkStrikes = work.strikes
        .filter((s) => s.versions.pre.available && s.versions.post.available)
        .filter((_, i) => i % 14 === 0) // 抽样 ~10 个，覆盖前中后
        .slice(0, 10);

      for (const ver of ['pre', 'post']) {
        const meta = work.versions[ver];
        // 在线用真实 Range 抓取这些敲键所在分片，再注入缓存（确定性离线复算不依赖会话状态）
        const need = new Set();
        for (const s of checkStrikes) {
          let fileSec = null;
          for (const seg of meta.segments) {
            if (s.jobTimeSec >= seg.jobStart && s.jobTimeSec < seg.jobEnd) {
              fileSec = seg.fileStart + (s.jobTimeSec - seg.jobStart);
              break;
            }
          }
          if (fileSec !== null) need.add(Math.floor(fileSec / work.chunkSeconds));
        }
        const total = meta.segments.reduce((a, seg) => a + (seg.fileEnd - seg.fileStart), 0);
        for (const idx of need) {
          const fileStart = idx * work.chunkSeconds;
          const fileEnd = Math.min(total, fileStart + work.chunkSeconds);
          const startByte = 44 + Math.round(fileStart * sampleRate) * 2;
          const endByte = 44 + Math.round(fileEnd * sampleRate) * 2;
          const resp = await fetch(`./${meta.file}`, {
            headers: { Range: `bytes=${startByte}-${endByte - 1}` },
            cache: 'no-store',
          });
          if (!resp.ok && resp.status !== 206) {
            out.push({ ver, error: `HTTP ${resp.status}` });
            continue;
          }
          const wav = await resp.arrayBuffer();
          store.injectPcmRange(ver, idx, wav, sampleRate);
        }
        // OfflineAudioContext 复算确定性调度
        const ctx = new OfflineAudioContext(1, sampleRate * 3, sampleRate);
        for (const s of checkStrikes) {
          const sched = engine.collectOfflineSchedule(ctx, ver, s.jobTimeSec, 2);
          if (!sched.length) {
            out.push({ ver, strikeId: s.id, pass: false, reason: '无调度切片' });
            continue;
          }
          // 第一个切片的发声起点（ctx 秒）即该敲键音在播放轴上的发声时刻
          const first = sched[0];
          const deltaMs = first.ctxStart * 1000; // play(jobTimeSec) 期望偏移 0
          out.push({
            ver,
            strikeId: s.id,
            jobTimeSec: s.jobTimeSec,
            firstSoundOffsetMs: +deltaMs.toFixed(2),
            pass: Math.abs(deltaMs) <= limitMs,
          });
        }
      }
      return out;
    }, TIMING_LIMIT_MS);
    const timingBad = timing.filter((r) => r.pass === false || r.error);
    record('两版敲键发声时刻与标注偏差 <= 80ms', timingBad.length === 0, {
      checked: timing.filter((r) => r.pass !== undefined).length,
      worst: timing
        .filter((r) => r.firstSoundOffsetMs !== undefined)
        .reduce((m, r) => Math.max(m, Math.abs(r.firstSoundOffsetMs)), 0),
      bad: timingBad,
    });

    // ---------- 2b. 连续发声覆盖：滚动调度 10s 内不允许 >100ms 的静音空洞（抓切片整体跳过缺陷） ----------
    const continuity = await page.evaluate(async () => {
      const app = window.reviewApp;
      const engine = app._debugEnsureEngine();
      const store = engine.chunkStore;
      const m = app._debugState().manifest;
      const work = m.workOrders[0];
      const sampleRate = m.sampleRate;
      // 取 post 版（无缺录）轴中部一段 10s，预热覆盖它的全部分片
      const ver = 'post';
      const meta = work.versions[ver];
      const jobStart = 400;
      const lengthSec = 10;
      const total = meta.segments.reduce((a, seg) => a + (seg.fileEnd - seg.fileStart), 0);
      const f0 = meta.segments.flatMap((seg) =>
        jobStart >= seg.jobStart && jobStart < seg.jobEnd ? [seg.fileStart + (jobStart - seg.jobStart)] : [],
      )[0];
      const firstIdx = Math.floor(f0 / work.chunkSeconds);
      const lastIdx = Math.floor((f0 + lengthSec) / work.chunkSeconds);
      for (let idx = firstIdx; idx <= lastIdx; idx++) {
        if (store.getState(ver, idx) === 'ready') continue;
        const fs = idx * work.chunkSeconds;
        const fe = Math.min(total, fs + work.chunkSeconds);
        const resp = await fetch(`./${meta.file}`, {
          headers: { Range: `bytes=${44 + Math.round(fs * sampleRate) * 2}-${44 + Math.round(fe * sampleRate) * 2 - 1}` },
          cache: 'no-store',
        });
        const pcm = await resp.arrayBuffer();
        store.injectPcmRange(ver, idx, pcm, sampleRate);
      }
      const intervals = engine.simulateRollingSchedule(ver, jobStart, lengthSec, 80);
      const cov = engine.constructor.coverageGaps(intervals, jobStart, jobStart + lengthSec);
      return { intervalCount: intervals.length, ...cov, span: lengthSec };
    });
    record(
      '连续播放 10s 无 >100ms 静音空洞（切片不被整体跳过）',
      continuity.maxHoleSec <= 0.1 && continuity.covered >= 9.9,
      continuity,
    );

    // ---------- 3. 慢网竞态：只认最后一次选择 ----------
    await api('/__stats/reset', { method: 'POST' });
    const race = await page.evaluate(async () => {
      const app = window.reviewApp;
      const engine = app._debugEnsureEngine();
      const m = app._debugState().manifest;
      const work = m.workOrders[0];
      const pick = (frac) =>
        work.strikes.filter((s) => s.versions.pre.available && s.versions.post.available)[
          Math.floor(frac * work.strikes.length)
        ];
      // 同一 tick 内连点：3 个位置 × 2 版本，最后一次 (post, 末尾位置) 必须生效
      const p1 = pick(0.15);
      const p2 = pick(0.45);
      const p3 = pick(0.8);
      const jobs = [
        engine.play(p1.jobTimeSec, 'pre'),
        engine.play(p2.jobTimeSec, 'pre'),
        engine.play(p3.jobTimeSec, 'post'),
      ];
      await Promise.allSettled(jobs);
      await new Promise((r) => setTimeout(r, 1500));
      return {
        version: engine.version,
        jobTime: engine.jobTime,
        expectedVersion: 'post',
        expectedNear: p3.jobTimeSec,
        session: engine.currentSession,
      };
    });
    record(
      '慢网连点仅最后一次位置/版本发声',
      race.version === race.expectedVersion && Math.abs(race.jobTime - race.expectedNear) < 2.5,
      race,
    );

    // ---------- 4a. 缺录 vs 网络失败 状态区分 ----------
    const gap = await page.evaluate(async () => {
      const app = window.reviewApp;
      const engine = app._debugEnsureEngine();
      const m = app._debugState().manifest;
      const work = m.workOrders[0];
      const g0 = work.versions.pre.gaps[0];
      const inGap = work.strikes.find((s) => !s.versions.pre.available);
      await engine.play(inGap.jobTimeSec, 'pre');
      await new Promise((r) => setTimeout(r, 600));
      const afterGapStatus = engine.snapshot();
      return {
        gapStrikeId: inGap.id,
        gapWindow: g0,
        state: afterGapStatus.state,
        positionKind: afterGapStatus.positionKind,
        jobTimeSec: afterGapStatus.jobTimeSec,
        skippedBeyondGapEnd: afterGapStatus.jobTimeSec >= g0.endSec - 0.01,
      };
    });
    record(
      '缺录键播放自动跳过缺录区且标记为 gap',
      gap.positionKind !== 'gap' ? gap.skippedBeyondGapEnd : gap.state === 'gap',
      gap,
    );

    // ---------- 4b. 断线：已缓存分片继续听；未缓存给 blocked 而非旧声 ----------
    const offline = await page.evaluate(async () => {
      const app = window.reviewApp;
      app._debugSetOnline(true);
      const engine = app._debugEnsureEngine();
      const m = app._debugState().manifest;
      const work = m.workOrders[0];
      const chunkSec = work.chunkSeconds;
      const chunkOf = (jobSec, ver) => {
        const meta = work.versions[ver];
        for (const seg of meta.segments) {
          if (jobSec >= seg.jobStart && jobSec < seg.jobEnd) {
            return Math.floor((seg.fileStart + (jobSec - seg.jobStart)) / chunkSec);
          }
        }
        return -1;
      };
      // 在线先播一个位置，等其分片真正进入缓存
      const cached = work.strikes.filter((s) => s.versions.pre.available)[3];
      await engine.play(cached.jobTimeSec, 'pre');
      await new Promise((r) => setTimeout(r, 1200));
      const cachedChunksBefore = engine.chunkStore.cachedCount('pre');
      const playingBefore = engine.snapshot().state;
      // 断线：已缓存分片必须仍可播放（新会话命中缓存，不触网）
      app._debugSetOnline(false);
      await engine.play(cached.jobTimeSec, 'pre');
      await new Promise((r) => setTimeout(r, 300));
      const cachedOfflineState = engine.snapshot().state;
      // 找一个分片确定未缓存的远端位置
      const far =
        work.strikes
          .filter((s) => s.versions.pre.available)
          .reverse()
          .find((s) => !app._debugChunkReady('pre', chunkOf(s.jobTimeSec, 'pre'))) ??
        work.strikes.filter((s) => s.versions.pre.available).at(-1);
      const farChunk = chunkOf(far.jobTimeSec, 'pre');
      await engine.play(far.jobTimeSec, 'pre');
      await new Promise((r) => setTimeout(r, 400));
      const blockedStatus = engine.snapshot();
      return {
        cachedChunks: cachedChunksBefore,
        playingBefore,
        cachedOfflineState,
        farChunk,
        farChunkReady: app._debugChunkReady('pre', farChunk),
        blockedState: blockedStatus.state,
        blockedKind: blockedStatus.positionKind,
        keptJobTime: Math.abs(blockedStatus.jobTimeSec - far.jobTimeSec) < 2.5,
      };
    });
    record(
      '断线后已缓存分片可播、未缓存明确 blocked 且保留时刻',
      offline.cachedChunks > 0 &&
        (offline.cachedOfflineState === 'playing' || offline.cachedOfflineState === 'paused') &&
        offline.farChunkReady === false &&
        offline.blockedState === 'blocked' &&
        offline.keptJobTime,
      offline,
    );

    // ---------- 4c. 恢复后续播原时刻 ----------
    await page.evaluate(() => {
      const app = window.reviewApp;
      app._debugSetOnline(true);
      app._debugEngine().retryAfterReconnect();
    });
    const resumed = await waitFor(
      page,
      () => {
        const s = window.reviewApp._debugEngine().snapshot();
        return s.state === 'playing' ? s : null;
      },
      { label: 'resume after reconnect' },
    );
    record('恢复连接后按原工单时刻续播', resumed.state === 'playing', {
      jobTimeSec: resumed.jobTimeSec,
    });

    // ---------- 4d. 播放"途中"取片失败：blocked 不被覆盖，恢复后能自动续播（抓状态覆盖缺陷） ----------
    const midplay = await page.evaluate(async () => {
      const app = window.reviewApp;
      app._debugSetOnline(true);
      const engine = app._debugEnsureEngine();
      const work = app._debugState().manifest.workOrders[0];
      // 从一个已缓存位置起播，让它进入 playing；随后断线并把播放头导向未缓存分片
      const start = work.strikes.filter((s) => s.versions.post.available)[0];
      await engine.play(start.jobTimeSec, 'post');
      await new Promise((r) => setTimeout(r, 1000));
      const playingState = engine.snapshot().state;
      app._debugSetOnline(false);
      // 跳到远端未缓存位置，首片失败应稳定停在 blocked（不能被同一 tick 改回 playing）
      const far = work.strikes.filter((s) => s.versions.post.available).at(-2);
      await engine.play(far.jobTimeSec, 'post');
      await new Promise((r) => setTimeout(r, 600));
      const blocked1 = engine.snapshot().state;
      await new Promise((r) => setTimeout(r, 400));
      const blocked2 = engine.snapshot().state; // 再等一拍，确认没有被覆盖
      const canRetry = blocked1 === 'blocked' && blocked2 === 'blocked';
      return { playingState, blocked1, blocked2, canRetry };
    });
    record(
      '播放途中取片失败稳定停在 blocked（不被覆盖为 playing）',
      midplay.playingState === 'playing' && midplay.canRetry,
      midplay,
    );
    // 恢复后自动续播
    await page.evaluate(() => {
      window.reviewApp._debugSetOnline(true);
      window.reviewApp._debugEngine().retryAfterReconnect();
    });
    const midResumed = await waitFor(
      page,
      () => {
        const s = window.reviewApp._debugEngine().snapshot();
        return s.state === 'playing' ? s : null;
      },
      { label: 'mid-play resume' },
    );
    record('blocked 恢复后成功续播', midResumed.state === 'playing', { jobTimeSec: midResumed.jobTimeSec });

    // ---------- 5a. 持久化：刷新后时刻/版本/敲键/标记保留 ----------
    await page.evaluate(() => {
      const app = window.reviewApp;
      const s = app._debugState().manifest.workOrders[0].strikes[10];
      app._debugSelectOnly(s.id);
      app._debugState;
    });
    // 通过 UI 切到 post 并做标记
    await page.click('#ver-post');
    await page.keyboard.press('m');
    const before = await page.evaluate(() => {
      const st = window.reviewApp._debugState();
      return {
        version: st.version,
        strike: st.selectedStrikeId,
        mark: !!st.marks[`${st.workOrderId}#${st.selectedStrikeId}`]?.marked,
      };
    });
    await page.reload({ waitUntil: 'networkidle' });
    await waitFor(page, () => !!window.reviewApp?._debugState().manifest);
    const after = await page.evaluate(() => {
      const st = window.reviewApp._debugState();
      return {
        version: st.version,
        strike: st.selectedStrikeId,
        mark: !!st.marks[`${st.workOrderId}#${st.selectedStrikeId}`]?.marked,
      };
    });
    record('刷新后版本/敲键/标记持久化', JSON.stringify(before) === JSON.stringify(after), { before, after });

    // ---------- 5b. 工单隔离：切到另一工单再回来，状态各自保留 ----------
    const isolation = await page.evaluate(async () => {
      const app = window.reviewApp;
      const m = app._debugState().manifest;
      const firstId = m.workOrders[0].id;
      app._debugOpenWorkOrder(m.workOrders[1].id);
      const small = app._debugState();
      const smallSnapshot = { wo: small.workOrderId, version: small.version };
      app._debugOpenWorkOrder(firstId);
      const back = app._debugState();
      return { smallSnapshot, back: { wo: back.workOrderId, version: back.version, strike: back.selectedStrikeId } };
    });
    record(
      '重开工单状态按工单隔离且可还原',
      isolation.smallSnapshot.wo !== isolation.back.wo && isolation.back.strike === before.strike,
      isolation,
    );

    // ---------- 5c. 窄屏可用性 ----------
    await page.setViewportSize({ width: 375, height: 800 });
    await sleep(300);
    const narrow = await page.evaluate(() => {
      const timeline = document.querySelector('#timeline').getBoundingClientRect();
      const rows = document.querySelectorAll('#strikeRows tr').length;
      const overflowX = document.documentElement.scrollWidth <= window.innerWidth + 1;
      return { timelineWidth: Math.round(timeline.width), rows, overflowX };
    });
    record('窄屏（375px）时间轴与表格可用', narrow.timelineWidth > 300 && narrow.rows > 0 && narrow.overflowX, narrow);

    // ---------- 5d. 键盘操作 ----------
    await page.setViewportSize({ width: 1280, height: 900 });
    const kb = await page.evaluate(async () => {
      const app = window.reviewApp;
      const engine = app._debugEnsureEngine();
      const t0 = engine.snapshot().jobTimeSec;
      return new Promise((resolve) => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        setTimeout(() => resolve({ t0, t1: engine.snapshot().jobTimeSec }), 200);
      });
    });
    record('键盘 → 可移动工单时刻', Math.abs(kb.t1 - kb.t0 - 2) < 0.01, kb);

    // ERR_ABORTED 是会话竞态保护主动 abort 旧请求的预期行为，不算未处理失败
    const realFailures = failedRequests.filter(
      (r) => r.url.includes('.wav') && r.err !== 'net::ERR_ABORTED',
    );
    const abortedCount = failedRequests.filter((r) => r.url.includes('.wav') && r.err === 'net::ERR_ABORTED').length;
    record(
      '试听期间无未处理的请求失败（竞态 abort 属预期）',
      realFailures.length === 0,
      { realFailures, abortedRaceRequests: abortedCount },
    );

    const summary = {
      generatedAt: new Date().toISOString(),
      method: 'playwright-chromium',
      network: { downlinkBitsPerSec: 2_000_000, rttMs: 120 },
      passed: results.every((r) => r.pass),
      checks: results,
      budget: budgetStats,
      timing,
    };
    await writeFile(join(OUT_DIR, 'browser.json'), JSON.stringify(summary, null, 2));
    console.log(`\n结果写入 verify-results/browser.json：${summary.passed ? '全部 PASS' : '存在 FAIL'}`);
    if (!summary.passed) process.exitCode = 1;
  } finally {
    await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
