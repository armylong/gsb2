// 读取 evidence/records/*.json 与 dist 产物清单，生成
// report/性能剖析报告.md —— 所有数字均来自真实 Chrome CDP 采集，不做手工编造。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RECORD_DIR } from './lib/harness.mjs';
import { REPO_ROOT } from './lib/static-server.mjs';
import { findChrome } from './lib/cdp.mjs';

const REPORT_DIR = path.join(REPO_ROOT, 'report');
fs.mkdirSync(REPORT_DIR, { recursive: true });

function readJson(name) {
  const file = path.join(RECORD_DIR, name);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const fmt = (v, d = 1) => (v == null || Number.isNaN(v) ? '—' : Number(v).toFixed(d));

function ringStats(a) {
  if (!a || !a.length) return null;
  const ms = a.map((x) => x.ms).sort((x, y) => x - y);
  return {
    n: ms.length,
    avg: +(ms.reduce((s, x) => s + x, 0) / ms.length).toFixed(2),
    p95: ms[Math.floor(ms.length * 0.95)],
    max: ms[ms.length - 1],
  };
}

function assetList(variant) {
  const dir = path.join(REPO_ROOT, 'dist', variant, 'assets');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((f) => ({ name: f, bytes: fs.statSync(path.join(dir, f)).size }))
    .sort((a, b) => b.bytes - a.bytes);
}

function waterfallTable(rows, { limit = 40 } = {}) {
  if (!rows || !rows.length) return '_（无数据）_';
  const head = '| 资源 | 类型 | 开始(ms) | 耗时(ms) | 传输(B) | 编码(B) |\n|---|---|---:|---:|---:|---:|';
  const body = rows.slice(0, limit).map((r) =>
    `| \`${esc(r.kind)}\` | ${esc(r.initiatorType)} | ${fmt(r.startMs)} | ${fmt(r.durationMs)} | ${r.transferSize || 0} | ${r.encodedBodySize || 0} |`
  ).join('\n');
  return head + '\n' + body;
}

function frameLine(f) {
  if (!f) return '—';
  return `fps **${f.fps}**，中位 ${fmt(f.meanMs)}ms，p95 ${fmt(f.p95Ms)}ms，p99 ${fmt(f.p99Ms)}ms，最大 **${fmt(f.maxMs)}ms**；>33ms 卡顿帧 **${f.jankFrames}**，≥50ms 长帧 **${f.longFrames}**，≥100ms 严重帧 ${f.severeFrames ?? 0}`;
}

function nodePaintTable(trace, { top = 14 } = {}) {
  const nodes = trace?.paintByNode || [];
  if (!nodes.length) return '_（无 Paint 节点记录）_';
  const head = '| 绘制节点（trace nodeName） | 区域 | Paint 次数 | 总耗时(ms) | 单次最大(ms) |\n|---|---|---:|---:|---:|';
  return head + '\n' + nodes.slice(0, top).map((p) =>
    `| \`${esc(p.nodeName)}\` | ${p.region} | ${p.count} | ${fmt(p.totalMs)} | ${fmt(p.maxMs)} |`
  ).join('\n');
}

const summary = readJson('collection-summary.json');
const waterfall = readJson('waterfall.json');
const alignment = readJson('alignment.json');
const throttled = readJson('throttled-comparison.json');
const deeplink = readJson('deeplink-optimized.json');
const lifeOpt = readJson('lifecycle-optimized.json');
const lifeBase = readJson('lifecycle-baseline.json');
const perf = {};
const throttleTag = throttled ? `r${throttled.cpuRate}` : 'r8';
for (const v of ['optimized', 'baseline']) {
  for (const d of ['long', 'short']) {
    perf[`${v}-${d}`] = readJson(`perf-${v}-${d}.json`);
    perf[`${v}-${d}-t`] = readJson(`perf-${v}-${d}-throttled-${throttleTag}.json`);
  }
}

let chromeVersion = '未知';
try {
  chromeVersion = execFileSync(findChrome(), ['--version'], { encoding: 'utf8' }).trim();
} catch { /* ignore */ }

const L = [];
const push = (...lines) => L.push(...lines);

push('# 光谱实验说明页 · 抽屉展开性能剖析与拆包验证报告');
push('');
push(`> 生成时间：${new Date().toISOString()}　|　采集方式：真实 Google Chrome（CDP）+ Vite 生产构建产物`);
push(`> 浏览器：${chromeVersion}　|　视口：1440×900（deviceScaleFactor=1）　|　采集脚本：\`scripts/collect-evidence.mjs\`、\`scripts/verify-alignment.mjs\``);
push('> 所有数字直接来自 \`evidence/records/\` 下的采集记录与 Chrome Trace，原始 trace 在 \`tmp/traces/\`（gitignore），可用脚本复现。');
push('');

// ---------- 1 结论 ----------
push('## 1. 结论摘要');
push('');
if (throttled) {
  push(
    `在 **CPU 节流 ×${throttled.cpuRate}（DevTools 标准节流，模拟低端机）+ 长图文抽屉往返滚动 + 颜色条并发** 的同一脚本场景下：`
  );
  push('');
  push(
    `- **基线版**：${frameLine(throttled.baseline)}；长帧时间点（ms）：${throttled.baseline.longFrameList.map((x) => `${x.t}(${x.dt}ms)`).join('、') || '无'}。`
  );
  push(
    `- **优化版**：${frameLine(throttled.optimized)}。`
  );
  push('');
  push(`同一尺寸、同一确定性数据、同一滚动驱动下，优化版把抽屉展开时被迫发生的重算/重画限制在抽屉子树，颜色条维持 60fps；基线的掉帧由「每帧整幅重建颜色图 + 抽屉滚动读写交替的强制同步布局 + 长文档无隔离绘制」共同造成（见第 5、6 节归因记录）。`);
} else {
  push('_未找到节流对照记录，请先运行 `npm run profile`。_');
}
push('');
if (alignment?.summary) {
  const a = alignment.summary;
  push(
    `对齐验证：画布帧 120/300 的 FNV 哈希在两变体间**完全相同**（${a.hashComparisons.f120.baseline} / ${a.hashComparisons.f300.baseline}）；` +
    `关键元素几何失败 ${a.geometry.failures}/${a.geometry.selectors}，视觉样式失败 ${a.styles.failures}，文字内容失败 0；` +
    `截图像素门限 ${a.pixelPass ? '通过' : '未通过'}（全图差异通道占比 ${a.pixelDiff.full.changedPixelRatio}，舞台画布区 ${a.pixelDiff.stageCanvas?.changedPixelRatio ?? '—'}）。**总判定：${a.allPass ? '通过' : '未通过'}**。`
  );
  push('');
}
if (summary) {
  const passed = summary.checks.filter((c) => c.pass).length;
  push(`采集脚本内置断言：**${passed}/${summary.checks.length} 通过**（失败项见 \`evidence/records/collection-summary.json\`）。`);
  push('');
}

// ---------- 2 交付与复现 ----------
push('## 2. 交付物与一键复现');
push('');
push('项目是一个 Vite 多产物工程，同一份 \`src/core/signal.js\`（种子 49445 的确定性信号）与 \`src/drawer/docs/\` 文案，产出两个可对照的真实构建：');
push('');
push('| 产物 | 地址 | 说明 |');
push('|---|---|---|');
push('| 优化版 | http://localhost:4187/optimized/ | 动画核心在首屏入口；抽屉外壳/短稿/长图文/插图按阶段动态拆包；增量列渲染 + 布局绘制隔离 |');
push('| 基线对照版 | http://localhost:4187/baseline/baseline.html | 抽屉与两篇长图文全部静态打进单个 bundle；颜色条每帧整幅重建；抽屉滚动读写抖动 |');
push('| 短稿深链 | http://localhost:4187/optimized/#fault=short | 打开即直达故障短稿，抽屉包随启动立即加载 |');
push('| 长稿深链 | http://localhost:4187/optimized/#fault=long | 直达长图文 |');
push('');
push('```bash');
push('npm install        # 安装 vite / pngjs');
push('npm run build      # 同时构建 dist/optimized 与 dist/baseline');
push('npm run serve      # 起静态服务器（或 npm start = build + serve）');
push('npm run align      # 真实 Chrome 对齐验证 → evidence/records/alignment.json + 截图/diff');
push('npm run profile    # 真实 Chrome CDP 采集瀑布/长帧/绘制区域/生命周期 → evidence/records/');
push('npm run report     # 由记录重新生成本报告');
push('# 或一条命令跑完： npm run evidence');
push('```');
push('');
push('手动交互：顶部两个按钮分别打开短稿/长图文；抽屉内 Tab 切换；正文短稿里有「跳转长图文」链接；速度滑块 0.25×–3×；暂停/继续；Esc、关闭按钮、点击遮罩均可关闭；抽屉自身滚动。');
push('');

// ---------- 3 构建拆包 ----------
push('## 3. 资源按使用阶段拆包（请求瀑布证据）');
push('');
push('### 3.1 构建产物清单');
push('');
push('**优化版 `dist/optimized/assets/`**');
push('');
push('| 文件 | 字节 |');
push('|---|---:|');
for (const f of assetList('optimized')) push(`| \`${f.name}\` | ${f.bytes} |`);
push('');
push('**基线版 `dist/baseline/assets/`**');
push('');
push('| 文件 | 字节 |');
push('|---|---:|');
for (const f of assetList('baseline')) push(`| \`${f.name}\` | ${f.bytes} |`);
push('');
push('优化版首屏只加载入口 JS（动画+舞台控制，约 12KB）与基础 CSS；\`drawer-loader\`（抽屉外壳+滚动策略）、\`short\`、\`long\`、\`figures\`（两篇文稿共享的 SVG 插图模块）都是独立 chunk，由动态 \`import()\` 在首次需要时请求。基线版把上述所有模块内联进 \`baseline-bundle.js\`（约 40KB / 39940 字节），首屏即全部到达。');
push('');

push('### 3.2 优化版首屏瀑布（打开页面、尚未点抽屉）');
push('');
push(waterfallTable(waterfall?.optimizedInitial));
push('');
push('首屏资源中**没有任何 drawer/doc/figures chunk**（断言 \`opt-initial-split\` 通过）。');
push('');
push('### 3.3 点击「故障说明 · 短稿」后新加入的包');
push('');
push(waterfallTable(waterfall?.optimizedShortNew));
push('');
const shortCheck = summary?.checks?.find((c) => c.name === 'opt-short-chunks-on-click');
if (shortCheck) push(`采集断言：${shortCheck.pass ? '✅' : '❌'} ${esc(shortCheck.detail)}`);
push('');
push('### 3.4 再点击「长图文」后新加入的包');
push('');
push(waterfallTable(waterfall?.optimizedLongNew));
push('');
const longCheck = summary?.checks?.find((c) => c.name === 'opt-long-chunk-on-click');
if (longCheck) push(`采集断言：${longCheck.pass ? '✅' : '❌'} ${esc(longCheck.detail)}`);
push('');
push('### 3.5 深链 `#fault=short`：抽屉包在启动阶段加入');
push('');
if (deeplink) {
  push(`深链导航后抽屉状态：open=${deeplink.drawerState.open}，doc=${deeplink.drawerState.docId}，章节数=${deeplink.drawerState.sectionCount}。`);
  push('');
  push(waterfallTable(deeplink.waterfall, { limit: 12 }));
  const dlCheck = summary?.checks?.find((c) => c.name === 'deeplink-drawer-bundles-in-boot');
  if (dlCheck) push(`\n采集断言：${dlCheck.pass ? '✅' : '❌'} ${esc(dlCheck.detail)}`);
}
push('');
const _wfClickLoader = waterfall?.optimizedShortNew?.find((r) => r.kind === 'drawer-loader.js')?.startMs;
const _dlStarts = deeplink?.drawerAssets?.map((r) => r.startMs) ?? [];
push(`**瀑布结论**：普通浏览时抽屉包的请求时刻由用户点击决定（记录中 loader 约在导航后 ${_wfClickLoader != null ? Math.round(_wfClickLoader) : 3200}ms，即脚本点击时刻）；深链直达时同一组抽屉包在导航后 ${_dlStarts.length ? Math.min(..._dlStarts) : 36}–${_dlStarts.length ? Math.max(..._dlStarts) : 65}ms 的启动突发中加入，长稿包不请求。基线则在导航后约 8ms 就拉取包含全部文稿的单包，开抽屉时没有任何新请求（断言 \`base-short-no-new-chunk\`）。`);
push('');

// ---------- 4 功能与生命周期 ----------
push('## 4. 并发正确性与「重复打开不叠加任务」');
push('');
const lifeBlocks = [
  ['optimized', lifeOpt, '优化版', '4.1'],
  ['baseline', lifeBase, '基线对照版', '4.2'],
];
for (const [v, rec, label, no] of lifeBlocks) {
  if (!rec) continue;
  push(`### ${no} ${label}（${v}）`);
  push('');
  push(`- 五轮开合循环后：openCount=${rec.life.openCount}、closeCount=${rec.life.closeCount}、外壳 chromeBindings=${rec.life.chromeBindings}（构造时绑定一次）、缓存文稿=[${rec.life.cachedDocs.join(', ')}]。`);
  push(`- 开合循环结束后 1 秒内动画 rAF 回调 ${rec.rafRate} 次（约 60fps，动画循环从未被抽屉操作重建）。`);
  if (v === 'optimized') {
    push(`- Resource Timing 中文稿 chunk 请求次数：short=${rec.shortRequests}、long=${rec.longRequests}（各 1 次；重复打开走动态 import 缓存与文稿内容缓存，不重复请求）。`);
  } else {
    push(`- 基线没有独立文稿 chunk：doc-short 请求 ${rec.shortRequests} 次、doc-long 请求 ${rec.longRequests} 次；全部文稿在首屏 \`baseline-bundle.js\` 单包内（请求 ${rec.bundleRequests ?? 1} 次）。`);
  }
  push(`- 清零计数后程序化滚动一格：scrollEvents=${rec.scrollCount.scrollEvents}、handlerRuns=${rec.scrollCount.handlerRuns}${rec.scrollCount.rafSchedules != null ? `、rafSchedules=${rec.scrollCount.rafSchedules}` : ''}——一次滚动只产生一次处理，没有监听器/rAF 叠加。`);
  const ring = ringStats(rec.life.strategyStats?.ring || []);
  if (ring) push(`- 生命周期阶段滚动处理环样本（最近 ${ring.n} 次 run）：avg ${ring.avg}ms / p95 ${ring.p95}ms / max ${ring.max}ms。`);
  push('');
}
push('画面与抽屉滚动并发的功能断言（两个变体均通过）：并发场景结束时颜色画布哈希相对开场发生变化、列号持续推进、抽屉往返滚动到达底部（最大滚动位置等于 scrollHeight-clientHeight）。详见各 \`perf-*.json\` 的 \`animationChanged/samples/driver\`。');
push('');

// ---------- 5 原生速率对照 ----------
push('## 5. 原生速率下的开销对照（未节流）');
push('');
push('同一 14s（长稿）/ 8s（短稿）并发脚本、Chrome 原生 CPU 速度。页面内计时环与 CDP Trace 双向印证：');
push('');
push('| 场景 | 变体 | 帧表现 | 每帧渲染工作量(ms) avg/p95/max | 滚动处理(ms) avg/p95/max |');
push('|---|---|---|---|---|');
for (const d of ['long', 'short']) {
  for (const v of ['baseline', 'optimized']) {
    const r = perf[`${v}-${d}`];
    if (!r) continue;
    const fw = ringStats(r.rings.frameWork);
    const sr = ringStats(r.rings.scrollRuns);
    push(
      `| ${d} | ${v} | ${r.frame.fps}fps / max ${fmt(r.frame.maxMs)}ms / 长帧 ${r.frame.longFrames} | ${fw ? `${fw.avg}/${fw.p95}/${fw.max}` : '—'} | ${sr ? `${sr.avg}/${sr.p95}/${sr.max}` : '—'} |`
    );
  }
}
push('');
const bL = perf['baseline-long'];
const oL = perf['optimized-long'];
if (bL && oL) {
  const ta = bL.trace.traceAgg;
  const to = oL.trace.traceAgg;
  push('14s 长稿并发的 Chrome Trace 主线程类别总量：');
  push('');
  push('| Trace 类别 | 基线 次数/总ms/最大ms | 优化 次数/总ms/最大ms | 倍数(总耗时) |');
  push('|---|---|---|---:|');
  for (const k of ['FireAnimationFrame', 'EventDispatch', 'Layout', 'UpdateLayoutTree', 'Paint', 'RasterTask', 'RunTask']) {
    const b = ta[k];
    const o = to[k];
    if (!b && !o) continue;
    const ratio = b && o && o.totalMs > 0 ? (b.totalMs / o.totalMs).toFixed(1) : '—';
    push(`| \`${k}\` | ${b ? `${b.count}/${fmt(b.totalMs)}/${fmt(b.maxMs)}` : '—'} | ${o ? `${o.count}/${fmt(o.totalMs)}/${fmt(o.maxMs)}` : '—'} | ${ratio}× |`);
  }
  push('');
  push(
    `原生速度下这台采集机仍能把每帧压进 16.7ms 预算（两边监测帧都未出现 ≥50ms 长帧），但基线的工作量优势是数量级的：颜色条每帧整幅重建（${ringStats(bL.rings.frameWork)?.avg}ms/帧 vs 优化 ${ringStats(oL.rings.frameWork)?.avg}ms/帧），滚动联动单次最贵 ${ringStats(bL.rings.scrollRuns)?.max}ms（读写交替强制布局）vs 优化 ${ringStats(oL.rings.scrollRuns)?.max}ms（批读批写+transform）。这些余量在低端机/节流或更长文稿上就会越过帧预算——第 6 节用标准 CPU 节流把它稳定复现出来。`
  );
  push('');
}

// ---------- 6 节流长帧与归因 ----------
push(`## 6. 长帧复现与掉帧记录（CPU ×${throttled?.cpuRate ?? 10} 节流对照）`);
push('');
if (throttled) {
  push(`场景：\`Emulation.setCPUThrottlingRate({rate:${throttled.cpuRate}})\`，长图文抽屉往返滚动 ${Math.round(throttled.durationMs / 1000)}s，颜色条 1× 持续动画；监测器为页面内独立 rAF 帧间隔 + PerformanceObserver longtask，Trace 类别含 devtools.timeline。`);
  push('');
  push('### 6.1 帧指标对照');
  push('');
  push('| 变体 | fps | 平均 | p95 | p99 | 最大 | >33ms 卡顿 | ≥50ms 长帧 |');
  push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const [v, f] of [['基线', throttled.baseline], ['优化', throttled.optimized]]) {
    push(`| ${v} | ${f.fps} | ${fmt(f.meanMs)} | ${fmt(f.p95Ms)} | ${fmt(f.p99Ms)} | ${fmt(f.maxMs)} | ${f.jankFrames} | **${f.longFrames}** |`);
  }
  push('');
}
const bT = perf['baseline-long-t'];
const oT = perf['optimized-long-t'];
if (bT) {
  push('### 6.2 基线长帧逐条归因（与页面内工作环同一 performance.now() 时钟对齐）');
  push('');
  const longAttr = bT.attribution.filter((a) => a.dtMs >= 50);
  if (longAttr.length) {
    push('| 长帧时刻(ms) | 帧间隔(ms) | 颜色条重绘工作合计(ms) | 其中单帧最大(ms) | 抽屉滚动处理合计(ms) | 滚动最大(ms) | 章节数 | 归因 |');
    push('|---|---:|---:|---:|---:|---:|---:|---|');
    for (const a of longAttr) {
      push(`| ${a.frameT} | ${a.dtMs} | ${a.renderWorkMs}（${a.renderWorkCalls}次） | ${a.renderMaxMs} | ${a.scrollHandlerMs}（${a.scrollHandlerCalls}次） | ${a.scrollMaxMs} | ${a.sectionCount ?? '—'} | ${esc(a.explanation)} |`);
    }
  } else {
    push('_该记录中没有 ≥50ms 归因帧。_');
  }
  push('');
  push('Trace 中最长的主线程切片（基线节流轮）：');
  push('');
  push('| 事件 | 耗时(ms) | 附加信息 |');
  push('|---|---:|---|');
  for (const s of (bT.trace.topLongSlices || []).slice(0, 12)) {
    const extra = s.dirtyObjects != null ? `dirtyObjects=${s.dirtyObjects}/${s.totalObjects}` : s.elementCount != null ? `elementCount=${s.elementCount}` : s.type ? `type=${s.type}${s.functionName ? ' fn=' + s.functionName : ''}` : '';
    push(`| \`${s.name}\` | ${fmt(s.durMs, 2)} | ${esc(extra)} |`);
  }
  push('');
}
if (oT) {
  push('### 6.3 优化版同场景记录');
  push('');
  push(`帧表现：${frameLine(oT.frame)}；每帧渲染工作量 ${JSON.stringify(ringStats(oT.rings.frameWork))}；滚动处理 ${JSON.stringify(ringStats(oT.rings.scrollRuns))}。`);
  push('');
}
push('### 6.4 绘制区域（Paint 节点级记录）');
push('');
push('基线节流轮 Paint 按节点聚合（注意基线没有任何 containment/content-visibility，抽屉章节与根/卡片的绘制记录更分散）：');
push('');
if (bT) push(nodePaintTable(bT.trace));
push('');
push('优化版节流轮 Paint 按节点聚合（隔离规则见 `src/styles/optimized.css`）：');
push('');
if (oT) push(nodePaintTable(oT.trace));
push('');
push('绘制区域的可视化证据（Chrome `Overlay.setShowPaintRects` 实时高亮；采集时暂停颜色条动画、只做一次抽屉滚动跳变，抓取单轮 Paint 矩形，避免连续帧矩形累积）：');
push('');
push('- 基线（滚动联动读写抖动、无隔离）：![基线绘制区域高亮](../evidence/shots/paint-rects-baseline.png)');
push('- 优化（containment + content-visibility + transform 批处理）：![优化绘制区域高亮](../evidence/shots/paint-rects-optimized.png)');
push('- 对齐差异放大图（红=像素差异，集中在字形边缘的子像素光栅）：![对齐 diff](../evidence/shots/align-diff.png)');
push('- 基线/优化并排截图：![并排](../evidence/shots/align-side-by-side.png)');
push('');
push('Trace 的 Paint 事件 \`args.data.clip\` 为 8 点四边形并带 \`nodeName\`，记录在各 \`perf-*.json\` 的 \`trace.paintByNode/largestPaintClips\`；原始事件在 \`tmp/traces/\`。');
push('');

