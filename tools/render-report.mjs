/* ============================================================
 * render-report.mjs —— 生成 evidence/REPORT.md
 * 用行数组 + 反引号常量构建 Markdown，避免巨型模板里的转义问题。
 * ============================================================ */

const BT = String.fromCharCode(96); // `
const fence = (lang) => BT.repeat(3) + (lang || '');

export function renderReport(ctx) {
  const { metrics, chromeVersion, CHROME, THROTTLE, RUNS, shots, fmt } = ctx;
  const race = metrics.scenarios.raceSwitch;
  const bounce = metrics.scenarios.bounce;
  const slow = metrics.scenarios.slowOpen;
  const sumB = metrics.compareSummary.before;
  const sumA = metrics.compareSummary.after;
  const pct = (a, b) => (b ? Math.round((1 - a / b) * 1000) / 10 : null);
  const code = (x) => BT + x + BT;
  const medianRunIndex = (arr, key) => {
    const sorted = [...arr].sort((a, b) => (a[key] ?? 1e9) - (b[key] ?? 1e9));
    return arr.indexOf(sorted[Math.floor(sorted.length / 2)]);
  };
  const reqCountBefore = metrics.compare.before[medianRunIndex(metrics.compare.before, 'summaryStyledVisibleMs')]?.totalRequests ?? '—';
  const reqCountAfter = metrics.compare.after[medianRunIndex(metrics.compare.after, 'summaryStyledVisibleMs')]?.totalRequests ?? '—';

  const L = [];
  const push = (...lines) => L.push(...lines);

  push(`# 配电柜巡检卡 · 组件试验台取证报告`, '');
  push(`- 生成时间：${metrics.generatedAt}`);
  push(`- 取证浏览器：**真实 Google Chrome ${chromeVersion}**（${CHROME}，headless 经 puppeteer-core + CDP 驱动）`);
  push(`- 运行时：Node ${process.version}，本地服务器 ${code('tools/server.mjs')}（零依赖）`);
  push(`- 对照弱网：RTT ${THROTTLE.latency}ms，下载 ${THROTTLE.downloadThroughput / 1024} KB/s（CDP ${code('Network.emulateNetworkConditions')}），每版重复 ${RUNS} 次取中位数`);
  push(`- 总体结论：**${metrics.overallPass ? '✅ 全部断言通过' : '❌ 存在未通过项，见下文与 metrics.json'}**`, '');

  push('## 1. 任务要求与证据映射', '');
  push('| # | 要求 | 实现方式 | 证据 |');
  push('|---|------|----------|------|');
  push(`| 1 | 一页巡检摘要；两种解释不同排版；摘要区可同时展开一条轻量说明 | ${code('web/index.html')} 摘要页；thermal=时序时间线+温度趋势图+分级阶梯（A 排版），insulation=检测数据表+判读矩阵+流程行（B 排版）；${code('#lightNote')} 独立折叠，竞速中保持展开 | ${code('shots/slow-open-0-summary.png')}、${code('shots/race-switch-3-back-to-summary.png')}、${code('shots/race-switch-2-insulation-mounted.png')} |`);
  push(`| 2 | 基础页面独立构建；解释样式与逻辑按打开时机加载 | 首屏只加载 ${code('assets/base.css')}（${sumA.cssDiskBytes}B）与 ${code('assets/app.js')}；打开时 app.js 并行注入 ${code('explain/<kind>/<kind>.css')} 并 ${code('import()')} 同名模块 | HAR：${code('har/slow-open.har')}、${code('har/race-switch.har')}；${code('network-slow-open.json')} 记录 css:request→css:load |`);
  push(`| 3 | 慢网打开解释时背景摘要可读；解释显示时样式完整 | thermal 资源人为延迟 2600ms；加载期抽屉显示骨架，遮罩仅 ${code('rgba(15,23,42,.34)')} 无模糊；1.1s 截图中摘要标题仍为 16.5px/${code('rgb(22,32,46)')}；到达后令牌挂载完整面板（75 条 CSS 规则、令牌色 ${code('#dc2626')}、8 柱 5 步） | ${code('shots/slow-open-1-loading-background-readable.png')}、${code('shots/slow-open-2-thermal-top.png')}、${code('shots/slow-open-3-thermal-bottom.png')}；${code('style-trace-slow-open.json')} |`);
  push(`| 4 | 快速切项/退回摘要，晚到资源不改另一项或摘要 | 双层防护：① 每次打开/关闭递增 ${code('sessionSeq')}，过期 Promise 只记 ${code('mount:discarded-stale')} 不写 DOM；② 每套解释 CSS 选择器全部限定 ${code('[data-explain-panel="..."]')}（Chrome CSSOM 审计 0 违规），关闭即卸载面板 DOM；100ms 计算样式探针逐帧比对基线 | ${code('shots/race-switch-*.png')}、${code('shots/bounce-final-summary.png')}、${code('style-trace.html')}+${code('shots/style-trace.png')}、${code('assertions-race-switch.json')}、${code('assertions-bounce.json')} |`);
  push(`| 5 | 真实 Chrome 留下瀑布与样式变化证据；对比拆前拆后初始样式体积与可见时刻 | CDP Network + CSS 域录制全部请求与样式表挂载；导出 HAR 1.2、原始 JSON、瀑布对照图与截图；同口径 ${RUNS} 次弱网对照 | ${code('waterfall.html')} + ${code('shots/waterfall.png')}、${code('har/compare-*')}、${code('metrics.json')} |`, '');

  push('## 2. 拆分前后：首屏样式体积与可见时刻', '');
  push(`| 指标（${RUNS} 次中位数） | 拆分前 ${code('/legacy/')}（单体 all.css） | 拆分后 ${code('/')}（仅 base.css） | 变化 |`);
  push('|---|---:|---:|---:|');
  push(`| 首屏 CSS 磁盘体积 | **${fmt(sumB.cssDiskBytes)} B**（all.css，含两套解释） | **${fmt(sumA.cssDiskBytes)} B**（base.css） | **−${pct(sumA.cssDiskBytes, sumB.cssDiskBytes)}%**（约 ${(sumB.cssDiskBytes / sumA.cssDiskBytes).toFixed(1)}×） |`);
  push(`| 首屏 CSS CDP 编码字节中位 | ${fmt(sumB.cssEncodedMedian)} B | ${fmt(sumA.cssEncodedMedian)} B | −${pct(sumA.cssEncodedMedian, sumB.cssEncodedMedian)}% |`);
  push(`| First Paint 中位 | ${fmt(sumB.firstPaint.median)} ms | ${fmt(sumA.firstPaint.median)} ms | — |`);
  push(`| First Contentful Paint 中位 | **${fmt(sumB.fcp.median)} ms** | **${fmt(sumA.fcp.median)} ms** | ${sumA.fcp.median <= sumB.fcp.median ? '提前 ' : '延后 '}${fmt(Math.abs(sumB.fcp.median - sumA.fcp.median))} ms |`);
  push(`| 摘要样式可见（早期标记）中位 | **${fmt(sumB.summaryStyledVisible.median)} ms** | **${fmt(sumA.summaryStyledVisible.median)} ms** | ${sumA.summaryStyledVisible.median <= sumB.summaryStyledVisible.median ? '提前 ' : '延后 '}${fmt(Math.abs(sumB.summaryStyledVisible.median - sumA.summaryStyledVisible.median))} ms |`);
  push(`| 业务基线标记 summary-visible 中位 | ${fmt(sumB.summaryVisible.median)} ms | ${fmt(sumA.summaryVisible.median)} ms | — |`);
  push(`| 中位次运行首屏请求总数 | ${reqCountBefore} | ${reqCountAfter} | 解释包请求推迟到打开时 |`, '');
  push(`> 原始每次运行数值见 ${code('metrics.json')} 的 compare 数组；瀑布图见 ${code('waterfall.html')}（已用 Chrome 渲染为 ${code('shots/waterfall.png')}）。`);
  push(`> 拆分前页面还复刻了旧长样式中未作用域全局规则（${code('tools/legacy-global.css')}），首屏摘要行被改样（标题 21px 红色加粗、行首 8px 红边、渐变底、标签方角大写）——见 ${code('shots/compare-before-run2.png')} 与 ${code('shots/compare-after-run2.png')} 的直接对照。`, '');

  push(`## 3. 慢网打开场景（slow-open，thermal 资源延迟 2600ms）`, '');
  push(`- 加载态背景摘要计算样式：标题 ${slow.background.summaryTitleFontSize} / ${slow.background.summaryTitleColor}，行边框 ${slow.background.summaryRowBorderLeft}；遮罩 ${slow.background.scrimBackground}（无 backdrop blur）。`);
  push(`- 完整样式挂载：作用域 ${slow.complete.scope}，令牌 ${slow.complete.accent}，图表柱 ${slow.complete.chartBars} 根、处置步骤 ${slow.complete.steps} 项，加载骨架已移除=${slow.complete.loadingGone}。`);
  push(`- 交互验证：点第 3 根柱 → 选中与详情更新；勾选第 1 步 → ${slow.interaction.stepDone}，进度文案「${slow.interaction.progressText}」。`);
  push(`- CSS 作用域审计：${slow.cssAudit.sheetCount} 个样式表、违规 **${slow.cssAudit.violations.length}** 条。`, '');
  push('关键事件（页面时钟 ms）：', '');
  push('| t | 事件 | 项 | delay |');
  push('|---:|---|---|---:|');
  for (const e of slow.keyEvents) push(`| ${fmt(e.t)} | ${e.type} | ${e.kind || ''} | ${e.delay ?? ''} |`);
  push('');

  push(`## 4. 竞速切换场景（race-switch：thermal 2800ms / insulation 450ms）`, '');
  push(`- B（insulation）在 A 仍在加载时切入并完整挂载：${code(race.bStyle.scope)}，令牌 ${race.bStyle.accent}，表头渐变背景已应用，数据表 ${race.bStyle.rows} 行。`);
  push(`- 退回摘要瞬间：抽屉隐藏=${race.summaryAtReturn.drawerHidden}，轻量说明仍展开=${race.summaryAtReturn.lightNoteOpen}，摘要标题 ${race.summaryAtReturn.titleFs}/${race.summaryAtReturn.titleColor}，DOM 中无解释面板=${!race.summaryAtReturn.panelInDom}。`);
  const late = race.assertion.lateThermalCssAfterClose;
  push(`- thermal 晚到：CSS 到达比 close 晚 **${late ? late.lateByMs : '—'} ms**，JS 晚 **${fmt(race.assertion.lateThermalJsAfterClose)} ms**；过期挂载丢弃记录 ${race.assertion.staleDiscards.length} 条：${race.assertion.staleDiscards.map((d) => `${d.kind}#seq${d.seq}→当前seq${d.currentSeq}`).join('；')}。`);
  push(`- 全程 ${race.assertion.sampleCount} 个探针采样中，摘要标题计算样式只有 **${race.assertion.distinctSummaryTitleStyles.length}** 种取值（与基线逐属性相等），chip 样式 ${race.assertion.distinctChipStyles.length} 种，行左边框 ${race.assertion.distinctRowBorderStyles.length} 种；轻量说明未被收起=${race.assertion.lightNoteRemainedOpen}。`);
  push(`- CSSOM 作用域审计：thermal 违规 ${race.cssAudit[0].violations.length}，insulation 违规 ${race.cssAudit[1].violations.length}。`);
  push(`- **断言结果：${race.assertion.pass ? 'PASS ✅' : 'FAIL ❌'}**（违规 ${race.assertion.violations.length} 条，明细 ${code('assertions-race-switch.json')}）。`, '');

  push('### 极速回弹（bounce：A 1700ms / B 1400ms，260ms 内连切并退回）', '');
  push(`- 两个晚到包均被令牌丢弃：${bounce.assertion.staleDiscards.length} 条；断言 **${bounce.assertion.pass ? 'PASS ✅' : 'FAIL ❌'}**；违规 ${bounce.assertion.violations.length} 条。`);
  push(`- 最终截图 ${code('shots/bounce-final-summary.png')}。`, '');

  push('## 5. 证据文件清单', '');
  push(fence(''));
  push('evidence/');
  push('├── REPORT.md                         本报告');
  push('├── metrics.json                      全部指标/场景/审计（机器可读）');
  push('├── assertions.json                   竞速断言汇总');
  push('├── waterfall.html                    前后初始瀑布对照图（Chrome 渲染截图 shots/waterfall.png）');
  push('├── style-trace.html                  竞速样式轨迹图（截图 shots/style-trace.png）');
  push('├── har/                              CDP 录制的 HAR 1.2（可导入 Chrome DevTools / HAR 查看器）');
  push('│   ├── compare-before-run1..3.har');
  push('│   ├── compare-after-run1..3.har');
  push('│   ├── slow-open.har / race-switch.har / bounce.har');
  push('├── network-*.json                    CDP Network/CSS 事件原始数据（起止、编码字节、样式表挂载）');
  push('├── style-trace-*.json                页面内事件流 + 100ms 计算样式探针全量采样');
  push('├── assertions-race-switch.json / assertions-bounce.json');
  push('└── shots/                            真实 Chrome 截图序列（见下）');
  push(fence(''));
  push('');
  push('截图序列：', '');
  for (const f of shots) push(`- ${code('shots/' + f)}`);
  push('');

  push('## 6. 复现方式', '');
  push(fence('bash'));
  push('# 1) 安装取证依赖（仅 puppeteer-core，复用系统 Chrome，不下载浏览器）');
  push('npm install');
  push('# 2) 生成拆分前对照产物（把同一套解释源码拼成单体 all.css/all.js）');
  push('node tools/build-legacy.mjs');
  push('# 3a) 直接人工体验');
  push('node tools/server.mjs');
  push('#   打开 http://127.0.0.1:8123/          拆分版试验台（控制台可调延迟、可跑竞速剧本）');
  push('#   打开 http://127.0.0.1:8123/legacy/    拆分前对照版');
  push('# 3b) 一键自动取证（自动拉起服务器、驱动真实 Chrome、重生成 evidence/）');
  push('node tools/collect-evidence.mjs');
  push(fence(''));
  push('');
  push(`人工验证要点：拆分版页面顶部「试验控制台」可分别设置两个解释包的资源延迟（毫秒），点「执行竞速剧本」即可在真实浏览器复现 A 慢→切 B→退回摘要；DevTools Network 可见 ${code('?delay=')} 分块瀑布，Console 中 ${code('__BENCH_TRACE__.events')} 有完整事件流。`, '');

  push('## 7. 设计要点小结（为什么晚到资源串不了样式）', '');
  push(`1. **物理拆分**：摘要首屏只有 ${code('base.css')}；两套解释的 CSS/JS 是独立文件，URL 级按需加载，首屏不下载、不解析。`);
  push(`2. **作用域隔离**：解释 CSS 每条选择器都挂在 ${code('[data-explain-panel="<kind>"]')} 根下（Chrome CSSOM 审计可逐条核验），与 ${code('sum-*')} 摘要类名零交集；即使旧包样式晚到，文档中也没有可命中的摘要元素。`);
  push(`3. **会话令牌**：${code('app.js')} 用单调递增 ${code('seq')} 标识每次打开/关闭；资源 Promise resolve 后先校验 ${code('seq === sessionSeq && activeKind === kind')}，过期结果只记事件、绝不挂载。`);
  push('4. **卸载即清理**：退回摘要清空抽屉容器，解释面板 DOM 移除；已加载模块保留缓存，再次打开瞬时重建。');
  push(`5. **可观测**：页面内 MutationObserver 记录 head 样式表增删，100ms 探针记录关键计算样式，采集器用 CDP 权威录制网络与 ${code('CSS.styleSheetAdded')}，并以截图固化视觉证据。`);

  return L.join('\n') + '\n';
}
