/**
 * 真实 Chrome 复现与采集编排（要求 5 的核心证据脚本）。
 *
 * 对 legacy / improved 两份构建执行完全相同的查看操作序列：
 *   1) 打开浊度说明页（冷启动，采集 wq-common 等真实请求）
 *   2) 点说明页 CTA 进入交互检视页（同一 wq-common 第二次引用 -> 缓存）
 *   3) 选默认样本点「开始检视」（legacy 串联链 / improved 预加载+并行）
 *   4) 点「高级比对」（同一核心 chunk 的第二入口 -> 缓存）
 *   5) 选「废弃排污口」再检视（analysis 返回 500，失败状态）
 *
 * 产出：
 *   traces/<build>.json   面板数据源（完整归一化 trace + 触发边 + 关键路径分析）
 *   screenshots/<build>/*.png  真实页面截图
 *   docs/repro-report.md  用实测数字写的定位报告
 *
 * 用法：node tools/repro.mjs [--build all|legacy|improved] [--headed] [--port 8090] [--cdp-port 9333]
 */
import { readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server/server.mjs';
import {
  launchChrome, waitForCdp, listPageTargets, CDPClient, findChrome, sleep
} from './lib/cdp.mjs';
import { TraceRecorder, enrichTrace } from './lib/trace.mjs';
import { SourceMapIndex } from './lib/sourcemap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argValue = (name, def) => {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1]) return argv[i + 1];
  const hit = argv.find((a) => a.startsWith(name + '='));
  return hit ? hit.split('=')[1] : def;
};
const ONLY = argValue('--build', 'all');
const HEADED = argv.includes('--headed');
const PORT = Number(argValue('--port', '8090'));
const CDP_PORT = Number(argValue('--cdp-port', '9333'));
process.env.PORT = String(PORT);
process.env.WQ_CDP_PORT = String(CDP_PORT);

const PERF_DUMP = `(() => ({
  timeOrigin: performance.timeOrigin,
  now: performance.now(),
  ttvr: window.__WQ_TTVR__ ?? null,
  clickT0: window.__WQ_CLICK_T0__ ?? null,
  resultReady: document.querySelector('#result-panel')?.dataset.ready ?? null,
  resultError: document.querySelector('#result-panel')?.dataset.error ?? null,
  compareReady: document.querySelector('#compare-panel')?.dataset.ready ?? null,
  chain: (window.WQ && WQ.chain) ? WQ.chain.log() : [],
  entryRefs: (window.WQ && WQ.entryRefs) ? WQ.entryRefs : [],
  marks: performance.getEntriesByType('mark').map(m => ({ name: m.name, startTime: m.startTime })),
  entries: performance.getEntriesByType('resource').map(e => ({
    name: e.name, startTime: e.startTime, duration: e.duration, initiatorType: e.initiatorType,
    transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, decodedBodySize: e.decodedBodySize,
    requestStart: e.requestStart, responseStart: e.responseStart, responseEnd: e.responseEnd,
    connectStart: e.connectStart, connectEnd: e.connectEnd,
    domainLookupStart: e.domainLookupStart, domainLookupEnd: e.domainLookupEnd,
    secureConnectionStart: e.secureConnectionStart
  }))
}))()`;

