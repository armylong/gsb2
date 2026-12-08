# 配电柜巡检卡 · 组件试验台取证报告

- 生成时间：2026-12-08T17:49:12.489Z
- 取证浏览器：**真实 Google Chrome Chrome/158.0.8127.108**（/Applications/Google Chrome.app/Contents/MacOS/Google Chrome，headless 经 puppeteer-core + CDP 驱动）
- 运行时：Node v22.23.5，本地服务器 `tools/server.mjs`（零依赖）
- 对照弱网：RTT 250ms，下载 300 KB/s（CDP `Network.emulateNetworkConditions`），每版重复 3 次取中位数
- 总体结论：**✅ 全部断言通过**

## 1. 任务要求与证据映射

| # | 要求 | 实现方式 | 证据 |
|---|------|----------|------|
| 1 | 一页巡检摘要；两种解释不同排版；摘要区可同时展开一条轻量说明 | `web/index.html` 摘要页；thermal=时序时间线+温度趋势图+分级阶梯（A 排版），insulation=检测数据表+判读矩阵+流程行（B 排版）；`#lightNote` 独立折叠，竞速中保持展开 | `shots/slow-open-0-summary.png`、`shots/race-switch-3-back-to-summary.png`、`shots/race-switch-2-insulation-mounted.png` |
| 2 | 基础页面独立构建；解释样式与逻辑按打开时机加载 | 首屏只加载 `assets/base.css`（15926B）与 `assets/app.js`；打开时 app.js 并行注入 `explain/<kind>/<kind>.css` 并 `import()` 同名模块 | HAR：`har/slow-open.har`、`har/race-switch.har`；`network-slow-open.json` 记录 css:request→css:load |
| 3 | 慢网打开解释时背景摘要可读；解释显示时样式完整 | thermal 资源人为延迟 2600ms；加载期抽屉显示骨架，遮罩仅 `rgba(15,23,42,.34)` 无模糊；1.1s 截图中摘要标题仍为 16.5px/`rgb(22,32,46)`；到达后令牌挂载完整面板（75 条 CSS 规则、令牌色 `#dc2626`、8 柱 5 步） | `shots/slow-open-1-loading-background-readable.png`、`shots/slow-open-2-thermal-top.png`、`shots/slow-open-3-thermal-bottom.png`；`style-trace-slow-open.json` |
| 4 | 快速切项/退回摘要，晚到资源不改另一项或摘要 | 双层防护：① 每次打开/关闭递增 `sessionSeq`，过期 Promise 只记 `mount:discarded-stale` 不写 DOM；② 每套解释 CSS 选择器全部限定 `[data-explain-panel="..."]`（Chrome CSSOM 审计 0 违规），关闭即卸载面板 DOM；100ms 计算样式探针逐帧比对基线 | `shots/race-switch-*.png`、`shots/bounce-final-summary.png`、`style-trace.html`+`shots/style-trace.png`、`assertions-race-switch.json`、`assertions-bounce.json` |
| 5 | 真实 Chrome 留下瀑布与样式变化证据；对比拆前拆后初始样式体积与可见时刻 | CDP Network + CSS 域录制全部请求与样式表挂载；导出 HAR 1.2、原始 JSON、瀑布对照图与截图；同口径 3 次弱网对照 | `waterfall.html` + `shots/waterfall.png`、`har/compare-*`、`metrics.json` |

## 2. 拆分前后：首屏样式体积与可见时刻

| 指标（3 次中位数） | 拆分前 `/legacy/`（单体 all.css） | 拆分后 `/`（仅 base.css） | 变化 |
|---|---:|---:|---:|
| 首屏 CSS 磁盘体积 | **46,962 B**（all.css，含两套解释） | **15,926 B**（base.css） | **−66.1%**（约 2.9×） |
| 首屏 CSS CDP 编码字节中位 | 47,173 B | 16,137 B | −65.8% |
| First Paint 中位 | 852 ms | 664 ms | — |
| First Contentful Paint 中位 | **852 ms** | **664 ms** | 提前 188 ms |
| 摘要样式可见（早期标记）中位 | **814.3 ms** | **637.7 ms** | 提前 176.6 ms |
| 业务基线标记 summary-visible 中位 | 818.8 ms | 667.7 ms | — |
| 中位次运行首屏请求总数 | 4 | 3 | 解释包请求推迟到打开时 |

> 原始每次运行数值见 `metrics.json` 的 compare 数组；瀑布图见 `waterfall.html`（已用 Chrome 渲染为 `shots/waterfall.png`）。
> 拆分前页面还复刻了旧长样式中未作用域全局规则（`tools/legacy-global.css`），首屏摘要行被改样（标题 21px 红色加粗、行首 8px 红边、渐变底、标签方角大写）——见 `shots/compare-before-run2.png` 与 `shots/compare-after-run2.png` 的直接对照。

## 3. 慢网打开场景（slow-open，thermal 资源延迟 2600ms）

- 加载态背景摘要计算样式：标题 16.5px / rgb(22, 32, 46)，行边框 4px rgb(220, 38, 38)；遮罩 rgba(15, 23, 42, 0.34)（无 backdrop blur）。
- 完整样式挂载：作用域 thermal，令牌 #dc2626，图表柱 8 根、处置步骤 5 项，加载骨架已移除=true。
- 交互验证：点第 3 根柱 → 选中与详情更新；勾选第 1 步 → true，进度文案「已完成 1 / 5 步」。
- CSS 作用域审计：1 个样式表、违规 **0** 条。

关键事件（页面时钟 ms）：

