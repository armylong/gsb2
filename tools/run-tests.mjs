#!/usr/bin/env node
// run-tests.mjs —— 真实浏览器对比测试（Playwright）
//
// 测量维度：
//   1. 冷开（说明页）传输字节与资源数 —— 三种预载策略的“额外消耗”
//   2. 首次交互（点击进入 demo）等待毫秒与该路由新增字节 —— 取舍的另一端
//   3. 动画运行期帧等待（平均帧间隔、长帧数）
// 环境矩阵：快/慢 CPU（throttling）× 系统关闭动效（reducedMotion）× 三种浏览器
// 专项：快速互切的过期初始化不接管界面；直链只加载声明范围；减弱动效下关键阶段可见
//
// 用法：node tools/run-tests.mjs [--matrix full|quick] [--browsers chromium,firefox,webkit]
import { chromium, firefox, webkit } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BASE = process.env.BASE_URL || 'http://localhost:8127';
// 竞态测试专用：人为拉大资源延迟，保证快速互切时先到的初始化一定仍在途中
const BASE_LATENCY = process.env.BASE_LATENCY_URL || 'http://localhost:8128';
const args = process.argv.slice(2);
const matrix = args.includes('--matrix') ? args[args.indexOf('--matrix') + 1] : 'full';
const browserArg = args.includes('--browsers') ? args[args.indexOf('--browsers') + 1] : '';

const BROWSERS = { chromium, firefox, webkit };
const ALL_BROWSERS = browserArg ? browserArg.split(',') : ['chromium', 'firefox', 'webkit'];

const CPU_PROFILES = matrix === 'quick'
  ? [{ name: 'fast', cpu: 1 }, { name: 'slow', cpu: 4 }]
  : [{ name: 'fast', cpu: 1 }, { name: 'slow', cpu: 4 }, { name: 'very-slow', cpu: 6 }];
const MOTION_PROFILES = matrix === 'quick'
  ? [{ name: 'motion-on', reduced: 'no-preference' }]
  : [{ name: 'motion-on', reduced: 'no-preference' }, { name: 'motion-off', reduced: 'reduce' }];
const STRATEGIES = ['on-demand', 'eager', 'idle'];

const FLAT_SCOPE = ['engine.js', 'flat.js', 'paper-texture.svg', 'weight.svg'];
const CORR_SCOPE = ['engine.js', 'corrugated.js', 'paper-texture.svg', 'corrugation.svg', 'weight.svg'];

const results = [];
const assertions = [];
function check(name, ok, detail = '') {
  assertions.push({ name, ok, detail });
  console.log(`  ${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`);
}

async function freshContext(browser, browserName, cpu, reduced) {
  const context = await browser.newContext({
    reducedMotion: reduced,
    // 每次都是冷上下文；服务器也带 no-store，双重保证无缓存
  });
  const page = await context.newPage();
  // CDP CPU 节流仅 Chromium 支持；Firefox/WebKit 跑同一套场景但不做 CPU 降速
  if (browserName === 'chromium') {
    const session = await context.newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  }
  const bytes = { total: 0, byType: {}, urls: [] };
  page.on('response', async (res) => {
    try {
      const req = res.request();
      if (req.url().startsWith(BASE)) {
        const buf = await res.body();
        bytes.total += buf.length;
        const ext = req.url().split('.').pop().split('?')[0];
        bytes.byType[ext] = (bytes.byType[ext] || 0) + buf.length;
        bytes.urls.push(req.url().replace(BASE, ''));
      }
    } catch { /* 重定向/中断的响应忽略 */ }
  });
  return { context, page, bytes };
}

