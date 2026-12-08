#!/usr/bin/env node
// 真实 Chrome（系统 Google Chrome，playwright-core 驱动）分阶段演练：
//   1. 说明页 + 手动路径独立可用，姿势资源懒加载
//   2. 允许摄像头：点击 → 请求 → 真实首帧 → 对齐循环；并连开 3 轮查多份工作
//   3. 摄像头 → 本地样片 → 摄像头：同一对齐显示、设置一致
//   4. 直接播放内置样片：无 getUserMedia，复用对齐管线，尺寸同步
//   5. 真实 Chrome 拒绝权限（--deny-permission-prompts + 假设备）→ 温和退回
//   6. 权限迟迟未决（注入门控）→ 中途返回 → 迟到授权流被立即回收
// 产物：reports/chrome/timing-report.{json,md}、events/*.json、screenshots/*.jpeg
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../tools/serve.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPORT_DIR = join(ROOT, 'reports', 'chrome');
const EVENT_DIR = join(REPORT_DIR, 'events');
const SHOT_DIR = join(REPORT_DIR, 'screenshots');
mkdirSync(EVENT_DIR, { recursive: true });
mkdirSync(SHOT_DIR, { recursive: true });

const CHROME_BIN =
  process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const HEADLESS = process.env.HEADLESS ? !/^(0|false|no)$/i.test(process.env.HEADLESS) : true;
const SLOW_MO = Number(process.env.SLOW_MO || 0);

const server = await startServer(ROOT, { port: Number(process.env.PORT || 0) });
const BASE = server.url;

/* 页面内媒体钩子：记录真实 getUserMedia 调用/时间、轨道状态、RAF 计数，
   并可把请求门控为 pending / 注入拒绝 / 迟到放行（canvas 真实流）。 */
function mediaHookInit(cfg) {
  const mode = cfg?.mode || 'instrument';
  const nav = navigator.mediaDevices;
  const origGetUserMedia = nav.getUserMedia.bind(nav);
  const hook = {
    mode,
    calls: [],
    tracks: [],
    stopCalls: 0,
    raf: { requested: 0, fired: 0, canceled: 0, outstanding: 0 },
    pending: null,
  };
  window.__mediaHook = hook;

  const origRaf = window.requestAnimationFrame.bind(window);
  const origCancelRaf = window.cancelAnimationFrame.bind(window);
  const rafIds = new Set();
  window.requestAnimationFrame = function (cb) {
    const id = origRaf((now) => {
      rafIds.delete(id);
      hook.raf.fired += 1;
      hook.raf.outstanding = Math.max(0, hook.raf.outstanding - 1);
      try {
        cb(now);
      } catch (err) {
        console.error('hooked raf callback error:', err);
      }
    });
    rafIds.add(id);
    hook.raf.requested += 1;
    hook.raf.outstanding += 1;
    return id;
  };
  window.cancelAnimationFrame = function (id) {
    if (rafIds.has(id)) {
      rafIds.delete(id);
      hook.raf.canceled += 1;
      hook.raf.outstanding = Math.max(0, hook.raf.outstanding - 1);
    }
    return origCancelRaf(id);
  };

  const origStop = MediaStreamTrack.prototype.stop;
  MediaStreamTrack.prototype.stop = function () {
    hook.stopCalls += 1;
    const rec = hook.tracks.find((t) => t.id === this.id);
    if (rec) rec.stopCalled = true;
    return origStop.call(this);
  };

  function safeConstraints(c) {
    try {
      return JSON.parse(JSON.stringify(c ?? {}));
    } catch {
      return String(c);
    }
  }

  function recordStream(stream, call) {
    call.streamId = stream.id;
    for (const track of stream.getTracks()) {
      const rec = {
        id: track.id,
        label: track.label || '',
        kind: track.kind,
        readyState: track.readyState,
        stopCalled: false,
        endedFired: false,
        callSeq: call.seq,
        trackRef: track, // 保留活引用，测试可直接读 stop() 后的实时状态
      };
      hook.tracks.push(rec);
      track.addEventListener('ended', () => {
        rec.endedFired = true;
        rec.readyState = track.readyState;
      });
    }
  }

  nav.getUserMedia = async function (constraints) {
    const call = {
      seq: hook.calls.length + 1,
      t0: performance.now(),
      wall: new Date().toISOString(),
      mode,
      constraints: safeConstraints(constraints),
      state: 'calling',
    };
    hook.calls.push(call);

    if (mode === 'deny-hook') {
      const err = new Error('Permission denied (test hook)');
      err.name = 'NotAllowedError';
      call.t1 = performance.now();
      call.state = 'rejected';
      call.errorName = err.name;
      throw err;
    }
    if (mode === 'pending') {
      call.state = 'pending';
      return new Promise((resolve, reject) => {
        hook.pending = { call, resolve, reject };
      });
    }
    try {
      const stream = await origGetUserMedia(constraints);
      call.t1 = performance.now();
      call.state = 'fulfilled';
      recordStream(stream, call);
      return stream;
    } catch (err) {
      call.t1 = performance.now();
      call.state = 'rejected';
      call.errorName = err?.name;
      call.errorMessage = err?.message;
      throw err;
    }
  };

  hook.settle = async function (decision) {
    const pending = hook.pending;
    if (!pending) throw new Error('no pending getUserMedia');
    hook.pending = null;
    const { call, resolve, reject } = pending;
    if (decision === 'deny') {
      const err = new Error('Permission denied (late settle)');
      err.name = 'NotAllowedError';
      call.t1 = performance.now();
      call.state = 'rejected';
      call.errorName = err.name;
      reject(err);
      return;
    }
    // 用 canvas 捕获流模拟“用户迟来地允许”，它是真实 MediaStream/视频轨道，
    // 但不依赖机器摄像头与系统权限。
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext('2d');
    let frame = 0;
    const timer = setInterval(() => {
      ctx.fillStyle = '#10202e';
      ctx.fillRect(0, 0, 320, 240);
      ctx.fillStyle = '#5eead4';
      ctx.fillRect((frame * 7) % 260 + 10, 60, 70, 70);
      frame += 1;
    }, 66);
    const stream = canvas.captureStream(15);
    stream.getVideoTracks().forEach((t) =>
      t.addEventListener('ended', () => clearInterval(timer)),
    );
    call.t1 = performance.now();
    call.state = 'fulfilled-late';
    recordStream(stream, call);
    resolve(stream);
  };
}

