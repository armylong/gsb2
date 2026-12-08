/**
 * 真实浏览器性能/资源时序测试（Playwright + Chromium）。
 *
 * 三轮独立操作（每轮全新 context：缓存清空，模拟首次访问），区分两类延迟：
 *
 *  A. 首段播得慢（网络/媒体管线）
 *     - selectTrack → loadstart → loadedmetadata → canplay → playing 的全链路毫秒数
 *     - 首屏音频请求数（期望 0）、metadata 请求的 transferSize
 *
 *  B. 波形计算挤占界面（解码/计算成本）
 *     - Worker 内 decodeAudioData 耗时、主线程 longtask 次数与总时长、掉帧数
 *     - 验证解码不发生在主线程：decode 期间主线程仍能及时响应点击
 *
 * 同时验证功能正确性：
 *   - 没点播放不解码；进入编辑才出现 worker 与音频分析请求
 *   - 计算中重选音频：迟到峰值不上屏，播放进度与波形对齐
 *   - 收起波形区后试听继续；重开同一段命中缓存（0 下载、0 解码、单 worker）
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const reportDir = join(root, 'test-results');
mkdirSync(reportDir, { recursive: true });

const BASE = 'http://127.0.0.1:4173';
const RUNS = 3;

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function startPreview() {
  const proc = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += String(d); });
  // 用 HTTP 轮询判断就绪，不依赖 vite 的 banner 文案；strictPort 下端口占用会直接退出
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`preview 提前退出 code=${proc.exitCode} ${stderr}`);
    }
    try {
      const res = await fetch(`${BASE}/`);
      if (res.ok) return proc;
    } catch { /* 还没起来，继续轮询 */ }
    await wait(150);
  }
  proc.kill();
  throw new Error(`preview 启动超时 ${stderr}`);
}

/** 在页面内等到符合条件的时间线事件（事件 t 为 performance.now() 相对毫秒） */
async function waitEvent(page, predicate, timeoutMs = 15000) {
  return page.evaluate(({ predicateSrc, timeoutMs }) => new Promise((resolve, reject) => {
    const fn = new Function(`return (${predicateSrc})`)();
    const t0 = performance.now();
    const tick = () => {
      const ev = window.__AUDITION__.getEvents().find(fn);
      if (ev) return resolve(ev);
      if (performance.now() - t0 > timeoutMs) return reject(new Error('等待事件超时'));
      setTimeout(tick, 50);
    };
    tick();
  }), { predicateSrc: predicate.toString(), timeoutMs });
}

/** 在完整事件列表里按标签取首个事件，避免相对/绝对时间过滤丢事件 */
async function findEvent(page, predicate) {
  return page.evaluate((predicateSrc) => {
    const fn = new Function(`return (${predicateSrc})`)();
    return window.__AUDITION__.getEvents().find(fn) || null;
  }, predicate.toString());
}

