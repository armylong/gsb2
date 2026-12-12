# 山谷音乐节联排 · 前场提示牌与双语注释复核（本地生产构建）

面向音乐节联排的两块屏：**前场只读屏**只保留下一段提示牌，并可独立查看长节目单与当前提示；
**导演联排视图**按「场次 + 语言」按需加载双语注释，同一场可切换中文 / English / 双语对照，
两种语言用同一套稳定行 id 对齐，换语言、长行折行、迟到内容到位都能定位到同一条发言；
复核位置（场次 / 语言 / 文本行）持久化，重开原样恢复，迟到或失败的旧响应永远不会上屏。

全部为本地运行：Node 零运行时依赖服务器 + 原生 ES 模块前端（esbuild 生产压缩），
不使用任何网络字体（系统中文黑体栈，字体传输为 0），用本机 Chrome 做真实浏览器复核与回放。

## 快速开始

```bash
npm install        # 仅开发依赖：esbuild、playwright-core（驱动系统 Chrome，不下载浏览器）
npm run gen:data   # 可选：由 data/source.mjs 重新生成 src/data 下的节目单与 15 个语言 chunk
npm run build      # 生产构建 -> dist/（含 110KiB 首屏预算硬门槛）
npm run serve      # 生产服务器 http://127.0.0.1:4173 （gzip、缓存头、JSONL 访问日志）
```

打开：

- 前场屏（只读）：<http://127.0.0.1:4173/foh/>
- 导演联排视图：<http://127.0.0.1:4173/rehearsal/>
- 本地导航页：<http://127.0.0.1:4173/>

一键自检（构建 + CDP 体积实测 + 全部交互/竞态/失败链路 + 三个回放样例）：

```bash
npm run verify     # 报告 logs/verify-report.txt，机器结果 reports/verify-result.json
```

可重放的慢速 / 失败 / 缺稿样例：

```bash
npm run replay                 # 三个样例全部重放，产物在 samples/traces/
npm run replay:slow            # s03 英文注释迟到 6 秒（含逐帧 3px 测量）
npm run replay:failure         # s04 英文首次 500，重试成功（500→200）
npm run replay:missing         # s05 英文 404 尚未到稿
```

手动注入场景（然后用浏览器打开联排页，右下角「对照探针」实时看请求/可见行/存档）：

```bash
npm run serve -- --scenario slow-arrival      # 或 failure-retry / missing-language
# 也可用环境变量：SCENARIO=failure-retry PORT=4173 npm run serve
```

## 需求与交付证据对照