async function events(page) {
  return page.evaluate(() => window.__PAPER_BRIDGE__.getEvents());
}
async function resources(page) {
  return page.evaluate(() => window.__PAPER_BRIDGE__.getResources());
}
async function waitCommit(page, routeId) {
  await page.waitForFunction(
    (id) => window.__PAPER_BRIDGE__.getEvents().some(
      (e) => e.type === 'navigate:commit' && e.detail.routeId === id),
    routeId, { timeout: 15000 });
}
// ---- 场景 1：冷开 + 首交互，三策略 × CPU × 动效 ----
async function scenarioColdStartAndFirstClick(page, bytes, strategy) {
  const url = `${BASE}/?strategy=${strategy}`;
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PAPER_BRIDGE__);

  if (strategy === 'eager') {
    await page.waitForFunction(
      () => window.__PAPER_BRIDGE__.preloadStatus().every((s) => s.complete),
      null, { timeout: 10000 });
  } else if (strategy === 'idle') {
    // idle：等 load + 空闲回调（2s 兜底）跑完
    await page.waitForFunction(
      () => window.__PAPER_BRIDGE__.getEvents().some((e) => e.type === 'preload:complete'),
      null, { timeout: 12000 });
  } else {
    await page.waitForTimeout(300); // 基线：确认没有任何预载事件发生
  }

  const coldResources = await resources(page);
  const coldBytes = bytes.total;
  const preloadEvents = (await events(page)).filter((e) => e.type.startsWith('preload:'));
  const demoJsLoadedCold = coldResources.some((r) => /demos\/(flat|corrugated|engine)\.js/.test(r.short));

  // 首次交互：进入平板桥。同时取页面内 performance 时钟，算“点击 → commit”的真实等待
  const clickPerf = await page.evaluate(() => performance.now());
  await page.click('.card[data-demo="demo/flat"] .btn-primary');
  await waitCommit(page, 'demo/flat');
  const evs = await events(page);
  const commit = evs.filter((e) => e.type === 'navigate:commit').at(-1);
  const firstInteractionMs = Math.max(0, Math.round(commit.t - clickPerf));
  const loadDone = evs.filter((e) => e.type === 'scope:load:done').at(-1);
  const scopeWaitMs = loadDone ? Math.round(loadDone.detail.waitedMs) : null;
  const afterClickBytes = bytes.total - coldBytes;

  // 帧等待：连续模式播放并采样（平板桥 + 瓦楞桥各一次，比较两种结构的逐帧成本）；
  // 关动效模式改验阶段定格
  const snap = await page.evaluate(() => window.__PAPER_BRIDGE__.getSnapshot());
  let frameStats = null;
  let frameStatsCorr = null;
  let stageCheck = null;

  async function playCurrentDemo(tag) {
    await page.click('[data-act="play"]');
    await page.waitForFunction(() =>
      /进度 100%/.test(document.querySelector('[data-role="readout"]').textContent),
    { timeout: 15000 });
    const readout = (await page.textContent('[data-role="readout"]')).trim();
    const num = (re) => { const m = readout.match(re); return m ? Number(m[1]) : null; };
    const stats = {
      frames: num(/帧\s*(\d+)/),
      longFrames: num(/长帧\(>32ms\)\s*(\d+)/),
      avgDeltaMs: num(/帧等待\s*([\d.]+)ms/),
      avgWorkMs: num(/逐帧计算\s*([\d.]+)ms/),
      maxWorkMs: num(/峰值\s*([\d.]+)ms/),
      readout,
    };
    check(`帧采样有输出（${tag}）`, stats.frames > 0, readout);
    return stats;
  }

  if (!snap.reducedMotion) {
    frameStats = await playCurrentDemo(`${strategy}/flat`);

    // 切到瓦楞桥再播一次：两种结构的逐帧计算量应不同
    await page.evaluate(() => { location.hash = '#/demo/corrugated'; });
    await waitCommit(page, 'demo/corrugated');
    frameStatsCorr = await playCurrentDemo(`${strategy}/corrugated`);
  } else {
    const pills = await page.$$('.stage-pill');
    check(`关动效下出现关键阶段按钮（${strategy}）`, pills.length === 4, `${pills.length} 个`);
    await page.click('.stage-pill:nth-child(4)');
    stageCheck = await page.textContent('[data-role="stage-caption"]');
    check('关动效下可直达失稳阶段', /失稳|下垂/.test(stageCheck), stageCheck);
    const playDisabled = await page.$eval('[data-act="play"]', (el) => el.disabled);
    check('关动效下连续播放按钮禁用', playDisabled === true);
  }

  return {
    coldBytes,
    coldResourceCount: coldResources.length,
    demoJsLoadedCold,
    preloadEventCount: preloadEvents.length,
    firstInteractionMs,
    scopeWaitMs,
    afterClickBytes,
    frameStats,
    frameStatsCorr,
    stageCheck,
  };
}

