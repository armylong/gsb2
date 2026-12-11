# 校准记录谱系检视台（Lineage Inspector）

用 TypeScript + Vite + Canvas 实现的**本地**谱系检视台，用来浏览成批校准记录：
- 冷开只加载摘要列表（12,000 条固定记录），常规用户全程只看摘要；
- 偶尔展开右侧关系画布，沿 4 类类型化关系边追查、折叠/展开分支、交叉跳回摘要；
- 所有选择/路由/持久化都以**稳定标识 `id`** 为唯一键，同名记录、近似标识不会串选；
- 关系图代码、样式、布局 Worker、关系数据全部按需加载，关闭图形即彻底回收；
- 内置真实浏览器（系统 Chrome + CDP）性能/一致性/竞态实测脚本，产出可复跑的报告。

技术栈：TypeScript 5（strict）、Vite 7、原生 Canvas 2D、Web Worker、Playwright Core（驱动本机 Chrome，不下载浏览器）、Vitest（单元测试）、Node 内置静态服务器（实测脚本自带）。

## 快速开始

```bash
npm install
npm run gen-data     # 生成固定数据集到 public/data/（已随仓库提供，种子固定可复现）
npm run dev          # 开发服务器（默认 http://localhost:5173）
npm test             # Vitest：身份/筛选代次/状态校验/固定数据不变量，23 个用例
npm run build        # tsc --noEmit 类型检查 + 生产构建（prebuild 会重新生成数据）
npm run preview      # 预览 dist（http://localhost:4173）
npm run perf         # 构建 + 真实浏览器实测，生成 reports/perf-report.{json,md} 与截图
```

`npm run perf` 会启动脚本内置的零依赖静态服务器托管 `dist/`，用 Playwright Core 启动
`/Applications/Google Chrome.app`（找不到时回退到 Playwright 缓存的 Chromium），
跑完冷开指标、5 轮图形开关、身份往返、非法链接与竞态探针；任一硬断言失败则退出码非 0。

## 需求与实现对照

| # | 要求 | 实现位置与验证 |
| --- | --- | --- |
| 1 | 摘要按稳定标识直达；图形交叉跳转、折叠、返回摘要；保存有效状态 | hash 路由 `#/r/<id>`（摘要直达）/ `#/g/<id>`（图形直达），见 `src/core/state.ts`、`src/core/router.ts`；图形节点卡片「在摘要中定位」、徽标展开/折叠、「← 返回摘要」；状态写 localStorage 并在恢复时逐条用 `RecordIndex` 校验，失效 id 丢弃并提示（`validateState`）。浏览器实测 4 次往返全部一致 |
| 2 | 冷开摘要不请求/运行图形资源；展开后摘要输入持续可用 | 入口 `src/main.ts` 只静态加载 `index` + `app-core` + 摘要 CSS/records.json；图形经 `await import('./graph/graph-entry')` 懒加载，graph chunk / graph CSS / `graph-worker` chunk / `relations.json` 全部在首次展开时才请求。实测冷开图形请求=0、Worker=0；图形打开期间 `SPRT` 筛选真实命中 1000 条且图形焦点不变 |
| 3 | 快速替换筛选或关闭图形时，迟到结果不改当前视图 | 筛选管线 `src/core/filter.ts` 用单调 generation + 分块边界检查，旧运行抛 `StaleRunError`，视图另有 `ViewCommitGuard` 双保险；图形侧 `GraphController.viewGen` 丢弃过期 Worker 回复；关闭即 `worker.terminate()` 并使在途加载令牌失效。实测 8 路重叠筛选 7 路作废、UI 连换 8 次后视图=最后条件；快速 5 次焦点切换丢弃 4 条过期回复 |
| 4 | 同名节点、近似标识、大量关系下进出选中一致 | 全部选择只认 canonical `id`（`src/core/identity.ts`），name/legacyCode 仅用于搜索；固定数据内置 10 条完全同名的 SPRT 记录（A=`CAL-000013`、B=`CAL-000018`）与近似对 `CAL-000123/CAL-001230`、`CAL-000427/CAL-004270`；详情面板列出同仪器 10 次校准的稳定 id  chips。实测 A/B 各自「摘要→图形→返回→再进入」选中不变 |
| 5 | ≥1 万固定节点；真实浏览器记录首次可操作时刻与图形资源字节；多轮开关后后台开销回落 | `scripts/generate-dataset.mjs`（种子 50213）生成 **12,000 节点 / 34,231 条边**；`scripts/measure-perf.mjs` 用 CDP 记录 TTI 标记、FP/FCP、Network 字节、LongTask、CDP `TaskDuration`、Worker 目标与堆；5 轮开关后 Worker created/terminated=5/5、空闲 3s 任务 Δ 从冷开 6.6ms 降到 0.38ms（0.06×）、0 长任务。报告见 `reports/perf-report.md` |

