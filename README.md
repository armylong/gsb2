# 拆包闪动验证小工具（可重放样稿）

针对“工程说明页做过拆包、终态截图对得上，但小模块延后加载时用户一进来会看到空行/布局闪一下”的问题，
本仓库提供一套**本地可重放**的样稿与验证工具：

- 一个真实的工程说明页样稿：P-203 循环水泵检修作业指导书，包含**静态检修流程文本**（6 个可展开步骤）、
  一个**可点击打开的零件示意 SVG**（8 个编号热点 + 零件清单 + 说明卡），覆盖**窄屏 390×844**、
  **慢资源（零件 chunk 固定延迟 1600ms）**、**多次展开操作**。
- 三个可复现构建：
  - `baseline`：拆包前单包构建（ui + 零件模块 + 入口拼成一个 `app.js`，末尾经典脚本同步渲染，首帧即终态）；
  - `split-bad`：朴素拆包（原生 ESM 动态 `import('./parts-diagram.js')`），挂载点 `#parts-slot` 初始为空、
    无预留高度，慢 chunk 到达后整块插入 → 首屏出现空行/跳动；**终态与另外两个构建像素级一致**；
  - `split-fixed`：同样拆包、同样慢，但槽内放置与终态**同栅格、同 `aspect-ratio`、同行高**的骨架
    （并直接写出 8 个零件名称，慢资源时仍可阅读），预留高度与终态严格相等 → 无布局位移，同时保留拆包的首屏 JS 收益。
- 一个基于 `puppeteer-core` 驱动**本机真实 Google Chrome（CDP）**的采集/分析/报告流水线：
  同一操作脚本在 3 构建 × 2 视口上运行，截取 25 张带页面时钟的视口截图，
  保存请求记录、Resource Timing（字节/时间）、LayoutShift（含 `hadRecentInput` 与节点前后矩形）、
  100ms 关键区域几何采样；自动做跨构建终态像素比对、异常前后/操作前后 diff，并生成可离线打开的 HTML 报告。

## 快速开始

```bash
npm install        # 仅安装 puppeteer-core（不下载浏览器）、pngjs、pixelmatch
npm run replay     # 构建 → 起慢资源服务器 → Chrome 采集 → 分析/比对/判定 → 生成报告
open artifacts/report/index.html
```

`npm run replay` 结束时会打印 12 项自动判定的 PASS/FAIL 与总体结论；全部通过时退出码为 0。
本次随仓库验证的运行结果（每次 replay 会生成新的 `artifacts/runs/<runId>/`）：

| 视口 | 构建 | 零件挂载 t | FCP 后可见 CLS | 流程区初始位移 | 终态像素差异 |
| --- | --- | --- | --- | --- | --- |
| 桌面 1280×800 | baseline | ~26ms（同步） | 0 | 0 px | — |
| 桌面 | split-bad | ~1636ms | **0.152** | **426 px** | 0.0000%（vs baseline） |
| 桌面 | split-fixed | ~1634ms | 0 | 0 px | 0.0000%（vs baseline） |
| 窄屏 390×844 | baseline | ~11ms（同步） | 0 | 0 px | — |
| 窄屏 | split-bad | ~1633ms | **0.432** | **666 px** | 0.0000%（vs baseline） |
| 窄屏 | split-fixed | ~1639ms | 0 | 0 px | 0.0000%（vs baseline） |

首屏入口 JS 传输量：baseline 单包 **13174 B**；两个拆包构建入口仅 **3060 B**，
延后的 `parts-diagram.js` **11187 B** 在 ~1.63s 到达（首屏入口 JS 减少约 77%）。
用户主动展开阶段的位移与首屏拆包闪动在报告中按阶段/`hadRecentInput` 完全分开。

> 像素比对要求同一台机器、同一 Chrome、同一字体栈与 1:1 缩放（样稿只用系统中文字体）。
> CLS、几何位移、请求时间/字节等结构指标不依赖像素，可跨机器复现。

## 分步手动回放

```bash
npm run build                 # 生成 dist/{baseline,split-bad,split-fixed}
npm run serve                 # http://127.0.0.1:8123/ （索引页可点进三个构建；chunk 延迟 1600ms）
# 手动在 Chrome 打开：
#   http://127.0.0.1:8123/baseline/index.html
#   http://127.0.0.1:8123/split-bad/index.html
#   http://127.0.0.1:8123/split-fixed/index.html

# 另开终端，对运行中的服务器采集（输出到自定义目录）：
npm run capture -- --base http://127.0.0.1:8123 --out artifacts/runs/manual
npm run analyze -- --run artifacts/runs/manual
npm run report  -- --run artifacts/runs/manual   # 或 npm run report（读 artifacts/latest.json）
```

可调参数：

- `SLOW_MS=2500 npm run replay`：修改零件 chunk 的服务端固定延迟（默认 1600ms）。
- `PORT=8124 npm run serve`：修改手动服务器端口。
- `CHROME_PATH=/path/to/Chrome npm run replay`：指定 Chrome/Chromium 可执行文件
  （默认依次尝试 macOS Google Chrome、Canary、`/usr/bin/google-chrome`、`/usr/bin/chromium`）。
- 视口与操作脚本在 `tools/capture.mjs` 的 `VIEWPORTS` 与 `runScenario()` 中，可按需扩展。

## 仓库结构