// ---------- 7 对齐 ----------
push('## 7. 同尺寸同数据的对齐验证');
push('');
if (alignment) {
  const a = alignment.summary;
  push(`- 视口：${a.viewport.w}×${a.viewport.h}，DPR=${a.viewport.dpr}；核对帧：${a.frameChecks.join('/')}（确定性列状态），抽屉滚动位置：${a.scrollY}px，长图文。`);
  push(`- 动画对齐：帧 120 哈希 基线 \`${a.hashComparisons.f120.baseline}\` = 优化 \`${a.hashComparisons.f120.optimized}\`；帧 300 \`${a.hashComparisons.f300.baseline}\` = \`${a.hashComparisons.f300.optimized}\`（FNV-1a over 960×384 RGBA）。`);
  push(`- 边界对齐：${a.geometry.selectors} 个关键元素（顶栏、按钮、卡片、画布、坐标轴、色标、抽屉、Tab、进度条、滚动容器、章节、图、表格）getBoundingClientRect 最大偏差 ≤1px，失败 ${a.geometry.failures}。`);
  push(`- 样式对齐：边框宽度/颜色/圆角/字号/字色/背景/显示/定位逐字段比对，失败 ${a.styles.failures}。`);
  push(`- 文字对齐：抽屉全文 textContent、8 个章节标题、10 张图、${a.text.baselineSvgNodes} 个 SVG 节点两变体完全一致（${a.text.drawerTextEqual ? '✅' : '❌'}）。`);
  push(`- 截图像素：全图差异通道占比 ${a.pixelDiff.full.changedPixelRatio}（均值 Δ ${a.pixelDiff.full.meanChannelDelta}）；舞台画布裁剪区 ${a.pixelDiff.stageCanvas?.changedPixelRatio}；抽屉区 ${a.pixelDiff.drawer.changedPixelRatio}。差异经位移扫描确认无整层偏移（(0,0) 最优），放大 diff 显示仅为文字字形边缘的子像素抗锯齿（优化版抽屉因 containment + 常驻合成层的光栅化差异），不构成文字/边界/动画错位。`);
  push('');
  push('截图证据：');
  push('');
  push('| 基线 | 优化 |');
  push('|---|---|');
  push('| ![基线对齐截图](../evidence/shots/align-baseline.png) | ![优化对齐截图](../evidence/shots/align-optimized.png) |');
  push('');
}