// ---- 场景 2：快速互切，过期初始化不得接管（在延迟服务器上制造确定性竞态）----
async function scenarioRapidSwitch(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${BASE_LATENCY}/?strategy=on-demand`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__PAPER_BRIDGE__);

  // 连续切两个 demo，全程不等待任何 commit；延迟保证 flat 仍在加载时 corrugated 已发起
  await page.evaluate(() => { location.hash = '#/demo/flat'; });
  await page.evaluate(() => { location.hash = '#/demo/corrugated'; });

  await waitCommit(page, 'demo/corrugated');
  await page.waitForTimeout(900); // 等被中止/丢弃的 flat 请求走完
  const evs = await events(page);
  const guardEvents = evs.filter((e) =>
    e.type === 'navigate:stale-drop' || e.type === 'navigate:aborted');
  const flatCommits = evs.filter(
    (e) => e.type === 'navigate:commit' && e.detail.routeId === 'demo/flat');
  const lastCommit = evs.filter((e) => e.type === 'navigate:commit').at(-1);

  const heading = await page.textContent('.demo-head h2');
  check('快速互切后界面归属最后一次导航', heading.includes('瓦楞'), heading);
  check('过期初始化被守卫拦截（stale-drop 或 abort）', guardEvents.length >= 1,
    `${guardEvents.length} 次：${guardEvents.map((e) => e.type).join(',')}`);
  check('被丢弃的 flat 导航从未 commit 接管界面', flatCommits.length === 0,
    `${flatCommits.length} 次`);
  check('最后 commit 的路由是 corrugated', lastCommit.detail.routeId === 'demo/corrugated');

  // 反向再切一次，确认 token 机制对称有效
  await page.evaluate(() => { location.hash = '#/demo/corrugated'; });
  await page.evaluate(() => { location.hash = '#/demo/flat'; });
  await waitCommit(page, 'demo/flat');
  const heading2 = await page.textContent('.demo-head h2');
  check('反向快速互切同样正确', heading2.includes('平板'), heading2);
  await context.close();
  return { guardEvents: guardEvents.length, finalHeading: heading };
}

// ---- 场景 3：直链只加载 MANIFEST 声明范围（必须全新页面，hash 跳转不产生新文档请求）----
async function scenarioDeepLink(browser, routeId, scopeMarkers) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const urls = [];
  page.on('response', (res) => {
    if (res.url().startsWith(BASE)) urls.push(res.url().replace(BASE, ''));
  });
  await page.goto(`${BASE}/#/${routeId}`, { waitUntil: 'load' });
  await waitCommit(page, routeId);
  await page.waitForTimeout(300);
  const hasAll = scopeMarkers.every((m) => urls.some((u) => u.includes(m)));
  const otherDemo = routeId === 'demo/flat' ? 'corrugated.js' : 'flat.js';
  const noLeak = !urls.some((u) => u.includes(otherDemo));
  check(`直链 ${routeId} 加载全部声明资源`, hasAll);
  check(`直链 ${routeId} 未泄漏另一个 demo 的分包`, noLeak, otherDemo);
  await context.close();
  return { urls };
}