```
sample/src/                     样稿源码（与构建产物分离）
  index.html                    检修流程文本（静态 HTML）+ 零件槽挂载点 + 构建占位符
  styles.css                    三种构建共用终态样式；骨架与真实模块共用同一栅格度量
  main.js                       入口；@@PARTS_BOOT@@ 标记块是拆包接缝（baseline 构建时替换为同步渲染）
  ui.js                         全部展开/收起 + 步骤 toggle 埋点（步骤本身是原生 <details>）
  parts-diagram.js              被延后的小模块：PARTS 数据 + SVG 剖视示意图 + 热点/清单/说明卡
tools/
  build.mjs                     生成三个变体；含一个只覆盖本样稿 ESM 子集的极小打包器
  server.mjs                    静态服务器 + /parts-diagram.js 确定性延迟 + 变体索引页
  capture.mjs                   Puppeteer 采集：探针注入、时间轴截图、统一操作脚本、证据落盘
  analyze.mjs                   事件归一化、几何跳变、CLS 阶段拆分、资源汇总、像素 diff、12 项判定
  report.mjs                    生成 artifacts/report/（index.html + report-data.js + report-app.js + SUMMARY.md）
  report-app.js                 报告前端（原生 JS，离线可用；时间线 SVG / 胶片灯箱 / 过滤 / 比对）
  run-all.mjs                   一键流水线
artifacts/
  latest.json                   最近一次 replay 的 runId
  runs/<runId>/<variant>/<vp>/
    manifest.json               截图清单（含页面时钟 t）、探针事件、网络日志、阶段边界、视口、Chrome 版本
    probe.json                  Resource Timing / Paint / 100ms 几何采样
    shots/NNN_t<ms>_<trigger>.png
  runs/<runId>/compare/         终态跨构建 diff、异常前后 diff、actions/ 操作前后 diff
  report/                       可直接打开的报告（图片为 ../runs/<runId>/ 相对路径）
```

## 采集如何与事件对齐

- 所有页面内时间使用 `performance.now()`（以导航起点为 0）；每张截图文件名与 `manifest.shots[].tPage`
  记录按下快门前的页面时钟；探针事件、LayoutShift `startTime`、几何采样、Resource Timing 同一时钟。
- 截图分两段：首屏阶段按目标时刻密集打点（0–1400ms 每 200ms，1500–2600ms 每 100ms，覆盖
  1600ms 延迟 chunk 的到达前后）；随后在挂载稳定后拍 `settled` 初始终态。
- 用户阶段对三个构建执行**完全相同**的操作：展开步骤 2 → 展开步骤 4 → 点击 SVG 3 号热点 →
  点击“全部展开”，每步后截图；阶段边界写入 `manifest.phases`。
- 探针在 `evaluateOnNewDocument` 中早于页面脚本安装：
  - `PerformanceObserver('layout-shift')`：记录 value、`hadRecentInput`、sources 节点描述与前后矩形；
  - 100ms 采样 `#parts-slot / #procedure-section / #acceptance-section ...` 的视口矩形与 scrollY，
    分析时换算为**文档相对 top**，避免把用户滚动误判为布局位移。

## 报告如何回答五个要求

1. **样稿要素**：检修流程 6 步静态文本（工具/扭矩/验收）、可点击零件 SVG 与说明卡、
   桌面+窄屏视口、服务端慢资源、4 次用户展开/点击操作。
2. **两个（实为三个）构建与正确终态**：`baseline` 与 `split-bad`（外加修复版 `split-fixed`）；
   报告第六节给出 `settled` 与用户操作终态的三方截图与 pixelmatch diff，本运行全部为 0 差异。
3. **多点对齐截图 + 视口/请求/位移记录**：第四节胶片与灯箱（可叠加区域框、键盘翻页）；
   第三节时间线把请求条、挂载标记、CLS 事件、几何曲线、截图刻度画在同一 t 轴；
   原始记录在每个场景的 `manifest.json` / `probe.json`。
4. **定位异常区域与时段、单独看用户展开**：时间线“异常窗口 ±260ms”高亮 + 挂载前后配对图与
   diff 包围盒；事件表可按“全部 / 仅首屏加载 / 仅用户展开”过滤，首帧前记账的 CLS 用灰色
   “首帧前记账”区分；第五节是用户操作专区（操作前后配对、diff 率、`hadRecentInput` 记录、
   用户阶段几何位移）。
5. **修复版与收益核对**：`split-fixed` 在相同慢资源下几何跳变 0、FCP 后可见 CLS 0、
   骨架含可读零件名；指标表与判定项同时给出首屏入口 JS 字节、延后 chunk 字节与到达时间，
   证明拆包收益保留。

## 判定口径（`tools/analyze.mjs`）

- 复现：`split-bad` 首屏（用户操作开始前）`#procedure-section` 文档 top 最大跳变 ≥ 80px
  或 FCP 后可见 CLS ≥ 0.05。
- 稳定：`baseline` / `split-fixed` 首屏文档 top 跳变 ≤ 4px 且 FCP 后可见 CLS ≤ 0.02。
  - 注：Chrome 有时会把“首帧绘制前由 JS 注入模块”的初始布局实现记成一条 LayoutShift
    （时间 ≈ FCP、source 矩形退化、最早截图已是终态）。工具将其标为“首帧前记账”，
    不计入用户可见闪动；真实闪动以 FCP 100ms 之后的位移事件 + 几何阶跃 + 截图配对三方互证。
- 终态一致：同视口 `settled` 截图 baseline vs 两个拆包构建的 pixelmatch 差异率 ≤ 0.2%（本样稿为 0）。
- 资源收益：`split-fixed` 存在 >1KB 的延后 chunk，且首屏入口 JS 小于 baseline 单包的 70%。
- 无运行时错误：6 个场景无 pageerror、无失败请求、无 4xx/5xx（favicon 204 已在服务器处理并过滤）。

## 重新生成与清理

```bash
rm -rf artifacts/runs artifacts/report   # 清掉历史采集与报告
npm run replay                            # 完整重放
```

`dist/`、`node_modules/`、`tmp/` 均在 `.gitignore` 中；`artifacts/` 保留最近一次可直接查看的证据与报告。
