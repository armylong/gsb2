// 真实 Chrome（CDP）证据采集：
//   1. 两个构建变体的首屏资源瀑布（验证抽屉包何时加入）
//   2. 真实点击开合 + 5 轮循环，断言单例/不叠加任务/模块缓存不重复请求
//   3. 动画与抽屉滚动并发：rAF 帧监测 + longtask + CDP Trace
//      （Layout/UpdateLayoutTree/Paint 聚合、Paint 裁剪区域、长帧归因）
//   4. Overlay 绘制区域高亮截图
//   5. 优化版 #fault=short 深链直达瀑布
// 产物：evidence/records/*.json + evidence/shots/*.png；原始 trace 落 tmp/（gitignore）。
//
// 用法：
//   node scripts/collect-evidence.mjs                # 全部变体、完整时长
//   node scripts/collect-evidence.mjs --variant=optimized
//   QUICK=1 node scripts/collect-evidence.mjs        # 缩短场景（调试用）
//   node scripts/collect-evidence.mjs --headed       # 有头 Chrome（默认 headless=new）
import fs from 'node:fs';
import path from 'node:path';
import {
  startServer,
  openBrowserSession,
  navigate,
  clickSelector,
  waitDrawerState,
  resourceWaterfall,
  getMonitor,
  getAppRings,
  screenshot,
  writeRecord,
  writeRawTrace,
  VIEWPORT,
  VARIANT_URLS,
  SHOT_DIR,
  RECORD_DIR,
} from './lib/harness.mjs';
import { sleep, waitForExpr } from './lib/cdp.mjs';
import { analyzeTrace, summarizeFrames, attributeLongFrames } from './lib/analyze-trace.mjs';

const args = process.argv.slice(2);
const variantArg = (args.find((a) => a.startsWith('--variant=')) || '--variant=all').split('=')[1];
const HEADLESS = !args.includes('--headed');
const QUICK = process.env.QUICK === '1';
const LONG_MS = QUICK ? 6000 : 14000;
const SHORT_MS = QUICK ? 4000 : 8000;
const THROTTLE_MS = QUICK ? 6000 : 16000;
const THROTTLE_RATE = 10; // DevTools 标准 CPU 节流倍率；实测 r8 在高负载机上长帧有波动，r10 能稳定复现基线长帧而优化版仍平滑
const STEP_MS = QUICK ? 120 : 110;

const TRACE_CATEGORIES = [
  'devtools.timeline',
  'disabled-by-default-devtools.timeline',
  'disabled-by-default-devtools.timeline-instant',
  'loading',
  'network',
  'toplevel',
  'blink.user_timing',
  'latencyInfo',
].join(',');

const checks = [];
function check(name, pass, detail = '') {
  checks.push({ name, pass: !!pass, detail });
  console.log(`[check ${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' :: ' + detail : ''}`);
}

const server = await startServer(4187);
const base = server.baseUrl;
console.log('[collect] static server', base);

const meta = {
  startedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  viewport: VIEWPORT,
  headless: HEADLESS,
  quick: QUICK,
  command: 'node scripts/collect-evidence.mjs' + (variantArg !== 'all' ? ` --variant=${variantArg}` : ''),
  chrome: null,
  variants: {},
  checks,
};