## 目录结构

```
scripts/
  generate-dataset.mjs      确定性生成 public/data/records.json 与 relations.json（含身份陷阱锚点）
  measure-perf.mjs          真实浏览器实测 + 断言 + 报告/截图产出
src/
  main.ts                   应用装配：启动摘要、hash 路由、GraphLauncher 懒加载器、__LINEAGE__ 探针 API
  styles.css                外壳/摘要/详情/响应式/深色令牌
  core/
    types.ts                领域模型（CalibrationRecord / RelationEdge / 4 类关系）
    identity.ts             稳定 id 索引、同名/同仪器分组、查询分词、近似 id 距离
    relations.ts            关系类型色板/线型（dataviz 校验色槽）与状态色
    data.ts                 摘要数据加载（冷开）；loadRelations 仅被 graph 模块引用
    filter.ts               分块异步筛选管线 + 代次守卫 + 视图提交令牌
    state.ts                ConsoleState、hash 编解码、localStorage 校验
    store.ts                单一状态仓库
    router.ts               hash 路由与 history 镜像
    perf.ts                 marks / LongTask / 资源字节 / Worker·RAF 计数器
  summary/
    virtual-list.ts         定高虚拟列表（12000 行只挂可视窗口，id→index 定位）
    summary-view.ts         筛选控件、行模板、详情面板、同名 chips、事件委托
  graph/
    graph-entry.ts          动态 import 边界（挂载 GraphController）
    graph-controller.ts     图形会话装配：数据/Worker/Canvas/图例/节点卡片/状态回调
    graph-canvas.ts         Canvas 2D 渲染与交互（相机、命中、箭头、徽标覆盖层、按需 RAF）
    graph-worker.ts         全量边索引、有界邻域遍历、分层+力导向布局（Worker 线程）
    graph-client.ts         Worker 生命周期与请求/回复路由，terminate 回收
    protocol.ts             主线程↔Worker 消息协议
    graph.css               图形模块样式（随 graph chunk 懒加载）
test/                       Vitest：identity / filter / state / dataset 共 23 用例
reports/                    实测产物（perf-report.json/md、截图）
public/data/                固定数据（生成器产物，已在仓库中）
```

## 关键设计说明

### 身份：为什么不会“选成同名的另一条”

旧实现的典型缺陷是用展示名或过滤后的行号当选中键——同一台仪器的 10 次周期校准
展示名完全相同（数据里还有约千条同型号同名记录），返回列表后按名回查就会落到另一条。
本项目中：

- `CalibrationRecord.id`（`CAL-000001`…）是唯一 canonical 键，路由、store、
  虚拟列表选中、图形焦点、localStorage、hash 全部只用它；
- `name`、`legacyCode`（含 `JL-CAL-...` 近形旧编号）只进入搜索 haystack；
- `RecordIndex` 同时维护 `id → record`、`name → ids`、`instrumentId → ids`，
  详情面板把“同仪器的 10 次同名记录”渲染成带稳定 id 的 chips，由用户显式跳转，
  程序从不自动择一；
- 恢复持久化/打开外部 hash 时，任何不在索引中的 id 一律丢弃并 toast 提示。

### 拆包与冷开成本

Vite `manualChunks` 把 `src/graph/**` 归到独立 `graph` chunk（Worker 单独产物），
`src/core` 与 `src/summary` 归 `app-core`，入口 `index` 只负责装配。
冷开 HTML 仅预载 `index` + `app-core` + 摘要 CSS；首次展开才发生：

```
import('./graph/graph-entry')        → assets/graph-*.js      (~24 KiB)
                                     → assets/graph-*.css     (~7.2 KiB)
new Worker(graph-worker.ts)          → assets/graph-worker-*.js (~3.8 KiB)
fetch('data/relations.json')         → 4,256,737 B（34,231 边）
```