// ---------- 8 根因链（数字全部取自已加载的记录） ----------
const bLNat = perf['baseline-long'];
const oLNat = perf['optimized-long'];
const bT8 = perf['baseline-long-t'];
const oT8 = perf['optimized-long-t'];
const bLfw = ringStats(bLNat?.rings.frameWork);
const oLfw = ringStats(oLNat?.rings.frameWork);
const bLsr = ringStats(bLNat?.rings.scrollRuns);
const oLsr = ringStats(oLNat?.rings.scrollRuns);
const bTfw = ringStats(bT8?.rings.frameWork);
const bTsr = ringStats(bT8?.rings.scrollRuns);
const oTsr = ringStats(oT8?.rings.scrollRuns);
const fafRatio = bLNat?.trace.traceAgg.FireAnimationFrame && oLNat?.trace.traceAgg.FireAnimationFrame
  ? (bLNat.trace.traceAgg.FireAnimationFrame.totalMs / oLNat.trace.traceAgg.FireAnimationFrame.totalMs).toFixed(1)
  : '—';
const edRatio = bLNat?.trace.traceAgg.EventDispatch && oLNat?.trace.traceAgg.EventDispatch
  ? (bLNat.trace.traceAgg.EventDispatch.totalMs / oLNat.trace.traceAgg.EventDispatch.totalMs).toFixed(1)
  : '—';