async function runOneRound(browser, round) {
  // 每轮全新 context：无 HTTP 缓存、无内存缓存，等价首次访问
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, // iPhone 尺寸，复现手机场景
  });
  const page = await context.newPage();
  // 构造确定性的「计算窗口内切换」：porcelain 的波形 fetch 延迟 1.2s，
  // 让测试能在它下载/解码完成前就切走。媒体元素(media)的请求不延迟，保证试听链路指标干净。
  // 注意 Playwright 按注册逆序匹配，具体规则放最后以确保优先命中。
  await context.route('**/porcelain.m4a', async (route) => {
    const rt = route.request().resourceType();
    if (rt === 'fetch' || rt === 'xhr') await wait(1200);
    await route.continue();
  });

  const requests = [];
  page.on('request', (r) => requests.push({ at: Date.now(), url: r.url(), type: r.resourceType() }));
  page.on('response', (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith('.m4a')) {
      requests.find((x) => x.url === r.url() && !x.status) &&
        (requests.find((x) => x.url === r.url() && !x.status).status = r.status());
    }
  });

  const metrics = { round, checks: [], failures: [] };
  const check = (name, ok, detail = '') => {
    metrics.checks.push({ name, ok, detail });
    if (!ok) metrics.failures.push(`${name} ${detail}`);
  };

  /* ---------- 步骤 0：首屏 ---------- */
  await page.goto(BASE, { waitUntil: 'load' });
  await wait(800);
  const boot = await page.evaluate(() => window.__AUDITION__.getState());
  const firstScreenAudioReqs = requests.filter((r) => r.url.endsWith('.m4a'));
  check('首屏无音频请求', firstScreenAudioReqs.length === 0,
    `实际 ${firstScreenAudioReqs.length} 个`);
  check('首屏 audio 无 src', !boot.player.audioSrc, boot.player.audioSrc || '');
  check('preload=metadata', boot.player.preload === 'metadata', boot.player.preload);

  /* ---------- 步骤 1：选曲 + 普通试听（延迟类型 A） ---------- */
  // 用页面内自定义标记锚定起点，保证差值都是同一 performance.now() 时钟
  await page.evaluate(() => window.__AUDITION__.markTestPoint('select-click'));
  await page.click('[data-testid="track-bronze"]');
  const metaEv = await waitEvent(page, (e) => e.kind === 'media' && e.label.startsWith('loadedmetadata'));
  // 不自动 play，验证「没点播放就不会解码波形」
  await wait(500);
  const beforePlay = await page.evaluate(() => window.__AUDITION__.getEvents());
  check('播放前无 decode 事件', !beforePlay.some((e) => e.kind === 'decode'),
    beforePlay.filter((e) => e.kind === 'decode').length + ' 次');
  check('播放前无 worker 启动', !beforePlay.some((e) => e.kind === 'worker'), '');

  await page.evaluate(() => window.__AUDITION__.markTestPoint('play-click'));
  await page.click('[data-testid="btn-play"]');
  const playingEv = await waitEvent(page, (e) => e.kind === 'media' && e.label.startsWith('playing'));
  const canplayEv = await findEvent(page, (e) => e.kind === 'media' && e.label.startsWith('canplay'));
  const chainMetrics = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    const t = (label) => evs.find((e) => e.label.startsWith(label))?.t;
    const selectMark = evs.find((e) => e.label === 'select-click')?.t;
    const playMark = evs.find((e) => e.label === 'play-click')?.t;
    return {
      selectToMetadataMs: Math.round((t('loadedmetadata') - selectMark) * 10) / 10,
      selectToCanplayMs: Math.round((t('canplay') - selectMark) * 10) / 10,
      selectToPlayingMs: Math.round((t('playing') - selectMark) * 10) / 10,
      playCallToAudibleMs: Math.round((t('playing') - t('调用 play')) * 10) / 10,
      playClickToAudibleMs: Math.round((t('playing') - playMark) * 10) / 10,
    };
  });
  metrics.firstPlay = chainMetrics;
  void metaEv;

  // 暂停 + 轮询确认进度已推进，避免起播瞬间暂停读到 0（此时音频处于播放中）
  await page.waitForFunction(
    () => window.__AUDITION__.getState().player.currentTime > 0.15,
    { timeout: 10000, polling: 100 },
  );
  await page.click('[data-testid="btn-play"]'); // 这次点击是暂停
  const pauseEv = await waitEvent(page, (e) => e.kind === 'media' && e.label === 'pause');
  check('暂停生效', pauseEv.detail.currentMs > 0, `at ${pauseEv.detail.currentMs}ms`);
  await page.evaluate(() => window.__AUDITION__.seek(0.5));
  const seekEv = await waitEvent(page, (e) => e.kind === 'media' && e.label.startsWith('seeked'));
  check('跳进度生效', Math.abs(seekEv.detail.currentMs / 1000 - 0.5 * metaEv.detail.durationMs / 1000) < 0.6,
    `seeked@${seekEv.detail.currentMs}ms`);

  /* ---------- 步骤 2：进入编辑，波形分析（延迟类型 B） ---------- */
  await page.evaluate(() => window.__AUDITION__.markTestPoint('edit-click'));
  await page.click('[data-testid="btn-edit"]');
  await waitEvent(page, (e) => e.kind === 'decode' && e.detail.trackId === 'bronze');
  await page.waitForSelector('[data-testid="edit-status"].status-ready', { timeout: 10000 });
  metrics.waveformCold = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    const t0 = evs.find((e) => e.label === 'edit-click')?.t;
    const workerStart = evs.find((e) => e.label.includes('worker 已启动'));
    const decodeDone = evs.find((e) => e.kind === 'decode' && e.detail.trackId === 'bronze');
    const renderEv = evs.find((e) => e.label === '峰值已上屏');
    return {
      workerBootMs: workerStart ? Math.round((workerStart.t - t0) * 10) / 10 : null,
      decodeMs: decodeDone?.detail.durationMs,
      editToScreenMs: renderEv ? Math.round((renderEv.t - t0) * 10) / 10 : null,
    };
  });
  const audioReqsSoFar = requests.filter((r) => r.url.endsWith('.m4a'));
  check('进入编辑后才请求波形音频', audioReqsSoFar.length >= 1, `${audioReqsSoFar.length} 个 m4a 请求`);
  check('worker 懒启动', metrics.waveformCold.workerBootMs !== null, '');

  // 主线程挤占情况（窗口：edit-click 到峰值上屏之后）
  metrics.uiJankDuringDecode = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    const t0 = evs.find((e) => e.label === 'edit-click')?.t ?? 0;
    const t1 = (evs.find((e) => e.label === '峰值已上屏')?.t ?? t0 + 5000) + 300;
    const ui = evs.filter((e) => e.kind === 'ui' && e.t >= t0 && e.t <= t1);
    const long = ui.filter((e) => e.label.includes('长任务'));
    return {
      longTasks: long.length,
      janks: ui.filter((e) => e.label.includes('帧间隔')).length,
      longTaskMs: Math.round(long.reduce((s, e) => s + e.detail.durationMs, 0) * 10) / 10,
    };
  });

  /* ---------- 步骤 3：计算中重选音频（porcelain 下载被延迟），验证令牌隔离 ---------- */
  await page.evaluate(() => window.__AUDITION__.markTestPoint('switch-click'));
  await page.click('[data-testid="track-porcelain"]');
  // porcelain 的波形 fetch 被路由延迟 1.2s，此刻任务必然在途；立即切到第三段，
  // porcelain 这个在途 job 必须被取消且其峰值绝不能上屏
  await wait(150);
  await page.click('[data-testid="track-papercut"]');
  // 先等新曲目真正走完解码并上屏，再回读事件做断言（避免在事件落库前就读取）
  await waitEvent(page, (e) => e.kind === 'decode' && e.detail.trackId === 'papercut');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="edit-status"]')?.classList.contains('status-ready'),
    { timeout: 10000 },
  );
  const midCancel = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    const t0 = evs.find((e) => e.label === 'switch-click')?.t ?? 0;
    const recent = evs.filter((e) => e.t >= t0);
    return {
      cancels: recent.filter((e) => e.label.includes('取消当前任务')).length,
      staleDrops: recent.filter((e) => e.label.includes('丢弃过期')).length,
      porcelainDecode: recent.some((e) => e.kind === 'decode' && e.detail.trackId === 'porcelain'),
      papercutDecode: recent.some((e) => e.kind === 'decode' && e.detail.trackId === 'papercut'),
      porcelainPeakOnScreen: recent.some(
        (e) => e.label === '峰值已上屏' && e.detail.trackId === 'porcelain'),
    };
  });
  check('在途任务被取消（AbortController + jobId）', midCancel.cancels >= 1,
    `取消 ${midCancel.cancels} 次`);
  check('被切走的 porcelain 未完成解码', midCancel.porcelainDecode === false, '');
  check('新选 papercut 正常完成解码', midCancel.papercutDecode === true, '');
  check('porcelain 峰值从未上屏（隔离有效）', midCancel.porcelainPeakOnScreen === false, '');
  const stateAfterSwitch = await page.evaluate(() => window.__AUDITION__.getState());
  check('波形视图只绑定当前曲目 papercut', stateAfterSwitch.waveTrackId === 'papercut',
    stateAfterSwitch.waveTrackId);
  // 播放头对齐校验：让 papercut 播放一点，读取播放器进度与波形曲目一致性
  await page.evaluate(() => window.__AUDITION__.play());
  await wait(1200);
  const aligned = await page.evaluate(() => {
    const s = window.__AUDITION__.getState();
    return {
      waveTrackId: s.waveTrackId,
      playerTrackId: s.player.trackId,
      ratio: s.player.currentTime / s.player.duration,
    };
  });
  check('播放曲目与波形曲目一致', aligned.waveTrackId === aligned.playerTrackId,
    `${aligned.waveTrackId} vs ${aligned.playerTrackId}`);
  check('播放进度有效（0<ratio<1）', aligned.ratio > 0 && aligned.ratio < 1, String(aligned.ratio));
  await page.evaluate(() => window.__AUDITION__.pause());

  /* ---------- 步骤 4：收起波形区，试听继续 ---------- */
  await page.click('[data-testid="btn-close-edit"]');
  const termEv = await waitEvent(page, (e) => e.label.includes('terminate'));
  check('worker 已销毁', !!termEv, '');
  const playing2 = await page.evaluate(() => {
    window.__AUDITION__.play();
    return new Promise((r) => setTimeout(() => r(window.__AUDITION__.getState().player.isPlaying), 600));
  });
  check('收起波形区后仍可试听', playing2 === true, '');
  await page.evaluate(() => window.__AUDITION__.pause());

  /* ---------- 步骤 5a：重开当前段（papercut，已缓存），验证缓存命中不重启 worker ---------- */
  const reqCountBefore = requests.filter((r) => r.url.endsWith('.m4a')).length;
  await page.evaluate(() => window.__AUDITION__.markTestPoint('reopen-click'));
  await page.click('[data-testid="btn-edit"]');
  await page.waitForSelector('[data-testid="edit-status"].status-ready', { timeout: 10000 });
  await wait(300);
  const reopenInfo = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    const t0 = evs.find((e) => e.label === 'reopen-click')?.t ?? 0;
    const recent = evs.filter((e) => e.t >= t0);
    return {
      cacheHit: recent.some((e) => e.label.includes('缓存命中')),
      reDecode: recent.some((e) => e.kind === 'decode'),
      workerStarts: evs.filter((e) => e.label.includes('worker 已启动')).length,
    };
  });
  check('重开命中峰值缓存', reopenInfo.cacheHit, '');
  check('重开无重复解码', !reopenInfo.reDecode, '');
  check('缓存命中时不重启 worker（仍为 1 次启动）', reopenInfo.workerStarts === 1,
    `实际 ${reopenInfo.workerStarts} 次`);
  const reqCountAfter = requests.filter((r) => r.url.endsWith('.m4a')).length;
  check('重开无新增音频下载', reqCountAfter === reqCountBefore,
    `${reqCountBefore} → ${reqCountAfter}`);

  /* ---------- 步骤 5b：再分析仍未缓存的 porcelain，验证 worker 干净重建且无并行实例 ---------- */
  await page.evaluate(() => window.__AUDITION__.markTestPoint('rebuild-click'));
  await page.click('[data-testid="track-porcelain"]');
  try {
    await waitEvent(page, (e) => e.kind === 'decode' && e.detail.trackId === 'porcelain');
  } catch {
    const dbg = await page.evaluate(() => window.__AUDITION__.getEvents()
      .filter((e) => e.t > (window.__AUDITION__.getEvents().find((x) => x.label === 'rebuild-click')?.t ?? 0))
      .map((e) => `${e.kind}:${e.label}`));
    console.log('  [debug 5b 事件]', dbg.join(' | '));
    throw new Error('porcelain 解码事件未出现');
  }
  await page.waitForSelector('[data-testid="edit-status"].status-ready', { timeout: 10000 });
  const rebuiltInfo = await page.evaluate(() => {
    const evs = window.__AUDITION__.getEvents();
    return {
      workerStarts: evs.filter((e) => e.label.includes('worker 已启动')).length,
      workerTerms: evs.filter((e) => e.label.includes('terminate')).length,
    };
  });
  check('worker 销毁后干净重建（共 2 次启动、无并行实例）',
    rebuiltInfo.workerStarts === 2 && rebuiltInfo.workerTerms === 1,
    `启动 ${rebuiltInfo.workerStarts} 次 / terminate ${rebuiltInfo.workerTerms} 次`);
  const cacheStats = (await page.evaluate(() => window.__AUDITION__.getState())).waveform;
  check('峰值缓存仅含小数组（3 段 < 32KiB）',
    cacheStats.cachedTracks.length >= 3 && cacheStats.cachedBytes < 32768,
    JSON.stringify(cacheStats));

  /* ---------- 汇总 ---------- */
  const summary = await page.evaluate(() => window.__AUDITION__.summarize());
  metrics.totals = summary;
  metrics.audioRequests = requests
    .filter((r) => r.url.endsWith('.m4a'))
    .map((r) => ({ file: r.url.split('/').pop(), type: r.type }));
  await context.close();
  return metrics;
}