| t | 事件 | 项 | delay |
|---:|---|---|---:|
| 477.9 | open | thermal |  |
| 483.1 | css:request | thermal | 2600 |
| 483.1 | js:request | thermal | 2600 |
| 3,089.4 | css:load | thermal |  |
| 3,089.8 | js:load | thermal |  |
| 3,089.9 | mount:start | thermal |  |
| 3,104.8 | mount:complete | thermal |  |

## 4. 竞速切换场景（race-switch：thermal 2800ms / insulation 450ms）

- B（insulation）在 A 仍在加载时切入并完整挂载：`insulation`，令牌 #0e7490，表头渐变背景已应用，数据表 5 行。
- 退回摘要瞬间：抽屉隐藏=true，轻量说明仍展开=true，摘要标题 16.5px/rgb(22, 32, 46)，DOM 中无解释面板=true。
- thermal 晚到：CSS 到达比 close 晚 **1385 ms**，JS 晚 **1,385.7 ms**；过期挂载丢弃记录 1 条：thermal#seq1→当前seq3。
- 全程 38 个探针采样中，摘要标题计算样式只有 **1** 种取值（与基线逐属性相等），chip 样式 1 种，行左边框 1 种；轻量说明未被收起=true。
- CSSOM 作用域审计：thermal 违规 0，insulation 违规 0。
- **断言结果：PASS ✅**（违规 0 条，明细 `assertions-race-switch.json`）。

### 极速回弹（bounce：A 1700ms / B 1400ms，260ms 内连切并退回）

- 两个晚到包均被令牌丢弃：2 条；断言 **PASS ✅**；违规 0 条。
- 最终截图 `shots/bounce-final-summary.png`。

## 5. 证据文件清单

```
evidence/
├── REPORT.md                         本报告
├── metrics.json                      全部指标/场景/审计（机器可读）
├── assertions.json                   竞速断言汇总
├── waterfall.html                    前后初始瀑布对照图（Chrome 渲染截图 shots/waterfall.png）
├── style-trace.html                  竞速样式轨迹图（截图 shots/style-trace.png）
├── har/                              CDP 录制的 HAR 1.2（可导入 Chrome DevTools / HAR 查看器）
│   ├── compare-before-run1..3.har
│   ├── compare-after-run1..3.har
│   ├── slow-open.har / race-switch.har / bounce.har
├── network-*.json                    CDP Network/CSS 事件原始数据（起止、编码字节、样式表挂载）
├── style-trace-*.json                页面内事件流 + 100ms 计算样式探针全量采样
├── assertions-race-switch.json / assertions-bounce.json
└── shots/                            真实 Chrome 截图序列（见下）
```

截图序列：

- `shots/bounce-final-summary.png`
- `shots/compare-after-run1.png`
- `shots/compare-after-run2.png`
- `shots/compare-after-run3.png`
- `shots/compare-before-run1.png`
- `shots/compare-before-run2.png`
- `shots/compare-before-run3.png`
- `shots/race-switch-1-thermal-loading.png`
- `shots/race-switch-2-insulation-mounted.png`
- `shots/race-switch-3-back-to-summary.png`
- `shots/race-switch-4-after-late-thermal.png`
- `shots/slow-open-0-summary.png`
- `shots/slow-open-1-loading-background-readable.png`
- `shots/slow-open-2-thermal-top.png`
- `shots/slow-open-3-thermal-bottom.png`
- `shots/style-trace.png`
- `shots/waterfall.png`

## 6. 复现方式

```bash
# 1) 安装取证依赖（仅 puppeteer-core，复用系统 Chrome，不下载浏览器）
npm install
# 2) 生成拆分前对照产物（把同一套解释源码拼成单体 all.css/all.js）
node tools/build-legacy.mjs
# 3a) 直接人工体验
node tools/server.mjs
#   打开 http://127.0.0.1:8123/          拆分版试验台（控制台可调延迟、可跑竞速剧本）
#   打开 http://127.0.0.1:8123/legacy/    拆分前对照版
# 3b) 一键自动取证（自动拉起服务器、驱动真实 Chrome、重生成 evidence/）
node tools/collect-evidence.mjs
```

人工验证要点：拆分版页面顶部「试验控制台」可分别设置两个解释包的资源延迟（毫秒），点「执行竞速剧本」即可在真实浏览器复现 A 慢→切 B→退回摘要；DevTools Network 可见 `?delay=` 分块瀑布，Console 中 `__BENCH_TRACE__.events` 有完整事件流。

## 7. 设计要点小结（为什么晚到资源串不了样式）

1. **物理拆分**：摘要首屏只有 `base.css`；两套解释的 CSS/JS 是独立文件，URL 级按需加载，首屏不下载、不解析。
2. **作用域隔离**：解释 CSS 每条选择器都挂在 `[data-explain-panel="<kind>"]` 根下（Chrome CSSOM 审计可逐条核验），与 `sum-*` 摘要类名零交集；即使旧包样式晚到，文档中也没有可命中的摘要元素。
3. **会话令牌**：`app.js` 用单调递增 `seq` 标识每次打开/关闭；资源 Promise resolve 后先校验 `seq === sessionSeq && activeKind === kind`，过期结果只记事件、绝不挂载。
4. **卸载即清理**：退回摘要清空抽屉容器，解释面板 DOM 移除；已加载模块保留缓存，再次打开瞬时重建。
5. **可观测**：页面内 MutationObserver 记录 head 样式表增删，100ms 探针记录关键计算样式，采集器用 CDP 权威录制网络与 `CSS.styleSheetAdded`，并以截图固化视觉证据。