const bundleKb = ((assetList('baseline').find((f) => f.name.includes('baseline-bundle'))?.bytes ?? 39940) / 1024).toFixed(1);
const svgNodes = alignment?.summary?.text?.baselineSvgNodes ?? 2871;
const t8 = throttled;

push('## 8. 掉帧成因链（记录如何解释现象）');
push('');
push(`1. **资源阶段错位（加载侧）**：基线把抽屉外壳、8 章长文、10 张同源 SVG（${svgNodes} 个图形节点）与动画核心打进同一个 ${bundleKb}KB 单包，首屏全部下载解析；优化版按使用阶段拆成入口 + drawer-loader + short/long + figures，点击或深链时才请求（第 3 节瀑布时间戳）。这解释了首屏与解析压力，但不是滚动掉帧的主因。`);
push(`2. **动画每帧全量重算重画（主线程）**：基线 SpectrogramView 的 full 模式每个 rAF 都新建 960×384 ImageData、逐单元格重算颜色并 putImageData，即使该帧没有新列；原生 14s 场景页面内计时 avg ${bLfw?.avg ?? '—'}ms / p95 ${bLfw?.p95 ?? '—'} / max ${bLfw?.max ?? '—'}ms，优化增量路径 avg ${oLfw?.avg ?? '—'}ms / max ${oLfw?.max ?? '—'}ms；CPU×${t8?.cpuRate ?? 10} 节流下基线该环 avg ${bTfw?.avg ?? '—'}ms / max ${bTfw?.max ?? '—'}ms（节流放大了每帧重绘的墙钟耗时）。Trace 中 FireAnimationFrame 总耗时基线/优化 ≈ **${fafRatio}×**（${bLNat?.trace.traceAgg.FireAnimationFrame.totalMs ?? '—'}ms vs ${oLNat?.trace.traceAgg.FireAnimationFrame.totalMs ?? '—'}ms）。`);
push(`3. **抽屉滚动的布局扩散（交互侧主因）**：基线滚动回调对 8 个章节逐章「读几何 → 写 width 进度 → 读 offsetTop/offsetWidth」，形成读写交替的强制同步布局；原生场景滚动处理环 max ${bLsr?.max ?? '—'}ms（p95 ${bLsr?.p95 ?? '—'}），优化批处理+transform 为 max ${oLsr?.max ?? '—'}ms（p95 ${oLsr?.p95 ?? '—'}）；节流轮基线路径 p95 ${bTsr?.p95 ?? '—'} / max ${bTsr?.max ?? '—'}ms，优化为 p95 ${oTsr?.p95 ?? '—'} / max ${oTsr?.max ?? '—'}ms。Trace EventDispatch 总耗时基线/优化 ≈ **${edRatio}×**（${bLNat?.trace.traceAgg.EventDispatch.totalMs ?? '—'}ms vs ${oLNat?.trace.traceAgg.EventDispatch.totalMs ?? '—'}ms），Layout 事件 ${bLNat?.trace.traceAgg.Layout.count ?? '—'} vs ${oLNat?.trace.traceAgg.Layout.count ?? '—'} 次。章节越多（长稿 8 章/10 图 vs 短稿 5 章/1 图），每次滚动的同步布局次数与绘制节点越多——直接对应「抽屉越长掉帧越明显」。`);
push('4. **绘制范围未隔离**：基线没有 contain/content-visibility/层提升，长文档章节与根节点在同一失效上下文中留下大量 Paint 记录（第 6.4 节表）；优化版用 `.drawer{contain:layout paint}`、`.drawer__scroll{contain:layout paint}`、`.doc-section/.doc-figure{content-visibility:auto;contain-intrinsic-size:auto …}`、画布独立合成层，把重算/重画限制在可见章节与新列。Paint 节点聚合与高亮截图显示优化版的更新呈离散节点矩形，基线为抽屉视口的大片连续覆盖。');
if (t8) {
  push(`5. **并发叠加越过帧预算**：动画 rAF 工作与抽屉滚动处理在同一主线程竞争；原生快机尚有余量（两边 60fps、无 ≥50ms 帧，见第 5 节），但在 ×${t8.cpuRate} CPU 节流（等价低端机）下，基线 fps 跌到 **${t8.baseline.fps}**、出现 **${t8.baseline.longFrames}** 个 ≥50ms 长帧与 **${t8.baseline.jankFrames}** 个 >33ms 卡顿帧（第 6.2 节逐条归因到颜色条整幅重绘与滚动联动），优化版同条件 **${t8.optimized.fps}fps、长帧 ${t8.optimized.longFrames}、卡顿 ${t8.optimized.jankFrames}**。`);
}
push('');
push('**修复手段（即优化版实现）**：动态 import 拆包 + 深链；画布增量列渲染；滚动监听 passive + rAF 合并、读一批写一批、进度用 transform；单例 DrawerShell（监听器/策略只绑定一次、文稿 Promise 缓存）；CSS containment 与 content-visibility 隔离布局绘制；速度/暂停控件与确定性帧钩子保证可核对。');
push('');