| 题面要求 | 实现 | 真实证据 |
| --- | --- | --- |
| 1. 本地生产构建；前场页独立查看长节目单及当前提示；联排同场两种语言，换语言定位对应发言 | `build.mjs` 产出两个独立入口 `dist/foh/`、`dist/rehearsal/`；前场页默认「下一段」提示牌，可切「长节目单」查看全部 8 场与每场提示；联排页 `中文 / English / 双语对照` 三模式；双语 chunk 每行共用 `s03-l09` 这类稳定 id（生成时自检 zh/en id 序列完全一致），切换语言按 id 定位并把该行放回同一阅读偏移 | `npm run verify` 第 2/3 节；`samples/traces/slow-arrival.md` 断言 14–16 |
| 2. 注释未到时切场或关掉重开，旧内容不出现；保存的复核位置重开仍对应原场次、语言、文本行 | 每次选择推进 `viewSeq` 纪元；响应落地时纪元过期只写缓存、**绝不触发阅读区渲染**；切换选择时同步重建阅读区，旧场次 DOM 立即移除。复核位置只存 `{sceneId,lang,lineId}` 于 `localStorage`（`festival-rehearsal:review:v1`），重开按身份请求对应 chunk 并定位 | verify 第 4 节竞态：s02 慢响应落在切到 s04 之后，`reader` 始终是 s04、s02 行 0 个、请求记录 `applied=false`；三个样例的「重开恢复」断言（如 slow 恢复 `s03/zh/s03-l09`，行顶 190.25px） |
| 3. 一份语言未到，前场提示和另一份文本仍可操作；延迟内容到位后当前句位置偏差 ≤3px；长行折行仍找到同一发言 | 每个 `场次+语言` 独立请求、独立状态（loading/ready/error/missing）；双语对照中已到语言正常阅读，未到语言显示骨架/错误/缺稿与重试；异步提交前后用同一行 id 做同步滚动锚定补偿（绘制前修正 `scrollTop`，残差回读）。长行用 Range 行盒计数验证折行，定位永远走 `[data-line-id]` | slow 样例：s03/en 迟到使锚点行自然位置下移 **257.23px**，补偿后残差 **0.23px**；独立 rAF 逐帧 369 帧最大偏离 **0.24px**；长行折成 4 个行盒；failure 样例重试到位 Δ=0.16px |
| 4. 只读前场冷开首屏脚本+字体实际传输 ≤110KiB；联排数据展开时按当时场次和语言传输 | 前场入口仅 8.46KiB 未压缩 JS（gzip 3.11KiB）+ 9.01KiB CSS；**无 `@font-face`/字体请求**；`scripts/budget.mjs` 用真实 Chrome CDP `Network.loadingFinished.encodedDataLength`、冷上下文+禁用缓存实测 Script 3.36KiB + Font 0 = **3.36KiB**。联排页打开只请求默认当前场 `s03.zh.json`；点 s01 才请求 `s01.zh`，切 English 才请求 `s01.en`；双语模式才并发该场两份 | `reports/budget.json`；verify 第 1/3 节请求路径断言；trace 的「数据请求瀑布」 |
| 5. 交付可重放的慢速和失败样例，能从真实页面对照请求对应的场次、当前可见行和保存的复核位置 | `samples/scenarios.json` 定义慢/500 重试/404 规则，服务器按规则注入；`scripts/replay.mjs` 为每个样例起独立服务+独立 Chrome 上下文（录 HAR），驱动真实页面操作，产出 `<case>.json`（全量断言/检查点/网络/像素）、`<case>.md`（**请求↔场次语言↔可见行↔复核位置对照表**）、`<case>.har`。页面右下角「对照探针」实时显示同样四类信息，并暴露 `window.__FOH__` / `window.__REH__` 快照 API | `samples/traces/{slow-arrival,failure-retry,missing-language}.{json,md,har}`：22/22、14/14、12/12 断言全过 |

## 目录

```
data/source.mjs              唯一内容源：8 场节目 + 每行 [id, 说话人, 中文, English]
scripts/gen-data.mjs         生成 src/data/program.json 与 src/data/scenes/<id>.<lang>.json（含 id 对齐自检）
src/data/                     生成的运行期数据（已提交，构建拷贝到 dist/data）
src/shared/
  netlog.js                   请求追踪（URL 解析场次/语言、订阅记录）+ 带追踪 fetch
  review.js                   复核位置 localStorage 读写与形状校验
  anchor.js                   行定位、参考线当前行、渲染前后滚动补偿、像素偏移测量
src/foh/                      前场只读页：index.html 模板 / foh.css / main.js
src/rehearsal/                导演联排视图：index.html 模板 / rehearsal.css / main.js
build.mjs                     esbuild 双入口生产构建、HTML 注入、数据拷贝、110KiB 预算门槛
server/serve.mjs              生产静态服务 + 数据通道 + 场景注入 + JSONL 访问日志 + /__requests
samples/scenarios.json        slow-arrival / failure-retry / missing-language / race-stale 规则
samples/traces/               已录制的重放产物（json 对照报告 + md + har）
scripts/lib/harness.mjs       起服务/启 Chrome/网络收集/对照记录工具
scripts/cases/*.mjs           三个样例的真实页面剧本
scripts/replay.mjs            样例重放器（npm run replay*）
scripts/budget.mjs            CDP 110KiB 预算测量（npm run budget）
scripts/verify.mjs            一键完整复核（npm run verify）
logs/server-access.jsonl      每次请求的实际传输字节/状态/场景（运行期产物，不入库）
reports/budget.json           最近一次 CDP 预算实测
reports/verify-result.json    最近一次 verify 的机器结果
```