// ---------- Trace 场景 ----------
async function runConcurrentTrace(session, variant, doc, durationMs, opts = {}) {
  const { cpuRate = 1, suffix = '' } = opts;
  const { cdp } = session;
  const tag = suffix ? `-${suffix}` : '';
  const paintClips = [];
  const onPainted = (p) => paintClips.push({ layerId: p.layerId, clip: p.clip });
  cdp.on('LayerTree.layerPainted', onPainted);

  const traceEvents = [];
  cdp.on('Tracing.dataCollected', (p) => traceEvents.push(...(p.value || [])));
  let resolveComplete;
  const complete = new Promise((r) => {
    resolveComplete = r;
  });
  cdp.on('Tracing.tracingComplete', () => resolveComplete());

  if (cpuRate !== 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
  try {
    // 每个场景独立：重置帧监测器，并清空页面内工作环，避免上一场景的计时混入
    await cdp.eval(`(() => {
      if (window.__cdpMonitor) window.__cdpMonitor.reset();
      const v = window.__app && window.__app.stage && window.__app.stage.view;
      if (v && v.timing && v.timing.frameRing) v.timing.frameRing.length = 0;
      const d = window.__app && window.__app.drawer;
      if (d && d.strategy && d.strategy.stats && d.strategy.stats.ring) d.strategy.stats.ring.length = 0;
      if (window.__cdpMonitor) window.__cdpMonitor.mark('${doc}-start');
    })()`);
    await cdp.send('Tracing.start', { categories: TRACE_CATEGORIES, transferMode: 'ReportEvents' });
    await sleep(200);

    const t0 = Date.now();
    let steps = 0;
    let maxScrollSeen = 0;
    const samples = [];
    const hashBefore = await cdp.eval(`window.__app.stage.view.hash()`);

    while (Date.now() - t0 < durationMs) {
      const step = await cdp.eval(`window.__lab.scrollStep()`).catch((e) => ({ error: String(e) }));
      steps += 1;
      if (step && typeof step.max === 'number') maxScrollSeen = Math.max(maxScrollSeen, step.scrollTop);
      if (steps % 16 === 0) {
        const s = await cdp.eval(
          `({ col: window.__app.stage.view.columnIndex, frames: window.__app.stage.view.stats.frames, redraws: window.__app.stage.view.stats.fullRedraws, pushes: window.__app.stage.view.stats.columnsPushed })`
        );
        samples.push({ atMs: Date.now() - t0, ...s });
      }
      await sleep(STEP_MS);
    }

    const hashAfter = await cdp.eval(`window.__app.stage.view.hash()`);
    await cdp.eval(`window.__cdpMonitor.mark('${doc}-end')`);
    await cdp.send('Tracing.end');
    await Promise.race([complete, sleep(10000)]);
    await sleep(400);

    var hashAfterOut = hashAfter;
    var hashBeforeOut = hashBefore;
    var samplesOut = samples;
    var maxScrollOut = maxScrollSeen;
    var stepsOut = steps;
  } finally {
    if (cpuRate !== 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
  }

  const monitor = await getMonitor(cdp);
  const rings = await getAppRings(cdp);
  const analysis = analyzeTrace(traceEvents);
  const frameSummary = summarizeFrames(monitor.frames);
  const attribution = attributeLongFrames(frameSummary, monitor.frames, rings);
  const drawerState = await cdp.eval(`window.__lab.drawerState()`);
  const viewSnapshot = await cdp.eval(`window.__app.stage.view.snapshot()`);

  writeRawTrace(`trace-${variant}-${doc}${tag}.json`, traceEvents);

  const record = {
    variant,
    doc,
    cpuRate,
    capturedAt: new Date().toISOString(),
    durationMs: durationMs,
    driver: { kind: 'cdp-eval-scrollStep-bounce', stepMs: STEP_MS, steps: stepsOut, maxScrollSeen: maxScrollOut },
    hashBefore: hashBeforeOut,
    hashAfter: hashAfterOut,
    animationChanged: hashBeforeOut !== hashAfterOut,
    samples: samplesOut,
    frame: frameSummary,
    longtasks: monitor.longtasks,
    marks: monitor.marks,
    attribution,
    trace: analysis,
    layerPaintedClips: paintClips,
    rings: { frameWork: rings.frameWork, scrollRuns: rings.scrollRuns },
    drawerState,
    viewSnapshot,
  };
  writeRecord(`perf-${variant}-${doc}${tag}.json`, record);

  console.log(
    `[perf:${variant}/${doc}${cpuRate !== 1 ? `/cpu${cpuRate}x` : ''}] fps=${frameSummary.fps} p95=${frameSummary.p95Ms}ms max=${frameSummary.maxMs}ms ` +
      `long(>=50)=${frameSummary.longFrames} jank(>33)=${frameSummary.jankFrames} ` +
      `Layout=${analysis.traceAgg.Layout?.count || 0}(${analysis.traceAgg.Layout?.totalMs || 0}ms) ` +
      `PaintNodes=${analysis.paintByNode.length} PaintClips=${analysis.paintClipCount}`
  );
  return record;
}

// ---------- 单个变体全流程 ----------
async function collectVariant(variant, port) {
  console.log(`\n===== variant: ${variant} (${VARIANT_URLS[variant]}) =====`);
  const session = await openBrowserSession({ variant, port, headless: HEADLESS });
  const { cdp } = session;
  const out = { variant, url: `${base}${VARIANT_URLS[variant]}`, phases: {} };

  try {
    // S1 首屏
    await navigate(cdp, `${base}${VARIANT_URLS[variant]}`);
    await sleep(1800); // 预卷 + 若干帧 + 资源落定
    const initialWaterfall = await resourceWaterfall(cdp, base);
    out.phases.initialWaterfall = initialWaterfall;
    await screenshot(cdp, path.join(SHOT_DIR, `initial-${variant}.png`));

    const kinds = new Set(initialWaterfall.map((r) => r.kind));
    if (variant === 'optimized') {
      check(
        'opt-initial-split',
        kinds.has('entry-index.js') && kinds.has('styles.css') &&
          !kinds.has('drawer-loader.js') && !kinds.has('doc-short.js') &&
          !kinds.has('doc-long.js') && !kinds.has('shared-figures.js'),
        `首屏资源种类: ${[...kinds].join(', ')}`
      );
    } else {
      const bundle = initialWaterfall.find((r) => r.kind === 'baseline-bundle.js');
      check(
        'base-initial-eager-bundle',
        !!bundle && bundle.encodedBodySize > 30000 && !kinds.has('drawer-loader.js'),
        `baseline-bundle encoded=${bundle?.encodedBodySize}B transfer=${bundle?.transferSize}B`
      );
    }

    // 调速验证（在开抽屉前）：2× 下 1.2s 内应推进约 48 列
    const col0 = await cdp.eval(`window.__app.stage.view.columnIndex`);
    await cdp.eval(`window.__lab.setSpeed(2)`);
    await sleep(1200);
    const col1 = await cdp.eval(`window.__app.stage.view.columnIndex`);
    await cdp.eval(`window.__lab.setSpeed(1)`);
    const rate = (col1 - col0) / 1.2;
    check('speed-control-2x', rate > 30 && rate < 60, `2× 实测列速率 ${rate.toFixed(1)} 列/s（期望约 40）`);

    // S2 首次打开短稿（真实点击），并记录点击时刻与新加入资源
    await cdp.eval(`window.__cdpMonitor.mark('click-open-short')`);
    await clickSelector(cdp, '#open-short');
    const shortState = await waitDrawerState(cdp, { docId: 'short', sections: 5, timeout: 20000 });
    await sleep(700);
    const afterShort = await resourceWaterfall(cdp, base);
    out.phases.afterShortWaterfall = afterShort;
    const shortNew = afterShort.filter((r) => !initialWaterfall.some((i) => i.path === r.path));
    out.phases.shortNewAssets = shortNew;

    if (variant === 'optimized') {
      const loader = shortNew.find((r) => r.kind === 'drawer-loader.js');
      const doc = shortNew.find((r) => r.kind === 'doc-short.js');
      const fig = shortNew.find((r) => r.kind === 'shared-figures.js');
      check(
        'opt-short-chunks-on-click',
        !!loader && !!doc && !!fig && loader.startMs > 1000,
        `抽屉包加入时刻(相对导航): loader=${loader?.startMs}ms short=${doc?.startMs}ms figures=${fig?.startMs}ms`
      );
    } else {
      check('base-short-no-new-chunk', shortNew.every((r) => r.kind === 'favicon' || r.initiatorType === 'css'),
        `基线开短稿新增请求: ${shortNew.map((r) => r.kind).join(',') || '无'}`);
    }

    // Esc 关闭验证（真实按键）
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(450);
    const closedByEsc = await cdp.eval(`window.__lab.drawerState().open`);
    check('esc-closes-drawer', closedByEsc === false, `Esc 后 open=${closedByEsc}`);

    // S2b 五轮开合循环（真实点击关闭/打开；长稿在循环中首次加载）
    const cycleLog = [];
    async function openAndWait(selector, docId, sections) {
      await clickSelector(cdp, selector);
      const s = await waitDrawerState(cdp, { docId, sections, timeout: 20000 });
      // 等抽屉 280ms 开合过渡结束，避免随后点击移动中的关闭按钮时坐标漂移
      await sleep(340);
      cycleLog.push({ action: `open:${docId}`, openCount: s.openCount, cached: s.cachedDocs });
      return s;
    }
    async function closeAndWait() {
      await clickSelector(cdp, '#drawer-close');
      // 必须等到状态关闭且遮罩真正 hidden（淡出计时器约 300ms），
      // 否则遮罩仍可能截获下一次顶栏按钮点击
      await waitForExpr(
        cdp,
        `(() => {
          const s = window.__lab.drawerState();
          const b = document.getElementById('drawer-backdrop');
          return !!(s && s.open === false && b.hidden === true);
        })()`,
        { timeout: 6000, interval: 100, label: 'drawer-closed-backdrop-hidden' }
      ).catch((e) => console.log('[warn] closeAndWait 等待遮罩隐藏超时:', e.message));
      const s = await cdp.eval(`window.__lab.drawerState()`);
      cycleLog.push({ action: 'close', closeCount: s.closeCount, open: s.open });
      return s;
    }

    await openAndWait('#open-short', 'short', 5); // 第 2 次开短稿（首次在上面）
    await closeAndWait();
    const longFirst = await openAndWait('#open-long', 'long', 8); // 首次长稿
    await sleep(600);
    const afterLong = await resourceWaterfall(cdp, base);
    out.phases.afterLongWaterfall = afterLong;
    const longNew = afterLong.filter((r) => !afterShort.some((i) => i.path === r.path));
    out.phases.longNewAssets = longNew;
    if (variant === 'optimized') {
      const longChunk = longNew.find((r) => r.kind === 'doc-long.js');
      check('opt-long-chunk-on-click', !!longChunk && longChunk.startMs > 1000, `长稿包加入时刻 ${longChunk?.startMs}ms`);
    }
    await closeAndWait();
    await openAndWait('#open-short', 'short', 5); // 缓存命中
    await closeAndWait();
    await openAndWait('#open-long', 'long', 8); // 缓存命中，保持打开做并发场景

    // 生命周期/不叠加任务断言
    const life = await cdp.eval(`window.__lab.drawerState()`);
    const framesA = await cdp.eval(`window.__app.stage.view.stats.frames`);
    await sleep(1000);
    const framesB = await cdp.eval(`window.__app.stage.view.stats.frames`);
    const rafRate = framesB - framesA;
    const longEntries = await resourceWaterfall(cdp, base);
    const longRequests = longEntries.filter((r) => r.kind === 'doc-long.js').length;
    const shortRequests = longEntries.filter((r) => r.kind === 'doc-short.js').length;
    const bundleRequests = longEntries.filter((r) => r.kind === 'baseline-bundle.js').length;
    check('lifecycle-single-chrome-bindings', life.chromeBindings === 1, `chromeBindings=${life.chromeBindings} openCount=${life.openCount} closeCount=${life.closeCount}`);
    check('lifecycle-animation-keeps-running', rafRate >= 45, `开合循环后 1s 内 rAF 回调 ${rafRate} 次`);
    if (variant === 'optimized') {
      check('lifecycle-no-duplicate-doc-requests', longRequests === 1 && shortRequests === 1, `long 请求 ${longRequests} 次, short 请求 ${shortRequests} 次（模块/缓存复用）`);
    } else {
      check('lifecycle-baseline-eager-single-bundle', longRequests === 0 && shortRequests === 0 && bundleRequests === 1,
        `基线无独立文稿 chunk（long=${longRequests} short=${shortRequests}），单 bundle 请求 ${bundleRequests} 次`);
    }

    // 单次滚动事件计数：清零后程序化滚一格，事件/处理不应叠加
    await cdp.eval(`(() => { const s = window.__app.drawer.strategy.stats; s.scrollEvents = 0; s.handlerRuns = 0; if (s.rafSchedules!=null) s.rafSchedules=0; })()`);
    await cdp.eval(`window.__lab.setScroll(520)`);
    await sleep(300);
    const scrollCount = await cdp.eval(`window.__app.drawer.strategy.stats`);
    check('single-scroll-no-task-stack', scrollCount.scrollEvents <= 2 && scrollCount.handlerRuns <= 3,
      `一次滚动后 scrollEvents=${scrollCount.scrollEvents} handlerRuns=${scrollCount.handlerRuns}${scrollCount.rafSchedules!=null ? ` rafSchedules=${scrollCount.rafSchedules}` : ''}`);

    out.phases.lifecycle = { life, rafRate, longRequests, shortRequests, scrollCount, cycleLog };
    writeRecord(`lifecycle-${variant}.json`, { variant, capturedAt: new Date().toISOString(), ...out.phases.lifecycle, checks: checks.filter((c) => c.name.startsWith('lifecycle') || c.name.startsWith('single')) });

    // S3 并发场景：长稿
    await cdp.eval(`window.__lab.resetScrollDir(); window.__lab.setScroll(0)`);
    await sleep(300);
    const perfLong = await runConcurrentTrace(session, variant, 'long', LONG_MS);
    const longColDelta = perfLong.samples.length > 1 ? perfLong.samples.at(-1).col - perfLong.samples[0].col : 0;
    check(`${variant}-concurrent-long-updates`, perfLong.animationChanged && longColDelta > (LONG_MS / 1000) * 10 &&
      perfLong.driver.maxScrollSeen >= perfLong.drawerState.scrollHeight - perfLong.drawerState.clientHeight - 60,
      `列推进 ${longColDelta}（阈值 ${Math.round((LONG_MS / 1000) * 10)}）, 最大滚动 ${perfLong.driver.maxScrollSeen}/${perfLong.drawerState.scrollHeight - perfLong.drawerState.clientHeight}`);

    // S3a-extra：CPU 节流对照（真实 Chrome 的 DevTools 节流，模拟低端机），
    // 在快机上稳定复现基线长帧、验证优化版仍平滑。
    await cdp.eval(`window.__lab.resetScrollDir(); window.__lab.setScroll(0)`);
    await sleep(300);
    const perfThrottled = await runConcurrentTrace(session, variant, 'long', THROTTLE_MS, {
      cpuRate: THROTTLE_RATE,
      suffix: `throttled-r${THROTTLE_RATE}`,
    });
    out.throttledLong = summarize(perfThrottled);

    // S3b 并发场景：短稿（对照“抽屉越长越卡”的长度维度）
    await clickSelector(cdp, '.drawer__doc-tab[data-doc="short"]');
    await waitDrawerState(cdp, { docId: 'short', sections: 5 });
    await sleep(400);
    await cdp.eval(`window.__lab.resetScrollDir(); window.__lab.setScroll(0)`);
    await sleep(200);
    const perfShort = await runConcurrentTrace(session, variant, 'short', SHORT_MS);
    const shortColDelta = perfShort.samples.length > 1 ? perfShort.samples.at(-1).col - perfShort.samples[0].col : 0;
    check(`${variant}-concurrent-short-updates`, perfShort.animationChanged && shortColDelta > (SHORT_MS / 1000) * 8,
      `短稿并发列推进 ${shortColDelta}（阈值 ${Math.round((SHORT_MS / 1000) * 8)}）`);

    // S4 绘制区域高亮截图：先暂停颜色条动画（消除每帧画布/根节点 Paint 干扰），
    // 只制造一次抽屉滚动跳变并抓单轮 Paint 矩形，避免连续帧半透明绿矩形累积成绿幕。
    await clickSelector(cdp, '.drawer__doc-tab[data-doc="long"]');
    await waitDrawerState(cdp, { docId: 'long', sections: 8 });
    await sleep(300);
    await cdp.eval(`window.__app.stage.view.pause()`);
    const maxScroll = await cdp.eval(`(() => { const el=document.getElementById('drawer-scroll'); return el.scrollHeight-el.clientHeight; })()`);
    await cdp.eval(`window.__lab.setScroll(Math.round(${maxScroll}*0.30))`);
    await sleep(500);
    await cdp.send('Overlay.setShowPaintRects', { result: true, show: true });
    await cdp.eval(`window.__lab.setScroll(Math.round(${maxScroll}*0.55))`);
    await sleep(500);
    await screenshot(cdp, path.join(SHOT_DIR, `paint-rects-${variant}.png`));
    await cdp.send('Overlay.setShowPaintRects', { result: false, show: false });
    await cdp.eval(`window.__app.stage.view.start()`);
    await sleep(150);

    out.perf = { long: summarize(perfLong), short: summarize(perfShort) };
  } finally {
    await session.close();
  }
  return out;
}

function summarize(r) {
  return {
    doc: r.doc,
    frame: r.frame,
    traceAgg: r.trace.traceAgg,
    paintRegions: r.trace.paintRegions,
    paintClipCount: r.trace.paintClipCount,
    topLongSlices: r.trace.topLongSlices.slice(0, 12),
    attribution: r.attribution.slice(0, 20),
    driver: r.driver,
  };
}

// ---------- S6 深链（仅优化版） ----------
async function collectDeepLink(port) {
  console.log('\n===== deeplink optimized #fault=short =====');
  const session = await openBrowserSession({ variant: 'optimized-deeplink', port, headless: HEADLESS });
  const { cdp } = session;
  try {
    // 查询串强制全新文档加载；hash 触发直达短稿
    const url = `${base}/optimized/?dl=1#fault=short`;
    await navigate(cdp, url);
    const s = await waitDrawerState(cdp, { docId: 'short', sections: 5, timeout: 20000 });
    await sleep(1200);
    const waterfall = await resourceWaterfall(cdp, base);
    await screenshot(cdp, path.join(SHOT_DIR, 'deeplink-short-optimized.png'));
    const drawerAssets = waterfall.filter((r) => ['drawer-loader.js', 'doc-short.js', 'shared-figures.js'].includes(r.kind));
    const longAbsent = !waterfall.some((r) => r.kind === 'doc-long.js');
    const early = drawerAssets.every((r) => r.startMs < 5000);
    check('deeplink-short-usable', s.open && s.docId === 'short' && s.sectionCount === 5, `深链直达短稿 sections=${s.sectionCount}`);
    check('deeplink-drawer-bundles-in-boot', drawerAssets.length === 3 && early && longAbsent,
      `抽屉包启动期时刻: ${drawerAssets.map((r) => `${r.kind}@${r.startMs}ms`).join(', ')}; long 包未请求=${longAbsent}`);
    const record = { capturedAt: new Date().toISOString(), url, drawerState: s, waterfall, drawerAssets, longAbsent };
    writeRecord('deeplink-optimized.json', record);
    return record;
  } finally {
    await session.close();
  }
}

// ---------- 执行 ----------
const variants = variantArg === 'all' ? ['optimized', 'baseline'] : [variantArg];
meta.chrome = (await import('./lib/cdp.mjs')).findChrome();

const results = {};
let port = 9351;
for (const v of variants) {
  results[v] = await collectVariant(v, port);
  port += 2;
}
if (variants.includes('optimized')) {
  results.deeplink = await collectDeepLink(9357);
}

// 节流长帧对照汇总（需求 5 的核心掉帧记录）
const throttledRecords = {};
for (const v of variants) {
  const file = `perf-${v}-long-throttled-r${THROTTLE_RATE}.json`;
  try {
    throttledRecords[v] = JSON.parse(fs.readFileSync(path.join(RECORD_DIR, file), 'utf8'));
  } catch {
    throttledRecords[v] = null;
  }
}
if (throttledRecords.baseline && throttledRecords.optimized) {
  const b = throttledRecords.baseline.frame;
  const o = throttledRecords.optimized.frame;
  const comparison = {
    generatedAt: new Date().toISOString(),
    cpuRate: THROTTLE_RATE,
    durationMs: THROTTLE_MS,
    baseline: { fps: b.fps, meanMs: b.meanMs, p95Ms: b.p95Ms, p99Ms: b.p99Ms, maxMs: b.maxMs, jankFrames: b.jankFrames, longFrames: b.longFrames, severeFrames: b.severeFrames, longFrameList: b.longFrameList },
    optimized: { fps: o.fps, meanMs: o.meanMs, p95Ms: o.p95Ms, p99Ms: o.p99Ms, maxMs: o.maxMs, jankFrames: o.jankFrames, longFrames: o.longFrames, severeFrames: o.severeFrames, longFrameList: o.longFrameList },
    explanation: 'rate=8 CPU 节流 + 长图文抽屉往返滚动 + 颜色条并发；基线每帧整幅重建且滚动联动读写抖动，优化版增量列 + transform 批处理 + 布局隔离',
  };
  writeRecord('throttled-comparison.json', comparison);
  check(
    'throttled-longframe-contrast',
    b.longFrames >= 2 && b.longFrames > o.longFrames && b.jankFrames >= 10 && b.jankFrames > o.jankFrames,
    `rate${THROTTLE_RATE}: 基线 long=${b.longFrames} jank=${b.jankFrames} fps=${b.fps} | 优化 long=${o.longFrames} jank=${o.jankFrames} fps=${o.fps}`
  );
}

// 汇总瀑布
const waterfallSummary = {
  generatedAt: new Date().toISOString(),
  baseUrl: base,
  optimizedInitial: results.optimized?.phases.initialWaterfall || null,
  optimizedShortNew: results.optimized?.phases.shortNewAssets || null,
  optimizedLongNew: results.optimized?.phases.longNewAssets || null,
  baselineInitial: results.baseline?.phases.initialWaterfall || null,
  deeplinkShort: results.deeplink?.waterfall || null,
};
writeRecord('waterfall.json', waterfallSummary);

meta.finishedAt = new Date().toISOString();
meta.allChecksPass = checks.every((c) => c.pass);
writeRecord('collection-summary.json', meta);

await server.close();
console.log('\n[collect] 完成。检查通过:', checks.filter((c) => c.pass).length, '/', checks.length);
if (!meta.allChecksPass) {
  console.log('[collect] 存在失败检查，见 evidence/records/collection-summary.json');
  process.exitCode = 2;
}