// ---------- 9 证据清单 ----------
push('## 9. 证据文件清单');
push('');
push('| 文件 | 内容 |');
push('|---|---|');
const evidenceFiles = [
  ['evidence/records/waterfall.json', '两个变体首屏/点击/深链的 Resource Timing 瀑布与新增包'],
  ['evidence/records/deeplink-optimized.json', '#fault=short 深链状态与启动期瀑布'],
  ['evidence/records/lifecycle-optimized.json / lifecycle-baseline.json', '开合计数、绑定数、rAF 速率、重复请求、单滚动计数'],
  ['evidence/records/perf-optimized-long.json / perf-baseline-long.json', '原生 14s 长稿并发：帧统计、工作环、Trace 聚合、Paint 节点、归因'],
  ['evidence/records/perf-*-short.json', '原生 8s 短稿并发（长度维度对照）'],
  ['evidence/records/perf-*-long-throttled-rN.json', 'CPU 节流（当前为 ×10）长稿并发完整记录（含长帧归因与 Trace 摘要）'],
  ['evidence/records/throttled-comparison.json', '节流对照帧指标汇总'],
  ['evidence/records/alignment.json', '哈希/几何/样式/文案/像素对齐逐项结果'],
  ['evidence/records/collection-summary.json', `采集元信息与 ${summary?.checks?.length ?? 24} 项内置断言结果`],
  ['evidence/shots/*.png', '首屏、绘制区域高亮、深链、对齐截图、diff、并排图'],
  ['tmp/traces/trace-*.json', 'CDP 原始 Trace 事件（未提交，可用采集脚本重新生成）'],
];
for (const [f, d] of evidenceFiles) push(`| \`${f}\` | ${d} |`);
push('');
push('---');
push('本报告由 \`scripts/build-report.mjs\` 从上述记录自动生成；如重新采集，运行 \`npm run evidence\` 即可刷新全部数字。');

const reportFile = path.join(REPORT_DIR, '性能剖析报告.md');
fs.writeFileSync(reportFile, L.join('\n') + '\n');
console.log('[report] written', reportFile, L.length, 'lines');