async function run() {
  mkdirSync(join(ROOT, 'results'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');

  for (const name of ALL_BROWSERS) {
    const launcher = BROWSERS[name];
    if (!launcher) { console.warn(`跳过未知浏览器 ${name}`); continue; }
    const browser = await launcher.launch();
    console.log(`\n=== 浏览器：${name} ${browser.version()} ===`);

    for (const cpu of CPU_PROFILES) {
      for (const motion of MOTION_PROFILES) {
        for (const strategy of STRATEGIES) {
          const tag = `${name}/${cpu.name}/${motion.name}/${strategy}`;
          const { context, page, bytes } = await freshContext(browser, name, cpu.cpu, motion.reduced);
          try {
            const metrics = await scenarioColdStartAndFirstClick(page, bytes, strategy);
            console.log(`[${tag}] 冷开 ${metrics.coldBytes}B / ${metrics.coldResourceCount} 资源，` +
              `首交互等待 ${metrics.firstInteractionMs}ms（范围加载 ${metrics.scopeWaitMs}ms），点击新增 ${metrics.afterClickBytes}B` +
              (metrics.demoJsLoadedCold ? '（动画包冷开已下载）' : ''));
            results.push({ browser: name, cpu: cpu.name, motion: motion.name, strategy, ...metrics });
          } catch (err) {
            console.error(`[${tag}] 失败:`, err.message);
            results.push({ browser: name, cpu: cpu.name, motion: motion.name, strategy, error: err.message });
          }
          await context.close();
        }
      }
    }

    // 专项测试各自创建独立上下文
    console.log(`\n--- ${name} 专项：快速互切（延迟服务器 ${BASE_LATENCY}）---`);
    const rapid = await scenarioRapidSwitch(browser);
    results.push({ browser: name, scenario: 'rapid-switch', ...rapid });

    console.log(`--- ${name} 专项：直链加载范围（全新页面）---`);
    const dl1 = await scenarioDeepLink(browser, 'demo/flat', FLAT_SCOPE);
    results.push({ browser: name, scenario: 'deeplink-flat', urls: dl1.urls });
    const dl2 = await scenarioDeepLink(browser, 'demo/corrugated', CORR_SCOPE);
    results.push({ browser: name, scenario: 'deeplink-corrugated', urls: dl2.urls });

    // 跨策略冷开字节断言：eager 必大于 on-demand；idle 完成后也应大于 on-demand
    const od = results.find((r) => r.browser === name && r.strategy === 'on-demand' && r.cpu === 'fast' && r.motion === 'motion-on');
    const eg = results.find((r) => r.browser === name && r.strategy === 'eager' && r.cpu === 'fast' && r.motion === 'motion-on');
    const il = results.find((r) => r.browser === name && r.strategy === 'idle' && r.cpu === 'fast' && r.motion === 'motion-on');
    if (od && eg) check('eager 冷开字节 > on-demand（额外消耗可量化）', eg.coldBytes > od.coldBytes, `${eg.coldBytes} vs ${od.coldBytes}`);
    if (od && il) check('idle 预载完成后字节 > on-demand', il.coldBytes > od.coldBytes, `${il.coldBytes} vs ${od.coldBytes}`);
    if (od) check('on-demand 冷开不含任何动画分包', od.demoJsLoadedCold === false);
    if (eg) check('eager 冷开已含动画分包', eg.demoJsLoadedCold === true);

    // 帧等待跨档位断言（仅 Chromium 有真实 CPU 节流；其它浏览器跑同样场景但不比较节流效果）
    if (name === 'chromium') {
      const fast = results.find((r) => r.browser === name && r.cpu === 'fast' && r.motion === 'motion-on' && r.strategy === 'on-demand');
      const slow = results.find((r) => r.browser === name && r.cpu === 'slow' && r.motion === 'motion-on' && r.strategy === 'on-demand');
      const vslow = results.find((r) => r.browser === name && r.cpu === 'very-slow' && r.motion === 'motion-on' && r.strategy === 'on-demand');
      if (fast && slow) check('慢 CPU 逐帧计算耗时 ≥ 快 CPU（帧等待差异可测）',
        slow.frameStats.avgWorkMs >= fast.frameStats.avgWorkMs,
        `慢 ${slow.frameStats.avgWorkMs}ms vs 快 ${fast.frameStats.avgWorkMs}ms`);
      if (fast && vslow) check('极慢 CPU 逐帧计算耗时 > 快 CPU',
        vslow.frameStats.avgWorkMs > fast.frameStats.avgWorkMs,
        `极慢 ${vslow.frameStats.avgWorkMs}ms vs 快 ${fast.frameStats.avgWorkMs}ms`);
    }
    // 两种结构的逐帧成本不同（瓦楞折面单元 + 拱推力迭代，成本应高于平板单层积分）
    const fastAny = results.find((r) => r.browser === name && r.cpu === 'fast' && r.motion === 'motion-on' && r.strategy === 'on-demand' && r.frameStatsCorr);
    if (fastAny) check('瓦楞桥逐帧计算成本高于平板桥（结构差异可测）',
      fastAny.frameStatsCorr.avgWorkMs > fastAny.frameStats.avgWorkMs,
      `瓦楞 ${fastAny.frameStatsCorr.avgWorkMs}ms vs 平板 ${fastAny.frameStats.avgWorkMs}ms`);
    await browser.close();
  }

  const jsonPath = join(ROOT, 'results', `run-${stamp}.json`);
  writeFileSync(jsonPath, JSON.stringify({ stamp, base: BASE, results, assertions }, null, 2));

  // Markdown 汇总
  const lines = ['# 纸桥示范测试结果', '', `生成时间：${stamp}`, `目标：${BASE}`, '',
    '## 冷开与首交互', '',
    '| 浏览器 | CPU | 动效 | 策略 | 冷开字节 | 资源数 | 首交互ms | 范围ms | 点击新增B | 平板逐帧ms | 平板长帧 | 瓦楞逐帧ms | 瓦楞长帧 | 动画包冷开已下载 |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  results.filter((r) => r.coldBytes != null).forEach((r) => {
    lines.push(`| ${r.browser} | ${r.cpu} | ${r.motion} | ${r.strategy} | ${r.coldBytes} | ${r.coldResourceCount} | ${r.firstInteractionMs ?? '-'} | ${r.scopeWaitMs ?? '-'} | ${r.afterClickBytes} | ${r.frameStats?.avgWorkMs ?? '-'} | ${r.frameStats?.longFrames ?? '-'} | ${r.frameStatsCorr?.avgWorkMs ?? '-'} | ${r.frameStatsCorr?.longFrames ?? '-'} | ${r.demoJsLoadedCold} |`);
  });
  lines.push('', '## 断言', '');
  assertions.forEach((a) => lines.push(`- ${a.ok ? '✓' : '✗'} ${a.name}${a.detail ? `（${a.detail}）` : ''}`));
  const mdPath = join(ROOT, 'results', `run-${stamp}.md`);
  writeFileSync(mdPath, lines.join('\n'));

  const failed = assertions.filter((a) => !a.ok);
  console.log(`\n断言 ${assertions.length} 条，失败 ${failed.length} 条`);
  console.log(`JSON: ${jsonPath}\n报告: ${mdPath}`);
  return failed.length;
}

function waitForPort(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => fetch(`http://localhost:${port}/`).then(
      (r) => r.ok ? resolve() : retry(),
      () => retry());
    const retry = () => Date.now() > deadline
      ? reject(new Error(`端口 ${port} 等待超时`))
      : setTimeout(attempt, 150);
    attempt();
  });
}

async function main() {
  // 主服务器（无延迟）：外部已起就复用，否则自起
  let ownMain = null;
  try {
    await fetch(BASE + '/');
  } catch {
    ownMain = spawn(process.execPath, [join(HERE, 'server.cjs'), '--port', '8127'], { stdio: 'ignore' });
    await waitForPort(8127);
  }
  // 竞态专用延迟服务器（450ms 统一延迟，制造确定性的“先来的初始化仍在途中”）
  const latency = spawn(process.execPath,
    [join(HERE, 'server.cjs'), '--port', '8128', '--latency', '450'], { stdio: 'ignore' });
  await waitForPort(8128);

  let code = 0;
  try {
    code = await run();
  } catch (err) {
    console.error(err);
    code = 1;
  } finally {
    latency.kill();
    if (ownMain) ownMain.kill();
  }
  process.exit(code);
}

main();