async function pollTruthy(cdp, expression, { timeoutMs = 25000, intervalMs = 200, label = '' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeoutMs) {
    try {
      last = await cdp.evaluate(expression);
      if (last) return last;
    } catch (e) { last = 'eval-error: ' + e.message; }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时（${label}），最后状态：${JSON.stringify(last).slice(0, 220)}`);
}

async function loadSourceMaps(build) {
  const maps = new Map();
  const assetsDir = path.join(ROOT, 'builds', build, 'assets');
  let files = [];
  try { files = await readdir(assetsDir); } catch { return maps; }
  for (const f of files) {
    if (!f.endsWith('.js.map')) continue;
    const jsBase = f.replace(/\.map$/, '');
    try {
      maps.set(jsBase, await SourceMapIndex.load(path.join(assetsDir, f)));
    } catch (e) {
      console.warn(`[repro] sourcemap 加载失败 ${f}: ${e.message}`);
    }
  }
  return maps;
}

async function runBuild(build, serverInfo) {
  const base = `http://127.0.0.1:${PORT}`;
  const buildDir = path.join(ROOT, 'builds', build);
  const manifest = JSON.parse(await readFile(path.join(buildDir, 'manifest.json'), 'utf8'));
  const maps = await loadSourceMaps(build);
  const shotDir = path.join(ROOT, 'screenshots', build);
  await mkdir(shotDir, { recursive: true });
  const profileDir = path.join(ROOT, '.runtime', 'profiles', `${build}-${Date.now()}`);
  await mkdir(profileDir, { recursive: true });

  const chromePath = findChrome();
  if (!chromePath) throw new Error('未找到本机 Google Chrome / Chromium，可用 CHROME_BIN 指定');
  console.log(`[repro:${build}] Chrome: ${chromePath}（${HEADED ? '有头' : '无头 new'}，CDP ${CDP_PORT}）`);

  const chrome = launchChrome({
    chromePath, port: CDP_PORT, userDataDir: profileDir,
    headless: !HEADED, urls: ['about:blank']
  });

  let cdp = null;
  let scenarioError = null;
  try {
    const version = await waitForCdp(CDP_PORT, 25000);
    const targets = await listPageTargets(CDP_PORT);
    const target = targets.find((t) => t.url === 'about:blank') || targets[0];
    if (!target) throw new Error('Chrome 已启动但没有 page 目标');
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    const recorder = new TraceRecorder({ build, buildLabel: manifest.label, manifest });
    recorder.setChrome({
      browser: 'Google Chrome',
      version: version.Browser,
      userAgent: version['User-Agent'],
      cdpProtocol: version['Protocol-Version']
    });
    recorder.setServer({ baseUrl: base, port: PORT, delayScale: Number(process.env.WQ_DELAY_SCALE || '1'), cdpPort: CDP_PORT });
    recorder.attach(cdp);

    const shot = async (file) => {
      const rel = `screenshots/${build}/${file}`;
      await cdp.screenshot(path.join(ROOT, rel), { width: 1440, height: 900 });
      return rel;
    };
    const perfDump = () => cdp.evaluate(PERF_DUMP);
    const pushPerf = (step, dump) => step.perfSnapshots.push({ timeOrigin: dump.timeOrigin, entries: dump.entries });
    const refSeen = new Set();
    const entryRefs = [];
    const collectRefs = (dump) => {
      for (const r of dump.entryRefs || []) {
        const k = `${r.entry}|${r.file}|${r.t}`;
        if (!refSeen.has(k)) { refSeen.add(k); entryRefs.push(r); }
      }
    };
    const logStep = (msg) => console.log(`[repro:${build}]   · ${msg}`);

    // ---- 步骤 1：普通说明页（冷） ----
    logStep('步骤 1/7 打开说明页');
    let step = recorder.startStep('explain-open', '打开浊度说明页（冷启动）', { kind: 'navigation', anchorKind: 'navigation' });
    const loadPromise = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', () => { off(); resolve(); });
    });
    await cdp.send('Page.navigate', { url: `${base}/${build}/explain/turbidity.html` });
    await Promise.race([loadPromise, sleep(15000)]);
    await pollTruthy(cdp, `!!document.querySelector('.wq-article')`, { label: '说明页正文' });
    await sleep(500);
    step.screenshot = await shot(`01-explain-${build}.png`);
    const p1 = await perfDump();
    collectRefs(p1); pushPerf(step, p1); step.chain = p1.chain;

    // ---- 步骤 2：CTA 进入交互检视页 ----
    logStep('步骤 2/7 经 CTA 进入检视页');
    step = recorder.startStep('inspect-open', 'CTA 进入检视页 · 首屏资源加载（共享脚本跨页缓存）', { kind: 'navigation', anchorKind: 'navigation' });
    await cdp.evaluate(`document.querySelector('a[data-entry="explain-cta-inspect"]').click()`).catch(() => {
      /* 导航会销毁执行上下文，evaluate 可能抛错，属正常 */
    });
    await pollTruthy(cdp, `!!document.querySelector('#btn-analyze') && !!(window.WQ && window.WQ.chain)`, { label: '检视页就绪' });
    await sleep(500);
    await recorder.waitFor(
      (reqs) => reqs.filter((o) => o.stepId === 'inspect-open').every((o) => ['done', 'http-error', 'failed'].includes(o.state)) &&
        reqs.some((o) => o.stepId === 'inspect-open' && o.role === 'inspectAppJs' && o.state === 'done'),
      { timeoutMs: 15000 }
    );
    // improved 的 preload core / 预链接 css 是慢请求，等它们落地，保证点击时确实已完成
    await recorder.waitFor(
      (reqs) => {
        const pre = reqs.filter((o) => o.stepId === 'inspect-open' && (o.role === 'coreChunk' || o.role === 'panelCss'));
        return pre.length >= (build === 'improved' ? 2 : 0) && pre.every((o) => ['done', 'http-error', 'failed'].includes(o.state));
      },
      { timeoutMs: 15000 }
    );
    await sleep(300);
    step.screenshot = await shot(`02-inspect-loaded-${build}.png`);
    const p2 = await perfDump();
    collectRefs(p2); pushPerf(step, p2); step.chain = p2.chain;

    // ---- 步骤 3：开始检视（主链路） ----
    logStep('步骤 3/7 点击开始检视，等待首屏结果（慢链约 3.7s）');
    step = recorder.startStep('analyze', '点击「开始检视」（主依赖链）', { kind: 'action', anchorKind: 'click', clickPerfMs: 0 });
    const click1 = await cdp.evaluate(`(() => {
      const el = document.querySelector('#btn-analyze'); if (!el) throw new Error('no analyze btn');
      el.click(); return { t0: window.__WQ_CLICK_T0__ || null };
    })()`);
    step.anchorPerfMs = click1 && click1.t0 ? click1.t0 : 0;
    await pollTruthy(cdp, `document.querySelector('#result-panel') && document.querySelector('#result-panel').dataset.ready === '1'`, {
      timeoutMs: 28000, label: '主检视首个可见结果'
    });
    await sleep(700);
    const p3 = await perfDump();
    collectRefs(p3);
    step.result = { status: 'ok', ttvrMs: p3.ttvr, clickT0: p3.clickT0,
      firstVisibleMarks: p3.marks.filter((m) => m.name.includes('first-visible')) };
    step.chain = p3.chain; pushPerf(step, p3);
    step.screenshot = await shot(`03-result-${build}.png`);

    // ---- 步骤 4：高级比对（同一 chunk 第二入口） ----
    logStep('步骤 4/7 点击高级比对（第二入口）');
    step = recorder.startStep('compare', '点击「高级比对」（同一核心脚本的第二个引用入口）', { kind: 'action', anchorKind: 'click', clickPerfMs: 0 });
    const click2 = await cdp.evaluate(`(() => {
      const el = document.querySelector('#btn-compare'); if (!el) throw new Error('no compare btn');
      el.click(); return { t0: window.__WQ_CLICK_T0__ || null };
    })()`);
    step.anchorPerfMs = click2 && click2.t0 ? click2.t0 : 0;
    await pollTruthy(cdp, `document.querySelector('#compare-panel') && document.querySelector('#compare-panel').dataset.ready === '1'`, {
      timeoutMs: 22000, label: '比对结果'
    });
    await sleep(600);
    const p4 = await perfDump();
    collectRefs(p4);
    step.result = { status: 'ok' }; step.chain = p4.chain; pushPerf(step, p4);
    step.screenshot = await shot(`04-compare-${build}.png`);

    // ---- 步骤 5：故障样本 ----
    logStep('步骤 5/7 故障样本（500）');
    step = recorder.startStep('failure', '选择「废弃排污口」并检视（接口 500）', { kind: 'action', anchorKind: 'click', clickPerfMs: 0 });
    await cdp.evaluate(`document.querySelector('.wq-sample-chip[data-sample="broken"]').click()`);
    await sleep(200);
    const click3 = await cdp.evaluate(`(() => {
      const el = document.querySelector('#btn-analyze'); if (!el) throw new Error('no analyze btn');
      el.click(); return { t0: window.__WQ_CLICK_T0__ || null };
    })()`);
    step.anchorPerfMs = click3 && click3.t0 ? click3.t0 : 0;
    await pollTruthy(cdp, `document.querySelector('#result-panel') && document.querySelector('#result-panel').dataset.error === '1'`, {
      timeoutMs: 22000, label: '故障错误卡片'
    });
    await sleep(500);
    const p5 = await perfDump();
    collectRefs(p5);
    step.result = { status: 'error', ttvrMs: p5.ttvr }; step.chain = p5.chain; pushPerf(step, p5);
    step.screenshot = await shot(`05-failure-${build}.png`);

    // ---- 步骤 6/7：重新打开检视页并再次检视 ----
    // 同文档内重复注入同一经典脚本会被浏览器脚本缓存整体复用（不产生新 CDP 请求）；
    // 跨文档重开后，哈希 chunk / CSS 已带 immutable 缓存，再次点击会产生“缓存请求”实例，
    // 与首次真实网络请求形成可分列的一对。
    logStep('步骤 6/7 重新打开检视页（跨文档，验证缓存请求）');
    step = recorder.startStep('reopen-nav', '重新打开检视页（新文档，哈希资源走缓存）', { kind: 'navigation', anchorKind: 'navigation' });
    const loadPromise2 = new Promise((resolve) => {
      const off = cdp.on('Page.loadEventFired', () => { off(); resolve(); });
    });
    await cdp.send('Page.navigate', { url: `${base}/${build}/inspect/index.html?indicator=turbidity&sample=qinghe-01&revisit=1` });
    await Promise.race([loadPromise2, sleep(15000)]);
    await pollTruthy(cdp, `!!document.querySelector('#btn-analyze') && !!(window.WQ && window.WQ.chain)`, { label: '重开检视页就绪' });
    await sleep(600);
    await recorder.waitFor(
      (reqs) => reqs.filter((o) => o.stepId === 'reopen-nav').every((o) => ['done', 'http-error', 'failed'].includes(o.state)),
      { timeoutMs: 12000 }
    );
    await sleep(300);
    step.screenshot = await shot(`06-reopen-${build}.png`);
    const p6 = await perfDump();
    collectRefs(p6); pushPerf(step, p6); step.chain = p6.chain;

    logStep('步骤 7/7 重开后再次点击开始检视（核心 chunk 走缓存，数据仍为真实慢请求）');
    step = recorder.startStep('reopen-analyze', '重开后点击「开始检视」（同一 chunk 的缓存引用）', { kind: 'action', anchorKind: 'click', clickPerfMs: 0 });
    const click4 = await cdp.evaluate(`(() => {
      const el = document.querySelector('#btn-analyze'); if (!el) throw new Error('no analyze btn');
      el.click(); return { t0: window.__WQ_CLICK_T0__ || null };
    })()`);
    step.anchorPerfMs = click4 && click4.t0 ? click4.t0 : 0;
    await pollTruthy(cdp, `document.querySelector('#result-panel') && document.querySelector('#result-panel').dataset.ready === '1'`, {
      timeoutMs: 22000, label: '重开后检视结果'
    });
    await sleep(700);
    const p7 = await perfDump();
    collectRefs(p7);
    step.result = { status: 'ok', ttvrMs: p7.ttvr }; step.chain = p7.chain; pushPerf(step, p7);
    step.screenshot = await shot(`07-reopen-result-${build}.png`);

    cdp.close();
    cdp = null;

    const trace = recorder.export();
    trace.entryRefs = entryRefs;
    await enrichTrace(trace, { maps });

    // 先落盘，便于断言失败时检查真实采集结果
    await mkdir(path.join(ROOT, 'traces'), { recursive: true });
    await writeFile(path.join(ROOT, 'traces', `${build}.json`), JSON.stringify(trace, null, 2));
    console.log(`[repro:${build}] 请求清单（${trace.requests.length}）：`);
    for (const o of trace.requests) {
      console.log(`    [${(o.stepId || '-').padEnd(12)}] ${String(o.resourceType).padEnd(10)} ${String(o.role || '-').padEnd(13)} ${o.state.padEnd(10)} ${isCachedOcc(o) ? 'cache' : 'network'}  ${o.name}`);
    }

    // ---- 自检断言：关键事实必须由真实采集支撑（两版编排不同，断言按变体区分） ----
    const reqs = trace.requests;
    const findRole = (role, stepId) => reqs.find((o) => o.role === role && (!stepId || o.stepId === stepId));
    const assert = (cond, msg) => { if (!cond) throw new Error(`[repro:${build}] 自检失败：${msg}`); };
    assert(findRole('analysisApi', 'analyze'), 'analyze 步骤缺少 analysis 请求');
    assert(findRole('analysisApi', 'failure') && findRole('analysisApi', 'failure').state === 'http-error', 'failure 步骤缺少 500 analysis');
    assert(trace.edges.length >= 4, `触发边数量过少（${trace.edges.length}）`);
    assert(trace.analysis && trace.analysis.ttvrMs > 1000, 'TTVR 异常偏小，慢请求可能未生效');
    if (build === 'legacy') {
      // 串联构建：点击步骤内必须是 chunk → css → data 三个真实请求首尾相接
      assert(findRole('coreChunk', 'analyze') && findRole('coreChunk', 'analyze').state === 'done', 'legacy analyze 缺少核心 chunk 请求');
      assert(findRole('panelCss', 'analyze') && findRole('panelCss', 'analyze').state === 'done', 'legacy analyze 缺少面板 CSS 串联请求');
      const a = trace.analysis;
      assert(a.path.length >= 3, `legacy 关键路径应含 3 个串行请求，实际 ${a.path.length}`);
      const gaps = a.path.slice(1).map((n) => n.gapBeforeMs);
      assert(gaps.every((g) => g < 200), `legacy 串联间隙应都很小，实际 ${gaps.join(',')}`);
    } else {
      // 改进产物：核心 chunk 与面板 CSS 在 inspect-open 阶段经 preload/直链真实下载并完成；
      // 点击步骤的关键路径上只剩数据请求（点击注入的 chunk 被 preload/内存复用，不再产生新 chunk 请求）
      const preCore = reqs.find((o) => o.role === 'coreChunk' && o.stepId === 'inspect-open');
      const preCss = reqs.find((o) => o.role === 'panelCss' && o.stepId === 'inspect-open');
      assert(preCore && preCore.state === 'done' && !isCachedOcc(preCore), 'improved inspect-open 的 preload core 应为完成的真实网络请求');
      assert(preCss && preCss.state === 'done', 'improved inspect-open 缺少直链面板 CSS');
      const a = trace.analysis;
      assert(a.path.length === 1 && a.path[0].role === 'analysisApi', `improved 点击轴关键路径应只剩数据请求，实际 ${a.path.map((n) => n.role).join(',')}`);
      assert(a.preloaded.length === 2 && a.preloaded.every((p) => p.completedBeforeClick), 'improved preload 资源应在点击前完成');
    }
    // 缓存故事：wq-common 跨页第二次引用 + 核心 chunk 在重开文档中的缓存引用
    const commonReqs = reqs.filter((o) => o.role === 'wqCommonJs');
    assert(commonReqs.length >= 2, `wq-common 跨页引用应至少 2 次，实际 ${commonReqs.length}`);
    assert(commonReqs.some((o) => o.cache || o.cacheInferred), 'wq-common 第二次引用应为缓存');
    const coreReqs = reqs.filter((o) => o.role === 'coreChunk');
    assert(coreReqs.length >= 2, `核心 chunk 应被多个入口/文档引用至少 2 次，实际 ${coreReqs.length}`);
    assert(coreReqs.some((o) => o.cache || o.cacheInferred), '核心 chunk 重开引用应有缓存命中');
    assert((trace.entryRefs || []).length >= 3, `代码引用入口台账应记录主入口/比对入口等多次引用，实际 ${(trace.entryRefs || []).length}`);

    console.log(`[repro:${build}] trace 已写出：${trace.requests.length} 个请求，${trace.edges.length} 条触发边，TTVR=${trace.analysis.ttvrMs}ms`);
    return trace;
  } catch (e) {
    scenarioError = e;
    console.error(`[repro:${build}] 采集流程出错：`, e && e.stack ? e.stack : e);
    throw e;
  } finally {
    if (cdp) try { cdp.close(); } catch { /* ignore */ }
    try { chrome.kill('SIGTERM'); } catch { /* ignore */ }
    await Promise.race([
      new Promise((resolve) => chrome.once('exit', resolve)),
      sleep(4000)
    ]);
    try { chrome.kill('SIGKILL'); } catch { /* ignore */ }
    await sleep(300);
    for (let i = 0; i < 3; i++) {
      try { await rm(profileDir, { recursive: true, force: true }); break; }
      catch { await sleep(600); }
    }
  }
}