## 关键机制说明

**稳定行身份，而不是下标或像素。** 双语 chunk 的行 id 在内容源里就成对定义
（`s03-l09` 在 `s03.zh.json` 与 `s03.en.json` 中指向同一条发言）。
语言切换、长行折行、窗口宽度变化都只改变排版，定位永远是
`querySelector('[data-line-id="s03-l09"]')` + 滚动对齐。

**纪元守卫 + 派生渲染。** 阅读区 HTML 完全由「当前选择 + 各 chunk 状态」派生。
每次切场/切模式 `viewSeq++`；chunk 响应回来时若纪元已过期，只更新缓存和侧栏状态点，
不调用阅读区渲染。即使旧响应晚到（verify 用路由把 s02/zh 放慢 2.6s 后切到 s04），
旧内容也没有任何上屏路径；探针里该请求会标成橙色「迟到·未上屏」。

**3px 锚定补偿。** 每次阅读区重渲染前记录锚点行相对滚动容器视口顶的 y；
`innerHTML` 重建并同步布局后，在同一任务内修正 `scrollTop`（浏览器尚未绘制），
再回读残差。慢样例中英文 chunk 一次性让锚点下方/上方行高累积变化 257px，
补偿后残差 0.23px；回放器另外在页面里跑 rAF 逐帧采样，独立验证提交瞬间最大偏离 0.24px。

**部分可用与失败恢复。** 三种语言状态独立：loading 显示骨架（保留行结构），
error 显示原因与重试（路由/服务端可注入 500，样例第一次 500、重试 200），
missing（404）显示「尚未到达」。任一语言未到都不阻塞：前场页是独立入口、
只依赖 `program.json`；已到语言可滚动、点击定位、按 `M` 或行首 ⚑ 标记复核位置。

**体积口径。** 需求只约束前场冷开的「脚本 + 字体」实际传输。本项目零网络字体；
服务器对文本开 gzip；CDP 按资源类型汇总 `encodedDataLength`。
CSS/HTML/节目单数据的体积在 `reports/budget.json` 的 `cdpByType` 中一并公开，
便于按更宽口径复核（即使把样式与数据都算上，首屏也仅约 10KiB 量级）。

## 如何阅读一份回放对照

打开 `samples/traces/slow-arrival.md`（或现场 `npm run replay:slow` 重新生成）：

1. **对照表**每一行把一个阶段的真实请求（`#7 s03/en → 200 · 11ms`）、
   当时当前可见行（`s03-l09（顶偏移 210.2px）`）、保存的复核位置（`s03 / zh / s03-l09`）并列；
2. **断言明细**给出每条验收点的实测值；
3. **关键测量**给出像素漂移与补偿前后坐标；
4. **数据请求瀑布**来自浏览器真实网络记录；同名 `.har` 可导入 Chrome DevTools 重看请求/响应；
5. `.json` 含完整检查点快照（`window.__REH__.getSnapshot()` 的序列化）与全部网络记录。

也可以在手动场景下直接用页面右下角探针，或在 DevTools 控制台调用：

```js
window.__REH__.getSnapshot()          // 场次/模式/锚点/复核存档/chunk 状态/请求流水/指标
window.__REH__.selectScene('s03')      // 真实走一遍切场
window.__REH__.setMode('both')         // 切换语言模式
window.__REH__.placeLine('s03-l09', 190)
window.__REH__.pinLine('s03-l09', 'zh')
localStorage.getItem('festival-rehearsal:review:v1')
window.__FOH__.getState()              // 前场页状态（含已请求的 scenes chunk 列表，应为空）
```

## 复现环境

- Node.js ≥ 20（开发验证用 v22.23.5），macOS + 系统 Google Chrome（Playwright 1.66 驱动 `channel: 'chrome'`；
  无系统 Chrome 时回退 Playwright 自带 Chromium）。
- 无外部服务、无数据库、无网络字体、无前端框架；`npm install` 仅装构建/测试工具。
- 数据为虚构的「山谷音乐节 2026 冬日联排」样例，内容可在 `data/source.mjs` 修改后 `npm run gen:data && npm run build`。