/* ---------------- 测试骨架 ---------------- */
const scenarioRecords = [];
const assetChecks = [];

function createScenario(name, browserGroup) {
  const rec = {
    name,
    browserGroup,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    checks: [],
    timings: {},
    cycles: [],
    screenshots: [],
    ok: true,
    fatal: null,
  };
  scenarioRecords.push(rec);
  const check = (condition, message, detail = null) => {
    const passed = Boolean(condition);
    rec.checks.push({ ok: passed, message, detail: detail === null ? undefined : detail });
    if (!passed) rec.ok = false;
    console.log(`  ${passed ? '✓' : '✗'} ${message}`);
  };
  return { rec, check };
}

async function shot(page, rec, file) {
  const rel = `screenshots/${file}`;
  await page.screenshot({ path: join(SHOT_DIR, file), type: 'jpeg', quality: 72 });
  rec.screenshots.push(rel);
}

async function openPage(browser, { hookMode = 'instrument', grantCamera = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 860 },
    locale: 'zh-CN',
  });
  if (grantCamera) await context.grantPermissions(['camera'], { origin: BASE });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(`pageerror: ${err.message || err}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });
  await page.addInitScript(mediaHookInit, { mode: hookMode });
  await page.goto( `${BASE}/index.html`, { waitUntil: 'load', timeout: 20000 } );
  await page.waitForFunction(
    () => Boolean(window.__mirrorLab) && document.readyState === 'complete',
    null,
    { timeout: 10000 },
  );
  return { context, page, pageErrors };
}

async function seqNow(page) {
  return page.evaluate(() => window.__mirrorLab.events.reduce((m, e) => Math.max(m, e.seq), 0));
}

async function waitLab(page, name, afterSeq = 0, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ev = await page.evaluate(
      ({ name, afterSeq }) =>
        window.__mirrorLab.events.filter((e) => e.name === name && e.seq > afterSeq).at(-1) || null,
      { name, afterSeq },
    );
    if (ev) return ev;
    await page.waitForTimeout(120);
  }
  throw new Error(`等待 lab 事件 ${name}（seq>${afterSeq}）超时 ${timeoutMs}ms`);
}

async function grab(page, afterSeq = 0) {
  return page.evaluate((after) => {
    const lab = window.__mirrorLab;
    return {
      events: lab.events.filter((e) => e.seq > after),
      registry: JSON.parse(JSON.stringify(lab.registry, (k, v) => (k === 'alignmentHistory' ? undefined : v))),
      hook: {
        calls: window.__mediaHook.calls.map((c) => ({
          seq: c.seq,
          t0: Math.round(c.t0 * 100) / 100,
          t1: c.t1 ? Math.round(c.t1 * 100) / 100 : null,
          state: c.state,
          errorName: c.errorName || null,
          durationMs: c.t1 ? Math.round(c.t1 - c.t0) : null,
        })),
        raf: window.__mediaHook.raf,
        stopCalls: window.__mediaHook.stopCalls,
        tracks: window.__mediaHook.tracks.map((t) => ({
          id: t.id,
          label: t.label,
          kind: t.kind,
          readyState: t.trackRef ? t.trackRef.readyState : t.readyState,
          cachedReadyState: t.readyState,
          endedFired: t.endedFired,
          stopCalled: t.stopCalled,
          callSeq: t.callSeq,
        })),
        pending: Boolean(window.__mediaHook.pending),
      },
      ui: {
        trialHidden: document.getElementById('view-trial').hidden,
        explainHidden: document.getElementById('view-explain').hidden,
        stageUid: document.getElementById('overlay-canvas').dataset.stageUid || null,
        videoSrcObject: Boolean(document.getElementById('stage-video').srcObject),
        videoPaused: document.getElementById('stage-video').paused,
        videoSrc: document.getElementById('stage-video').src || '',
      },
    };
  }, afterSeq);
}

function eventT(events, name) {
  const e = events.find((x) => x.name === name);
  return e ? e.t : null;
}

function round1(n) {
  return n == null ? null : Math.round(n * 10) / 10;
}

async function assertCleanup(page, check, label) {
  await page.waitForTimeout(450);
  const g = await grab(page, 0);
  const r = g.registry;
  check(r.activeStreams === 0, `[${label}] 回收后应用侧 activeStreams=0`, r.activeStreams);
  check(r.liveTracks === 0, `[${label}] 回收后 liveTracks=0`, r.liveTracks);
  check(r.rafLoops === 0, `[${label}] 回收后对齐 RAF 循环=0`, r.rafLoops);
  check(r.stagesAlive === 0, `[${label}] 回收后存活舞台=0`, r.stagesAlive);
  check(g.hook.raf.outstanding === 0, `[${label}] 注入钩子交叉核对 RAF 未决=0`, g.hook.raf);
  const ended = g.hook.tracks.every((t) => t.readyState === 'ended');
  check(ended, `[${label}] 所有媒体轨道 stop 后实时 readyState=ended`, g.hook.tracks);
  check(g.ui.videoSrcObject === false, `[${label}] 舞台 video 已解除 srcObject`, g.ui);
  check(g.ui.trialHidden === true && g.ui.explainHidden === false, `[${label}] 已回到说明视图`, g.ui);
  return g;
}

/* ---------------- 资产检查（Node 侧直接请求） ---------------- */
async function checkAssets(check) {
  const probe = async (path, { type, minBytes = 1 } = {}) => {
    const res = await fetch(BASE + path);
    const buf = Buffer.from(await res.arrayBuffer());
    const okType = !type || res.headers.get('content-type')?.includes(type);
    const ok = res.status === 200 && okType && buf.length >= minBytes;
    assetChecks.push({ path, status: res.status, contentType: res.headers.get('content-type'), bytes: buf.length, ok });
    check(ok, `资产可访问 ${path}`, { status: res.status, type: res.headers.get('content-type'), bytes: buf.length });
    return buf;
  };
  const manifestBuf = await probe('/assets/sample/manifest.json', { type: 'application/json' });
  const manifest = JSON.parse(manifestBuf.toString('utf8'));
  check(manifest.frameCount === 72 && manifest.fps === 12 && manifest.width === 480, '样片清单为 480×640@12fps×72 帧', manifest);
  const png = await probe('/assets/sample/frames/frame_001.png', { type: 'image/png', minBytes: 1000 });
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  check(sig.every((b, i) => png[i] === b), 'frame_001.png 是合法 PNG（文件签名）');
  await probe('/assets/sample/mirror-sample.webm', { type: 'video/webm', minBytes: 10000 });
  await probe('/assets/sample/mirror-sample.mp4', { type: 'video/mp4', minBytes: 10000 });
  for (let i = 1; i <= 72; i += 12) {
    await probe(`/assets/sample/frames/frame_${String(i).padStart(3, '0')}.png`, { type: 'image/png', minBytes: 1000 });
  }
}

/* ---------------- 场景 1：说明页 + 手动路径 + 懒加载 ---------------- */
async function scenarioManualLazy(browser) {
  const { rec, check } = createScenario('01-说明页与手动路径（无摄像头、资源懒加载）', 'allow');
  const { context, page, pageErrors } = await openPage(browser, { hookMode: 'instrument' });
  try {
    await page.waitForSelector('#distance-guide', { timeout: 5000 });
    const guideText = await page.textContent('#distance-guide');
    check(guideText.includes('身高的一半') && guideText.includes('120–260cm'), '距离说明含光学下限与推荐距离区间文字');

    const resources = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((r) => r.name),
    );
    const lazyHits = resources.filter((u) =>
      /\/src\/(trial|alignment|camera|sample-source)\.js|assets\/sample\//.test(u),
    );
    check(lazyHits.length === 0, '首屏未加载姿势模块与样片资源', lazyHits);
    const coreLoaded = resources.some((u) => u.includes('/src/explain.js'));
    check(coreLoaded, '说明页入口模块 explain.js 已加载');

    await page.fill('#input-height', '175');
    await page.fill('#input-distance', '150');
    await page.check('input[name="manual-purpose"][value="full"]');
    const seq0 = await seqNow(page);
    await page.click('#manual-form button[type="submit"]');
    const gen = await waitLab(page, 'manual:generate', seq0);
    const resultText = await page.textContent('#manual-result');
    check(gen.skuId === 'mf-std-70170', '175cm/150cm 手动建议款型 = 70×170', gen);
    check(resultText.includes('70 × 170') && resultText.includes('推荐'), '结果卡片渲染具体尺寸建议', resultText.slice(0, 120));
    check(resultText.includes('安装位置'), '结果含安装高度说明');

    const hook = await page.evaluate(() => window.__mediaHook.calls.length);
    check(hook === 0, '手动路径全程未调用 getUserMedia', hook);
    const resourcesAfter = await page.evaluate(() =>
      performance.getEntriesByType('resource').map((r) => r.name),
    );
    check(
      !resourcesAfter.some((u) => /\/src\/trial\.js|assets\/sample\//.test(u)),
      '手动出建议后姿势资源仍未加载',
    );

    await page.locator('#manual-advisor').scrollIntoViewIfNeeded();
    await shot(page, rec, '01-manual-result.jpeg');
    check(pageErrors.length === 0, '页面无 pageerror/console.error', pageErrors);
  } finally {
    await context.close();
  }
}

/* ---------------- 场景 2：允许 + 首帧计时 + 三轮重复开启 ---------------- */
async function scenarioCameraAllowRepeat(browser) {
  const { rec, check } = createScenario('02-允许摄像头：点击到首帧 + 三轮重复开启无残留', 'allow');
  const { context, page, pageErrors } = await openPage(browser, {
    hookMode: 'instrument',
    grantCamera: true,
  });
  try {
    await page.waitForSelector('#btn-start-camera-hero', { state: 'visible' });

    for (let cycle = 1; cycle <= 3; cycle++) {
      const seq0 = await seqNow(page);
      const ticks0 = await page.evaluate(() => window.__mirrorLab.registry.alignmentTicks);
      const tClickWall = new Date();
      await page.click('#btn-start-camera-hero');

      const reqStart = await waitLab(page, 'camera:request-start', seq0, 10000);
      const reqOk = await waitLab(page, 'camera:request-ok', seq0, 15000);
      const firstFrame = await waitLab(page, 'camera:first-frame', seq0, 20000);
      await page.waitForFunction(
        (base) => window.__mirrorLab.registry.alignmentTicks >= base + 4,
        ticks0,
        { timeout: 15000 },
      );
      await page.waitForTimeout(300);

      const gLive = await grab(page, seq0);
      const entry = gLive.events.find((e) => e.name === 'ui:entry-click');
      const clickT = entry ? entry.t : reqStart.t;
      const clickToFirst = round1(firstFrame.t - clickT);
      const reqToFirst = round1(firstFrame.t - reqStart.t);
      // 事件 payload 字段在事件对象顶层（mark 会把 data 展开进事件）
      const reqDuration = reqOk.requestMs ?? null;
      const hookCallDuration = gLive.hook.calls.at(-1)?.durationMs ?? null;
      const uid = gLive.ui.stageUid;

      const painted = await page.evaluate(() => {
        const c = document.getElementById('overlay-canvas');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let alphaPixels = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] !== 0) alphaPixels += 1;
        return { alphaPixels };
      });
      const statusText = await page.textContent('#align-status-text');
      const phase = await page.getAttribute('#phase-pill', 'data-state');

      const cycleRec = {
        cycle,
        clickedAt: tClickWall.toISOString(),
        timingsMs: {
          clickToFirstFrame: clickToFirst,
          requestStartToFirstFrame: reqToFirst,
          getUserMediaResolve: reqDuration,
          hookWrapperDuration: hookCallDuration,
          firstFrameHow: firstFrame.how,
        },
        phase,
        statusText,
        overlayAlphaPixels: painted.alphaPixels,
        stageUid: uid,
        live: {
          activeStreams: gLive.registry.activeStreams,
          liveTracks: gLive.registry.liveTracks,
          rafLoops: gLive.registry.rafLoops,
          stagesAlive: gLive.registry.stagesAlive,
          rafOutstanding: gLive.hook.raf.outstanding,
        },
        hookCalls: gLive.hook.calls.length,
      };
      rec.cycles.push(cycleRec);
      rec.timings[`cycle${cycle}`] = cycleRec.timingsMs;
      console.log(`    cycle${cycle} 点击→首帧 ${clickToFirst}ms（${firstFrame.how}），请求→首帧 ${reqToFirst}ms`);

      check(clickToFirst > 0 && clickToFirst < 15000, `第${cycle}轮 点击到真实首帧在 0–15s 内`, cycleRec.timingsMs);
      check(reqToFirst >= 0 && reqToFirst < 15000, `第${cycle}轮 请求开始到首帧可复查`, cycleRec.timingsMs);
      check(firstFrame.how === 'rvfc' || firstFrame.how === 'loadeddata' || firstFrame.how === 'poll' || firstFrame.how === 'poll-timeout', `第${cycle}轮 首帧由真实解码帧事件确认`, firstFrame.how);
      check(painted.alphaPixels > 2000, `第${cycle}轮 overlay 对齐层确有绘制`, painted);
      check(phase === 'live', `第${cycle}轮 阶段状态=live`, phase);
      check(Boolean(statusText && statusText !== '尚未开始对齐'), `第${cycle}轮 对齐状态文案更新`, statusText);
      check(cycleRec.live.activeStreams === 1, `第${cycle}轮 同时只有 1 个活动流`, cycleRec.live);
      check(cycleRec.live.rafLoops === 1, `第${cycle}轮 只有 1 个对齐 RAF 循环`, cycleRec.live);
      check(cycleRec.live.stagesAlive === 1, `第${cycle}轮 只有 1 个存活舞台`, cycleRec.live);
      check(cycleRec.live.rafOutstanding >= 1, `第${cycle}轮 RAF 循环在调度中`, cycleRec.live);

      if (cycle === 1) await shot(page, rec, '02-camera-alignment.jpeg');

      // 用户中途返回（首轮是出帧后返回；后两轮同样）
      const closeSeq = await seqNow(page);
      await page.click('#btn-back-explain');
      await waitLab(page, 'trial:closed', closeSeq, 5000);
      const after = await assertCleanup(page, check, `cycle${cycle}-return`);
      cycleRec.afterReturn = {
        activeStreams: after.registry.activeStreams,
        liveTracks: after.registry.liveTracks,
        rafLoops: after.registry.rafLoops,
        stagesAlive: after.registry.stagesAlive,
        rafOutstanding: after.hook.raf.outstanding,
        allTracksEnded: after.hook.tracks.every((t) => t.readyState === 'ended'),
      };
    }

    const finalGrab = await grab(page, 0);
    rec.timings.totalGetUserMediaCalls = finalGrab.hook.calls.length;
    rec.timings.rafLoopStarts = finalGrab.registry.rafLoopStarts;
    rec.timings.rafLoopStops = finalGrab.registry.rafLoopStops;
    rec.timings.peakActiveStreams = finalGrab.registry.peakActiveStreams;
    check(finalGrab.hook.calls.length === 3, '三轮重复开启共发起 3 次 getUserMedia（无额外请求）', finalGrab.hook.calls.length);
    check(finalGrab.registry.rafLoopStarts === 3 && finalGrab.registry.rafLoopStops === 3, 'RAF 循环启停次数配对（3 开 3 停）', {
      starts: finalGrab.registry.rafLoopStarts,
      stops: finalGrab.registry.rafLoopStops,
    });
    check(finalGrab.registry.peakActiveStreams === 1, '任意时刻峰值活动流=1（重复开启未叠加）', finalGrab.registry.peakActiveStreams);
    check(finalGrab.hook.tracks.length === 3 && finalGrab.hook.tracks.every((t) => t.readyState === 'ended'), '3 条摄像头轨道最终全部 ended', finalGrab.hook.tracks);
    const uids = rec.cycles.map((c) => c.stageUid).filter(Boolean);
    check(new Set(uids).size === 3, '每轮是全新舞台实例且均已销毁（UID 互不相同）', uids);
    await shot(page, rec, '07-after-three-cycles.jpeg');
    check(pageErrors.length === 0, '三轮流程无页面错误', pageErrors);

    writeFileSync(join(EVENT_DIR, '02-camera-allow-repeat.json'), JSON.stringify({ cycles: rec.cycles, finalGrab }, null, 2));
  } finally {
    await context.close();
  }
}

/* ---------------- 场景 3：来源切换复用同一对齐显示 + 设置一致 ---------------- */
async function scenarioSourceSwitch(browser) {
  const { rec, check } = createScenario('03-摄像头切本地样片再切回（复用对齐层/设置一致）', 'allow');
  const { context, page, pageErrors } = await openPage(browser, {
    hookMode: 'instrument',
    grantCamera: true,
  });
  try {
    await page.click('#btn-start-camera-hero');
    const s0 = await seqNow(page);
    await waitLab(page, 'camera:first-frame', s0, 20000);
    await page.waitForFunction(() => window.__mirrorLab.registry.alignmentTicks >= 4, null, { timeout: 15000 });
    await page.waitForTimeout(300);

    // 改尺寸设置，用于验证切换来源后保持一致
    await page.fill('#trial-height', '195');
    await page.fill('#trial-distance', '175');
    await page.waitForTimeout(200);
    const trialHeight = await page.inputValue('#trial-height');
    const explainHeight = await page.inputValue('#input-height');
    const trialResultBefore = await page.textContent('#trial-result');
    check(trialHeight === '195' && explainHeight === '195', '试姿页修改身高后说明页表单同步', { trialHeight, explainHeight });
    check(trialResultBefore.includes('80 × 180'), '195cm/175cm 共享设置给出 80×180 建议', trialResultBefore.slice(0, 160));

    const uidBefore = await page.getAttribute('#overlay-canvas', 'data-stage-uid');

    // 切到本地样片
    const sw0 = await seqNow(page);
    await page.click('#source-sample');
    await waitLab(page, 'sample:first-frame', sw0, 12000);
    await page.waitForFunction(
      (afterSeq) =>
        window.__mirrorLab.events.some(
          (e) => e.name === 'alignment:tick' && e.seq > afterSeq && e.source === 'sample',
        ),
      sw0,
      { timeout: 12000 },
    );
    await page.waitForTimeout(900);

    const uidSample = await page.getAttribute('#overlay-canvas', 'data-stage-uid');
    const videoInfo = await page.evaluate(() => {
      const v = document.getElementById('stage-video');
      return { src: v.src, currentTime: v.currentTime, paused: v.paused, w: v.videoWidth, h: v.videoHeight };
    });
    const tA = videoInfo.currentTime;
    await page.waitForTimeout(350);
    const tB = await page.evaluate(() => document.getElementById('stage-video').currentTime);
    const trialHeightAfter = await page.inputValue('#trial-height');
    const trialResultSample = await page.textContent('#trial-result');
    const statusSample = await page.textContent('#align-status-text');
    const gSample = await grab(page, sw0);

    check(uidSample === uidBefore, '切到样片后 overlay canvas / 舞台实例保持同一个（复用对齐显示）', { uidBefore, uidSample });
    check(/mirror-sample\.webm|mirror-sample\.mp4/.test(videoInfo.src), '样片视频元素加载内置样片', videoInfo.src);
    check(videoInfo.w === 480 && videoInfo.h === 640, '样片解码分辨率 480×640', videoInfo);
    check(tB > tA, '样片 currentTime 持续前进（真实返放）', { tA: round1(tA), tB: round1(tB) });
    check(trialHeightAfter === '195', '切换来源后尺寸设置未被重置', trialHeightAfter);
    check(trialResultSample.includes('80 × 180'), '切换后建议款型与设置保持一致', trialResultSample.slice(0, 160));
    check(Boolean(statusSample) && statusSample !== '尚未开始对齐', '样片画面走同一对齐状态文案', statusSample);
    check(gSample.hook.calls.length === 1, '切到样片没有新增 getUserMedia（原摄像头已停）', gSample.hook.calls.length);
    check(gSample.hook.tracks.every((t) => t.readyState === 'ended'), '切走摄像头时原轨道全部停止', gSample.hook.tracks);
    check(gSample.registry.activeStreams === 0, '切到样片后无活动摄像头流', gSample.registry.activeStreams);
    const sampleMetrics = await page.evaluate(() => window.__mirrorLab.registry.lastAlignment);
    check(
      sampleMetrics && sampleMetrics.ok && sampleMetrics.coverage < 0.95 && sampleMetrics.bbox.w < 0.95,
      '切换后背景模型已重置：指标针对样片人物，而非旧摄像头的全屏掩码',
      sampleMetrics,
    );
    await shot(page, rec, '03-sample-alignment.jpeg');

    // 切回摄像头
    const sw1 = await seqNow(page);
    await page.click('#source-camera');
    await waitLab(page, 'camera:first-frame', sw1, 20000);
    await page.waitForFunction(() => window.__mirrorLab.registry.source === 'camera', null, { timeout: 8000 });
    await page.waitForTimeout(400);
    const uidBack = await page.getAttribute('#overlay-canvas', 'data-stage-uid');
    const gBack = await grab(page, sw1);
    check(uidBack === uidBefore, '切回摄像头后仍是同一个对齐舞台', { uidBefore, uidBack });
    check(gBack.hook.calls.length === 2, '切回摄像头重新发起 1 次 getUserMedia（总计 2）', gBack.hook.calls.length);
    check(gBack.registry.activeStreams === 1 && gBack.registry.rafLoops === 1, '切回后单一流 + 单一循环', gBack.registry);
    const trialResultBack = await page.textContent('#trial-result');
    check(trialResultBack.includes('80 × 180'), '切回摄像头后尺寸/建议仍一致', trialResultBack.slice(0, 160));
    await shot(page, rec, '03b-camera-back.jpeg');

    const closeSeq = await seqNow(page);
    await page.click('#btn-back-explain');
    await waitLab(page, 'trial:closed', closeSeq, 5000);
    await assertCleanup(page, check, 'switch-return');
    check(pageErrors.length === 0, '来源切换全程无页面错误', pageErrors);
    writeFileSync(join(EVENT_DIR, '03-source-switch.json'), JSON.stringify({ videoInfo, tA, tB }, null, 2));
  } finally {
    await context.close();
  }
}

/* ---------------- 场景 4：样片直入（无摄像头）+ 阶段指标变化 + 设置同步 ---------------- */
async function scenarioSampleDirect(browser) {
  const { rec, check } = createScenario('04-本地样片直入：复用对齐、阶段覆盖、设置同步', 'allow');
  const { context, page, pageErrors } = await openPage(browser, { hookMode: 'instrument' });
  try {
    await page.click('#btn-start-sample-hero');
    const s0 = await seqNow(page);
    const open = await waitLab(page, 'trial:launch', s0, 5000);
    check(open.entry === 'sample', '样片入口以明确动作启动试姿视图', open);
    const ff = await waitLab(page, 'sample:first-frame', s0, 12000);
    check(Boolean(ff), '样片出现真实首帧', ff);
    const callsImmediately = await page.evaluate(() => window.__mediaHook.calls.length);
    check(callsImmediately === 0, '样片路径完全不调用 getUserMedia', callsImmediately);

    await page.waitForFunction(() => window.__mirrorLab.registry.alignmentTicks >= 5, null, { timeout: 10000 });
    await page.waitForTimeout(7200); // 覆盖 6s 编排的各阶段
    const history = await page.evaluate(() => window.__mirrorLab.registry.alignmentHistory.map((m) => m.status));
    const coverageSeen = await page.evaluate(() =>
      window.__mirrorLab.registry.alignmentHistory.map((m) => m.coverage),
    );
    check(history.includes('too-far'), '样片前段被分析为「人物偏小」', [...new Set(history)]);
    check(history.includes('aligned'), '样片理想段被分析为「对齐良好」', [...new Set(history)]);
    check(history.some((s) => s === 'too-near' || s === 'offset'), '样片偏近/偏右段出现警告状态', [...new Set(history)]);
    check(Math.max(...coverageSeen) - Math.min(...coverageSeen) > 0.2, '画面人物占比随编排明显变化', {
      min: Math.min(...coverageSeen),
      max: Math.max(...coverageSeen),
    });

    await page.fill('#trial-height', '168');
    await page.waitForTimeout(250);
    const resultText = await page.textContent('#trial-result');
    check(resultText.includes('70 × 170'), '样片页改身高 168 → 同一引擎给出 70×170', resultText.slice(0, 160));
    await shot(page, rec, '04-sample-alignment-full-phase.jpeg');

    const closeSeq = await seqNow(page);
    await page.click('#btn-back-explain');
    await waitLab(page, 'trial:closed', closeSeq, 5000);
    const g = await assertCleanup(page, check, 'sample-direct-return');
    const explainHeight = await page.inputValue('#input-height');
    const manualText = await page.textContent('#manual-result');
    check(explainHeight === '168', '返回说明后手动表单保留试姿页设置 168', explainHeight);
    check(manualText.includes('70 × 170'), '说明页建议同步为 70×170', manualText.slice(0, 120));
    const videoReleased = await page.evaluate(() => {
      const v = document.getElementById('stage-video');
      return { src: v.src || '', paused: v.paused, readyState: v.readyState };
    });
    check(videoReleased.paused === true && videoReleased.src === '', '返回后样片 video 已暂停并释放 src', videoReleased);
    check(g.hook.calls.length === 0, '整个样片场景无摄像头请求', g.hook.calls.length);
    check(pageErrors.length === 0, '样片场景无页面错误', pageErrors);
    writeFileSync(
      join(EVENT_DIR, '04-sample-direct.json'),
      JSON.stringify({ statuses: [...new Set(history)], coverageRange: [Math.min(...coverageSeen), Math.max(...coverageSeen)] }, null, 2),
    );
  } finally {
    await context.close();
  }
}

/* ---------------- 场景 5：真实 Chrome 拒绝权限 ---------------- */
async function scenarioDeny(browser) {
  const { rec, check } = createScenario('05-真实Chrome拒绝权限 → 提示与温和退回/重试', 'deny');
  const { context, page, pageErrors } = await openPage(browser, { hookMode: 'instrument' });
  try {
    const s0 = await seqNow(page);
    await page.click('#btn-start-camera-hero');
    const reqStart = await waitLab(page, 'camera:request-start', s0, 8000);
    const err = await waitLab(page, 'camera:request-error', s0, 15000);
    check(err.errorName === 'NotAllowedError', '真实 Chrome 以 NotAllowedError 拒绝（启动参数 --deny-permission-prompts + 假设备）', err);
    rec.timings.requestToErrorMs = err.durationMs ?? null;
    const panelVisible = await page.isVisible('#fsm-denied');
    check(panelVisible, '拒绝后显示专用拒绝面板');
    const pillState = await page.getAttribute('#phase-pill', 'data-state');
    check(pillState === 'denied', '阶段药丸状态=denied', pillState);
    const msg = await page.textContent('#denied-message');
    check(/Permission denied|拒绝|权限/.test(msg), '拒绝文案可读', msg);
    await shot(page, rec, '05-denied.jpeg');

    // 再次请求 → 再次被真实拒绝
    const s1 = await seqNow(page);
    await page.click('#btn-retry-camera');
    const err2 = await waitLab(page, 'camera:request-error', s1, 15000);
    check(err2.errorName === 'NotAllowedError', '「再次请求」第二次仍得到真实拒绝', err2);
    const calls = await page.evaluate(() => window.__mediaHook.calls.length);
    check(calls === 2, '两次请求对应两次 getUserMedia 调用', calls);

    // 温和退回说明页
    const closeSeq = await seqNow(page);
    await page.click('#btn-back-explain');
    await waitLab(page, 'trial:closed', closeSeq, 5000);
    const g = await assertCleanup(page, check, 'deny-return');
    check(g.hook.tracks.length === 0, '拒绝路径没有产生任何轨道', g.hook.tracks.length);
    check(g.hook.calls.every((c) => c.state === 'rejected' && c.errorName === 'NotAllowedError'), '两次调用均记录为拒绝', g.hook.calls);
    check(pageErrors.length === 0, '拒绝流程无页面错误（拒绝是被正常处理的状态）', pageErrors);
    writeFileSync(join(EVENT_DIR, '05-deny.json'), JSON.stringify({ reqStart: reqStart.t, error: err, error2: err2 }, null, 2));
  } finally {
    await context.close();
  }
}

/* ---------------- 场景 6：迟迟未决定 + 中途返回 + 迟到放行回收 ---------------- */
async function scenarioPendingReturn(browser) {
  const { rec, check } = createScenario('06-权限迟迟未决 → 中途返回 → 迟到流被回收', 'pending');
  const { context, page, pageErrors } = await openPage(browser, { hookMode: 'pending' });
  try {
    const s0 = await seqNow(page);
    await page.click('#btn-start-camera-hero');
    await waitLab(page, 'camera:request-start', s0, 8000);
    await page.waitForSelector('#fsm-requesting:not([hidden])', { timeout: 5000 });
    const elapsedA = await page.textContent('#request-elapsed');
    await page.waitForTimeout(700);
    const elapsedB = await page.textContent('#request-elapsed');
    check(elapsedA !== elapsedB, '等待授权期间计时持续走动', { elapsedA, elapsedB });
    const pending = await page.evaluate(() => Boolean(window.__mediaHook.pending));
    check(pending, 'getUserMedia 请求悬而未决（模拟用户迟迟不选择）');
    const settledYet = await page.evaluate(() => window.__mirrorLab.events.some((e) => ['camera:request-ok', 'camera:request-error'].includes(e.name)));
    check(!settledYet, '未决定期间应用未收到成功/失败');
    await shot(page, rec, '06-pending.jpeg');

    // 用户中途返回
    const cancelSeq = await seqNow(page);
    await page.click('#btn-cancel-camera');
    await waitLab(page, 'trial:closed', cancelSeq, 5000);
    const g0 = await grab(page, 0);
    check(g0.registry.rafLoops === 0 && g0.registry.stagesAlive === 0, '返回瞬间对齐循环与舞台已停', g0.registry);
    check(g0.hook.raf.outstanding === 0, '返回瞬间无未决 RAF', g0.hook.raf);
    check(g0.ui.explainHidden === false, '已回到说明页', g0.ui);

    // 此时用户才在浏览器里点了允许（门控放行一条真实 canvas 流）
    await page.evaluate(() => window.__mediaHook.settle('allow'));
    const stale = await waitLab(page, 'camera:stale-stream-stopped', cancelSeq, 8000);
    check(Boolean(stale), '迟到的授权流被识别为过期并立即停止', stale);
    await page.waitForTimeout(400);
    const g1 = await grab(page, 0);
    check(g1.hook.tracks.length === 1 && g1.hook.tracks[0].readyState === 'ended', '迟到流的轨道已停止（无残留视频工作）', g1.hook.tracks);
    check(g1.registry.activeStreams === 0 && g1.registry.liveTracks === 0, '迟到流未计入活动工作', g1.registry);
    const okEvents = await page.evaluate(() => window.__mirrorLab.events.filter((e) => e.name === 'camera:request-ok').length);
    check(okEvents === 0, '取消后迟到的成功没有把画面重新挂起（无 request-ok）', okEvents);
    const stillExplain = await page.isVisible('#view-explain');
    check(stillExplain, '页面仍停留在说明页，没有被迟到回调带回试姿');
    await shot(page, rec, '07-pending-late-cleanup.jpeg');
    check(pageErrors.length === 0, '未决/取消/迟到流程无页面错误', pageErrors);
    writeFileSync(join(EVENT_DIR, '06-pending-return.json'), JSON.stringify(g1, null, 2));
  } finally {
    await context.close();
  }
}

/* ---------------- 执行 ---------------- */
const startedAt = new Date();
let chromeVersion = 'unknown';

console.log(`\n镜尺 MirrorFit Chrome 演练`);
console.log(`  Chrome 二进制: ${CHROME_BIN}`);
console.log(`  headless: ${HEADLESS}  服务: ${BASE}`);

const browsers = {};
try {
  browsers.allow = await chromium.launch({
    executablePath: CHROME_BIN,
    headless: HEADLESS,
    slowMo: SLOW_MO,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  chromeVersion = browsers.allow.version();
  browsers.deny = await chromium.launch({
    executablePath: CHROME_BIN,
    headless: HEADLESS,
    slowMo: SLOW_MO,
    args: ['--use-fake-device-for-media-stream', '--deny-permission-prompts'],
  });
  browsers.pending = await chromium.launch({
    executablePath: CHROME_BIN,
    headless: HEADLESS,
    slowMo: SLOW_MO,
    args: [],
  });
  console.log(`  Chrome 版本: ${chromeVersion}\n`);

  console.log('资产检查');
  const assetRec = { checks: [] };
  await checkAssets((cond, message, detail) => {
    assetRec.checks.push({ ok: Boolean(cond), message, detail });
    console.log(`  ${cond ? '✓' : '✗'} ${message}`);
  });

  console.log('\n场景 1/6');
  await scenarioManualLazy(browsers.allow);
  console.log('\n场景 2/6');
  await scenarioCameraAllowRepeat(browsers.allow);
  console.log('\n场景 3/6');
  await scenarioSourceSwitch(browsers.allow);
  console.log('\n场景 4/6');
  await scenarioSampleDirect(browsers.allow);
  console.log('\n场景 5/6');
  await scenarioDeny(browsers.deny);
  console.log('\n场景 6/6');
  await scenarioPendingReturn(browsers.pending);
} catch (err) {
  console.error('\n运行器致命错误:', err);
  scenarioRecords.push({
    name: 'runner-fatal',
    ok: false,
    fatal: String(err?.stack || err),
    checks: [],
    screenshots: [],
    timings: {},
    cycles: [],
    startedAt: new Date().toISOString(),
    durationMs: 0,
  });
} finally {
  for (const b of Object.values(browsers)) {
    try {
      await b.close();
    } catch {
      /* ignore */
    }
  }
  await server.close();
}

/* ---------------- 报告 ---------------- */
const finishedAt = new Date();
const allChecks = scenarioRecords.flatMap((s) => s.checks);
const passedChecks = allChecks.filter((c) => c.ok).length;
const failedChecks = allChecks.length - passedChecks;
const scenarioPassed = scenarioRecords.filter((s) => s.ok && !s.fatal).length;

const report = {
  product: '镜尺 MirrorFit · 虚构试衣镜尺寸建议页本地演练',
  generatedAt: finishedAt.toISOString(),
  startedAt: startedAt.toISOString(),
  durationMs: finishedAt - startedAt,
  environment: {
    platform: process.platform,
    node: process.version,
    chromeBin: CHROME_BIN,
    chromeVersion,
    headless: HEADLESS,
    playwrightCore: '1.65.2',
    baseUrl: BASE,
  },
  summary: {
    scenariosTotal: scenarioRecords.length,
    scenariosPassed: scenarioPassed,
    checksTotal: allChecks.length,
    checksPassed: passedChecks,
    checksFailed: failedChecks,
  },
  assetChecks,
  scenarios: scenarioRecords.map((s) => ({
    name: s.name,
    browserGroup: s.browserGroup,
    ok: s.ok,
    fatal: s.fatal,
    startedAt: s.startedAt,
    durationMs: s.durationMs,
    checkCount: s.checks.length,
    failedChecks: s.checks.filter((c) => !c.ok),
    timings: s.timings,
    cycles: s.cycles,
    screenshots: s.screenshots,
    checks: s.checks,
  })),
};

writeFileSync(join(REPORT_DIR, 'timing-report.json'), JSON.stringify(report, null, 2));

const md = [];
md.push('# 镜尺 MirrorFit · 真实 Chrome 本地演练报告');
md.push('');
md.push(`- 生成时间：${report.generatedAt}`);
md.push(`- 环境：${process.platform} / Node ${process.version} / ${chromeVersion}（${HEADLESS ? 'headless 新模式' : 'headed'}）`);
md.push(`- 服务：${BASE}`);
md.push(`- 结果：场景 **${scenarioPassed}/${scenarioRecords.length}** 通过；断言 **${passedChecks}/${allChecks.length}** 通过（失败 ${failedChecks}）`);
md.push('');
md.push('## 点击 → 真实首帧时间（可复查）');
md.push('');
md.push('| 轮次 | 点击→首帧(ms) | 请求开始→首帧(ms) | 请求→授权返回(ms) | 首帧确认方式 | 阶段 |');
md.push('| --- | ---: | ---: | ---: | --- | --- |');
for (const s of scenarioRecords) {
  for (const c of s.cycles || []) {
    md.push(
      `| ${s.name.slice(0, 12)} #${c.cycle} | ${c.timingsMs.clickToFirstFrame} | ${c.timingsMs.requestStartToFirstFrame} | ${c.timingsMs.getUserMediaResolve ?? '—'} | ${c.timingsMs.firstFrameHow} | ${c.phase} |`,
    );
  }
}
const deny = scenarioRecords.find((s) => s.name.startsWith('05'));
if (deny?.timings?.requestToErrorMs != null) {
  md.push(`| 拒绝场景 | — | — | 请求→NotAllowedError ${deny.timings.requestToErrorMs}ms | 真实 Chrome 拒绝 | denied |`);
}
md.push('');
md.push('## 重复开启残留检查（场景 02 三轮）');
md.push('');
const repeat = scenarioRecords.find((s) => s.name.startsWith('02'));
if (repeat) {
  md.push('| 轮次 | 存活流峰值 | RAF循环 | 舞台 | RAF未决 | 返回后轨道 |');
  md.push('| --- | ---: | ---: | ---: | ---: | --- |');
  for (const c of repeat.cycles || []) {
    md.push(
      `| ${c.cycle} | ${c.live.activeStreams} | ${c.live.rafLoops} | ${c.live.stagesAlive} | ${c.live.rafOutstanding} | ${c.afterReturn?.allTracksEnded ? '全部 ended' : '有残留'} |`,
    );
  }
  md.push('');
  md.push(`- 总 getUserMedia 调用：${repeat.timings.totalGetUserMediaCalls}（期望 3）`);
  md.push(`- RAF 启停配对：${repeat.timings.rafLoopStarts} 开 / ${repeat.timings.rafLoopStops} 停`);
  md.push(`- 峰值活动流：${repeat.timings.peakActiveStreams}（期望 1）`);
}
md.push('');
md.push('## 资产检查');
md.push('');
md.push('| 路径 | 状态 | 类型 | 字节 | 结果 |');
md.push('| --- | ---: | --- | ---: | --- |');
for (const a of assetChecks) md.push(`| ${a.path} | ${a.status} | ${a.contentType} | ${a.bytes} | ${a.ok ? '✓' : '✗'} |`);
md.push('');
md.push('## 各场景断言');
md.push('');
for (const s of scenarioRecords) {
  md.push(`### ${s.ok ? '✅' : '❌'} ${s.name}`);
  if (s.fatal) md.push(`\n致命错误：\n\`\`\`\n${s.fatal}\n\`\`\`\n`);
  for (const c of s.checks) {
    md.push(`- ${c.ok ? '✓' : '✗'} ${c.message}${c.detail !== undefined ? ` — \`${JSON.stringify(c.detail).slice(0, 220)}\`` : ''}`);
  }
  if (s.screenshots.length) md.push(`\n截图：${s.screenshots.map((p) => `![${p}](${p})`).join(' ')}`);
  md.push('');
}
md.push('## 复查入口');
md.push('');
md.push('- 结构化计时与全部断言：`reports/chrome/timing-report.json`');
md.push('- 每场景原始事件/钩子数据：`reports/chrome/events/*.json`');
md.push('- 截图：`reports/chrome/screenshots/`');
md.push('- 页面内实时事件流：浏览器控制台 `window.__mirrorLab.events`、`window.__mediaHook`');
writeFileSync(join(REPORT_DIR, 'timing-report.md'), md.join('\n'));

console.log(`\n报告已写入 ${join(REPORT_DIR, 'timing-report.json')}`);
console.log(`Markdown: ${join(REPORT_DIR, 'timing-report.md')}`);
console.log(`结果: 场景 ${scenarioPassed}/${scenarioRecords.length} 通过，断言 ${passedChecks}/${allChecks.length} 通过`);
if (failedChecks > 0 || scenarioPassed !== scenarioRecords.length) {
  console.error(`存在失败：${failedChecks} 条断言`);
  process.exitCode = 1;
}