function fmtMs(v) { return v == null ? '—' : Math.round(v) + 'ms'; }
const isCachedOcc = (o) => !!(o.cache || o.cacheInferred);

function buildReport(traces, chromeVersion) {
  const lines = [];
  lines.push('# 资源请求详情面板 · 真实 Chrome 复现报告');
  lines.push('');
  lines.push(`- 采集时间：${new Date().toISOString()}`);
  lines.push(`- 浏览器：${(chromeVersion && chromeVersion.version) || 'Google Chrome'}（真实本机 Chrome，CDP 真实事件，非模拟数据）`);
  lines.push(`- 本地服务：http://127.0.0.1:${PORT}，慢请求延迟配置见 \`server/delay-config.json\`（缩放 ×${Number(process.env.WQ_DELAY_SCALE || '1')}）`);
  lines.push('- 复现命令：`node tools/repro.mjs`（重新生成 `traces/*.json` 与 `screenshots/`）');
  lines.push('');
  lines.push('## 结论：首个可见结果之前的等待落在哪些真实请求上');
  lines.push('');
  for (const t of traces) {
    const a = t.analysis;
    lines.push(`### ${t.build === 'legacy' ? '串联等待构建 legacy' : '改进产物 improved'}（${t.buildLabel}）`);
    lines.push('');
    lines.push(`页面点击到首个可见结果（双 rAF 打点 \`first-visible-result\`）：**${fmtMs(a.ttvrMs)}**。`);
    lines.push('');
    lines.push('点击轴上的关键路径（时间均来自 PerformanceResourceTiming / CDP 实测）：');
    lines.push('');
    lines.push('| 顺序 | 真实请求 | 角色 | 开始(相对点击) | 耗时 | 与上一段间隙 | 状态/取缓存 |');
    lines.push('| --- | --- | --- | ---: | ---: | ---: | --- |');
    a.path.forEach((n, i) => {
      const cache = n.cache ? `缓存(${n.cache.type || 'rt'})` : '实际网络';
      lines.push(`| ${i + 1} | \`${n.name}\` | ${n.role} | ${fmtMs(n.interval.start)} | ${fmtMs(n.durationMs)} | ${fmtMs(n.gapBeforeMs)} | ${n.state} · ${cache}${n.status ? ' · HTTP ' + n.status : ''} |`);
    });
    lines.push('');
    if (a.preloaded && a.preloaded.length) {
      lines.push('页面加载阶段提前完成、点击时已不在关键路径上的资源：');
      lines.push('');
      for (const p of a.preloaded) {
        lines.push(`- \`${p.name}\`（${p.role}）：导航轴 ${fmtMs(p.navInterval.start)}–${fmtMs(p.navInterval.end)}，耗时 ${fmtMs(p.navInterval.dur)}，点击前完成=${p.completedBeforeClick ? '是' : '否'}，${p.cache ? '缓存' : '实际网络'}`);
      }
      lines.push('');
    }
    lines.push(`- 关键请求耗时合计：**${fmtMs(a.chainBusyMs)}**；渲染/绘制约 ${fmtMs(a.renderOverheadMs)}。`);
    lines.push(`- 模式判定：\`${a.serialPattern}\`。`);
    lines.push(`- 浏览器触发边（CDP initiator + sourcemap 映射）共 ${t.edges.length} 条；请求总数 ${t.summary.total}（实际网络 ${t.summary.network} / 缓存 ${t.summary.cache} / 失败或错误 ${t.summary.errors}）。`);
    if (a.failure) lines.push(`- 失败链路：\`${a.failure.name}\` → HTTP ${a.failure.status}（${a.failure.state}），面板中红色失败态展示。`);
    lines.push('');
    lines.push('> 定位结论：' + a.conclusion);
    lines.push('');
    // 同一脚本的多个关联入口 + 实际请求/缓存分列
    lines.push('同一脚本的多个引用入口（实际请求与取缓存分列）：');
    lines.push('');
    lines.push('| 脚本 | 出现步骤（关联入口） | 本次交付 | 耗时 | 传输字节(transferSize) | 状态 |');
    lines.push('| --- | --- | --- | ---: | ---: | --- |');
    for (const role of ['coreChunk', 'wqCommonJs']) {
      const occs = t.requests.filter((o) => o.role === role);
      for (const o of occs) {
        const step = t.steps.find((s) => s.id === o.stepId);
        const cached = !!(o.cache || o.cacheInferred);
        const delivery = cached ? '取缓存' : '实际请求';
        const bytes = o.rt ? o.rt.transferSize : (o.finished ? o.finished.encodedDataLength : null);
        lines.push(`| \`${o.name}\` | ${step ? step.label : o.stepId} | ${delivery} | ${fmtMs(o.timeline && o.timeline.durMs)} | ${bytes == null ? '—' : bytes} | ${o.state}${o.response && o.response.status ? ' / HTTP ' + o.response.status : ''} |`);
      }
    }
    lines.push('');
    lines.push('注：同一文档内「高级比对」按钮对核心 chunk 的第二次注入被浏览器脚本缓存整体复用（页面 chain 有 `script-inject:load[compare-secondary]` 与二次 `core:executed`，但 CDP 不产生新请求条目）；跨文档重开后的引用在上方表中以「取缓存」单列。');
    lines.push('');
    lines.push(`截图证据：`);
    for (const s of ['01-explain', '02-inspect-loaded', '03-result', '04-compare', '05-failure', '06-reopen', '07-reopen-result']) {
      const rel = `../screenshots/${t.build}/${s}-${t.build}.png`;
      lines.push(`- ${s}：![${s}](${rel})`);
    }
    lines.push('');
  }
  lines.push('## 两版相同的查看操作');
  lines.push('');
  lines.push('面板 `/panel/` 顶部切换 legacy / improved 后，均可使用：依赖树、瀑布时间线、节点详情（触发栈/时序/缓存）、同一脚本多入口回查、等待定位、失败态查看。两份 trace 的步骤序列与操作完全一致。');
  lines.push('');
  return lines.join('\n');
}