摘要数据 `records.json`（12,000 条，约 5.26 MiB）是摘要视图本身必需的；
冷开的 JS/CSS 外壳合计约 46 KiB（未压缩口径），实测 TTI 约 80–120 ms（本机无头 Chrome）。

### 竞态：三代守卫

1. **筛选管线代次**：每次 `run` 取单调 `gen`，1500 条分块、块间让出事件循环；
   旧运行在块边界发现代次变化即抛 `StaleRunError`，不产生结果；
2. **视图提交令牌**：`SummaryView` 每次筛选取新 `ViewCommitGuard` token，
   即使拿到异步结果，token/gen 任一过期也不写列表；
3. **图形会话代次 + 生命周期令牌**：`GraphController.viewGen` 丢弃过期 Worker 回复；
   `GraphLauncher.token` 让“动态 import 还没回来就关闭/重开”的挂载放弃；
   关闭时 `worker.terminate()`、取消 RAF、断开 ResizeObserver、移除 DOM 与监听。

渲染循环是**按需一帧**：只有数据/相机/悬停变化才调度一个 RAF，静止时没有动画循环，
实测计数器可核对 RAF 不持续增长。

### 大图可用性

Worker 持有全量 34k 边索引，但每次只计算**有界邻域**：默认焦点的直接邻居（第 1 层），
用户点击 `+N` 徽标把节点加入 `expanded` 后才向下展开，单节点最多扩 60 邻居、
全图上限 260 节点、深度上限 4；布局为分层初排 + 110 次力导向收敛（在 Worker 内，
实测计算+布局个位数毫秒），并以旧坐标暖启动减少折叠跳动。Canvas 按 DPR 适配、
命中热区按缩放补偿，折叠徽标是真实 HTML 按钮（可点击、有 aria-label）。

### 状态保存

- 高频变化（搜索词、选中行、相机）用 `history.replaceState` 镜像 hash，不污染历史栈；
- 摘要↔图形模式切换用 `location.hash` 推入历史，浏览器前进/后退由 `hashchange` 统一走 `applyRoute`；
- localStorage 保存最近有效状态；`validateState` 校验 id 存在性、批次枚举、相机范围、
  关系类型白名单；无效部分进入 `recovered` 并提示。

## 实测结果（最近一次 `npm run perf`，详见 `reports/perf-report.md`）

> 数值随机器负载小幅波动；以脚本当次产出的 `reports/perf-report.json` 为准。

- 冷开摘要首次可操作时刻：**约 81–114 ms**（FCP 约 36–56 ms，1440×900 无头 Chrome、CDP 禁缓存、localhost 生产构建）；
- 冷开图形相关请求：**0**；冷开 Worker：**0**；
- 首次展开图形资源合计磁盘 **4,291,550 B（约 4191 KiB）**：`graph.js` 23,834 B、`graph.css` 7,228 B、
  `graph-worker.js` 3,751 B、`relations.json` 4,256,737 B（CDP 口径合计 4,288,440 B）；
- 5 轮开/关（每轮含展开/折叠/筛选/快速焦点等交互）后：Worker 创建 5 / 终止 5 / 存活 0；
  关闭后 3s 空闲窗口 CDP `TaskDuration` 增量 0.38 ms，冷开基线 6.63 ms（比值 0.06），
  两轮窗口均 **0 个 LongTask**；
- 身份往返 A/B、近似标识对、刷新恢复、非法 hash 回退、8 路筛选竞态、UI 连换、
  图形快速焦点竞态、页面零错误：**21 项浏览器断言全部通过**；另有 23 个 Vitest 用例通过。

截图：`reports/screenshot-cold-summary.png`（冷开摘要）、
`reports/screenshot-graph-round1.png`（首轮图形）、
`reports/screenshot-identity-sameNameA/B-graph.png`（同名记录各自的图形焦点）、
`reports/screenshot-graph-dark.png`（深色主题）。

## 备注

- 数据生成器使用固定 PRNG 种子且输出按 id 排序，重复执行得到同一份 `public/data/*.json`；
  若修改生成逻辑，重新 `npm run gen-data` 并重新跑 `npm run perf` 即可。
- 实测脚本默认使用系统 Google Chrome；在无 Chrome 的机器上会自动回退到
  `~/Library/Caches/ms-playwright` 下的 Chromium（其他平台可改 `CHROME_CANDIDATES`）。
- 应用为纯本地静态产物，无后端、无外部网络依赖（字体使用系统字体栈）。