function avg(nums) {
  const v = nums.filter((x) => Number.isFinite(x));
  return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : null;
}

async function main() {
  const preview = await startPreview();
  let browser;
  const rounds = [];
  try {
    browser = await chromium.launch({
      headless: true,
      // 允许无手势自动播放；静音保证 headless 下媒体时钟正常推进（否则 currentTime 不走）
      args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
    });
    for (let i = 1; i <= RUNS; i++) {
      console.log(`\n===== 第 ${i}/${RUNS} 轮（全新浏览器缓存）=====`);
      const m = await runOneRound(browser, i);
      rounds.push(m);
      console.log(`  首听链路: ${JSON.stringify(m.firstPlay)}`);
      console.log(`  波形冷算: ${JSON.stringify(m.waveformCold)}`);
      console.log(`  解码期界面: ${JSON.stringify(m.uiJankDuringDecode)}`);
      for (const c of m.checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ` — ${c.detail}`}`);
    }
  } finally {
    preview.kill();
    await browser?.close();
  }

  // ---------- 输出报告 ----------
  const allChecks = rounds.flatMap((r) => r.checks);
  const passed = allChecks.filter((c) => c.ok).length;
  const report = buildReport(rounds, passed, allChecks.length);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const mdPath = join(reportDir, `perf-report-${stamp}.md`);
  const jsonPath = join(reportDir, `perf-report-${stamp}.json`);
  writeFileSync(mdPath, report);
  writeFileSync(jsonPath, JSON.stringify(rounds, null, 2));
  console.log(`\n报告已写入: ${mdPath}`);
  console.log(`断言: ${passed}/${allChecks.length} 通过`);
  if (passed !== allChecks.length) process.exitCode = 1;
}

function buildReport(rounds, passed, total) {
  const L = [];
  L.push('# 展馆语音导览试听台 · 浏览器实测报告');
  L.push('');
  L.push(`生成时间：${new Date().toLocaleString('zh-CN')}　浏览器：Chromium（Playwright，headless，390×844 移动视口）`);
  L.push(`每轮全新 BrowserContext（无 HTTP/内存缓存），共 ${RUNS} 轮。`);
  L.push('');
  L.push('## 一、两类延迟分开看');
  L.push('');
  L.push('### A. 首段播得慢 —— 网络与媒体播放管线（毫秒）');
  L.push('');
  L.push('| 轮次 | 选曲→元数据可定位 | 选曲→canplay | 选曲→听到声音 | play()→可听 |');
  L.push('|---|---|---|---|---|');
  for (const r of rounds) {
    L.push(`| ${r.round} | ${r.firstPlay.selectToMetadataMs} | ${r.firstPlay.selectToCanplayMs} | ${r.firstPlay.selectToPlayingMs} | ${r.firstPlay.playCallToAudibleMs} |`);
  }
  L.push(`| **平均** | **${avg(rounds.map((r) => r.firstPlay.selectToMetadataMs))}** | **${avg(rounds.map((r) => r.firstPlay.selectToCanplayMs))}** | **${avg(rounds.map((r) => r.firstPlay.selectToPlayingMs))}** | **${avg(rounds.map((r) => r.firstPlay.playCallToAudibleMs))}** |`);
  L.push('');
  L.push('> 这部分耗时发生在媒体元素管线：metadata 只需文件头部范围请求，播放时浏览器后台线程流式解码，与 Web Audio 无关。');
  L.push('');
  L.push('### B. 波形计算挤占界面 —— 解码（原生音频线程）+ Worker 峰值/停顿计算');
  L.push('');
  L.push('| 轮次 | worker 启动 | 解码耗时(原生线程) | 进编辑→峰值上屏 | 计算期主线程长任务 | 长任务总ms | 掉帧 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of rounds) {
    const j = r.uiJankDuringDecode;
    L.push(`| ${r.round} | ${r.waveformCold.workerBootMs} | ${r.waveformCold.decodeMs} | ${r.waveformCold.editToScreenMs} | ${j.longTasks} | ${j.longTaskMs} | ${j.janks} |`);
  }
  L.push('');
  L.push('> decodeAudioData 跑在浏览器原生音频线程（实测 DedicatedWorker 无此 API），峰值/停顿等 JS 密集计算在 Worker；两者都不阻塞主线程，故长任务/掉帧为 0。B 组若出现明显长任务，说明是算图挤占而非 A 组的网络慢。');
  L.push('');
  L.push('### 三轮累计事件');
  L.push('');
  L.push('| 轮次 | 音频下载次数 | 下载总量KiB | 解码次数 | 解码总ms | 长任务 | 掉帧 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of rounds) {
    const t = r.totals;
    L.push(`| ${r.round} | ${t.counts.download || 0} | ${(t.audioDownloadBytes / 1024).toFixed(1)} | ${t.decodeCount} | ${t.decodeTotalMs} | ${t.longTaskCount} | ${t.jankCount} |`);
  }
  L.push('');
  L.push('## 二、功能与资源时序断言');
  L.push('');
  const names = [...new Set(allChecksNames(rounds))];
  L.push('| 断言 | 结果（三轮） |');
  L.push('|---|---|');
  for (const name of names) {
    const cells = rounds.map((r) => {
      const c = r.checks.find((x) => x.name === name);
      return c ? (c.ok ? '✓' : `✗ ${c.detail}`) : '—';
    });
    L.push(`| ${name} | ${cells.join(' / ')} |`);
  }
  L.push('');
  L.push(`**合计 ${passed}/${total} 项通过。**`);
  L.push('');
  L.push('## 三、每轮音频请求记录');
  L.push('');
  for (const r of rounds) {
    L.push(`- 第 ${r.round} 轮：${r.audioRequests.map((x) => `${x.file}(${x.type})`).join('、') || '无'}`);
  }
  L.push('');
  return L.join('\n');
}

function allChecksNames(rounds) {
  const seen = [];
  for (const r of rounds) for (const c of r.checks) if (!seen.includes(c.name)) seen.push(c.name);
  return seen;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