async function main() {
  await mkdir(path.join(ROOT, 'traces'), { recursive: true });
  const server = createServer();
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  console.log(`[repro] 本地服务已启动 http://127.0.0.1:${PORT}`);

  const builds = ONLY === 'all' ? ['legacy', 'improved'] : [ONLY];
  const traces = [];
  let chromeVersion = null;
  try {
    for (const build of builds) {
      const t = await runBuild(build, { port: PORT });
      traces.push(t);
      if (!chromeVersion) chromeVersion = t.chrome;
    }
    const report = buildReport(traces, chromeVersion);
    await mkdir(path.join(ROOT, 'docs'), { recursive: true });
    await writeFile(path.join(ROOT, 'docs', 'repro-report.md'), report, 'utf8');
    await writeFile(path.join(ROOT, 'traces', 'summary.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      chrome: chromeVersion,
      builds: traces.map((t) => ({
        build: t.build,
        summary: t.summary,
        analysis: {
          ttvrMs: t.analysis.ttvrMs,
          serialPattern: t.analysis.serialPattern,
          path: t.analysis.path.map((n) => ({ name: n.name, role: n.role, durationMs: n.durationMs, cache: !!n.cache })),
          preloaded: t.analysis.preloaded.map((p) => ({ name: p.name, role: p.role, durMs: p.navInterval.dur, cache: !!p.cache })),
          failure: t.analysis.failure
        }
      }))
    }, null, 2));
    console.log('[repro] 报告已写出 docs/repro-report.md，摘要 traces/summary.json');
    console.log('[repro] 完成。打开面板：http://127.0.0.1:' + PORT + '/panel/ （或 npm start 后访问）');
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error('[repro] 失败：', err);
  process.exit(1);
});
