# 水清工具站 · 资源请求详情面板

给小工具站做的「资源请求详情面板」样例工程：用一个**水质说明页 + 交互检视页**还原题目里的真实场景——
打开浊度说明页、进入交互检视页、点一下「开始检视」之后，才有一个文件名只有内容哈希的脚本被另一段代码动态带进来，
它再继续带来结果样式和分析数据；光看文件名完全看不出用途。面板按 **Chrome 浏览器实际的触发关系（CDP initiator 链）**
展示依赖顺序、等待/失败状态、同一脚本的多个关联入口，以及「本次实际请求」与「取缓存」的分列。

仓库同时带两份用同一套源码构建的**生产包**：一份保留串联等待（legacy），一份是预加载 + 并行的改进产物（improved），
两版在面板里的查看操作完全一致。所有结论都由本机真实 Google Chrome 158 + 本地慢请求服务实测采集，
`traces/`、`screenshots/`、`docs/repro-report.md` 是已提交的证据；你也可以一条命令重新采集。

---

## 30 秒跑起来

需要 Node.js ≥ 22（用到内置 `fetch` / `WebSocket`，服务器与采集器**零运行时依赖**）和本机 Google Chrome（路径自动探测，也可用 `CHROME_BIN` 指定）。

```bash
# 1. 启动本地站点 + 慢请求 API + 面板 + CDP 桥（不需要 npm install）
npm start
# 打开 http://127.0.0.1:8090/            门户（所有入口）
#      http://127.0.0.1:8090/panel/      资源请求详情面板（默认读 legacy trace）
```

面板顶部可切「串联构建 legacy / 改进产物 improved」和「快照 Trace / 实时 Chrome」。
仓库已附带真实采集的 `traces/*.json`，所以直接打开面板就有完整数据；想自己复现证据见下文。

> 只看产物页面：
> - 串联构建说明页 <http://127.0.0.1:8090/legacy/explain/turbidity.html>
> - 串联构建检视页 <http://127.0.0.1:8090/legacy/inspect/index.html?indicator=turbidity>
> - 改进产物说明页 <http://127.0.0.1:8090/improved/explain/turbidity.html>
> - 改进产物检视页 <http://127.0.0.1:8090/improved/inspect/index.html?indicator=turbidity>

## 一键完整复现（真实 Chrome + 本地慢请求）

```bash
npm install        # 只有重新构建生产包时需要 esbuild；不装也能直接 npm start / npm run repro
npm run build      # 用 esbuild 把 src/site 构建成 builds/legacy 与 builds/improved 两份哈希产物
npm run repro      # 无头启动真实 Chrome，对两版执行相同的 7 步操作，生成 trace/截图/报告
npm test           # 6 组契约测试：路由、构建产物、trace 证据（串行链/缓存/500/sourcemap/两版对比）
npm run verify:panel   # 真实 Chrome 驱动面板做 25 项 E2E 断言并截图到 screenshots/panel/
npm run verify:live    # 真实 Chrome + SSE 桥的实时通道自检
npm run live       # 弹出有头真实 Chrome，自动打开面板(实时模式)+两版检视页，手动点按钮看实时面板
```

`npm run repro` 每版执行的操作序列（两版完全相同）：

1. 打开浊度说明页（冷启动，采集 `wq-common` 等真实请求）；
2. 点说明页 CTA 进入交互检视页（同一 `wq-common` 跨页第二次引用 → 缓存）；
3. 选「清河取水点」点「开始检视」（legacy 的 chunk→CSS→数据串行链 / improved 的预加载+并行）；
4. 点「高级比对」（另一段代码对同一核心 chunk 的第二个引用入口；同文档重复注入被浏览器脚本缓存复用）；
5. 选「废弃排污口」再检视（分析接口返回 500，面板保留失败态）；
6. 重新打开检视页（新文档，哈希 chunk/CSS 走缓存）；
7. 重开后再点「开始检视」（同一 chunk 的缓存引用 + 真实慢数据请求）。

产物：`traces/legacy.json`、`traces/improved.json`（面板数据源，含请求生命周期、CDP 触发栈、sourcemap 映射、触发边、关键路径分析）、
`traces/summary.json`、`screenshots/<build>/01..07-*.png`（真实页面截图）、`docs/repro-report.md`（用实测数字写的定位报告）。

## 实测结论（本机 Chrome 158，延迟 ×1；以下取仓库内最终一份 trace，抖动会让数字小幅波动）

| 指标 | legacy 串联构建 | improved 改进产物 |
| --- | --- | --- |
| 点击 → 首个可见结果（双 rAF 打点） | **4.01 s**（多次复现约 3.9–4.0s） | **1.68 s**（多次复现约 1.66–1.72s） |
| 点击轴关键路径 | `chunk-ZVEN4X6C.js` 1413ms → `inspect-panel-N2I2NQ45.css` 923ms → `/api/wq/analysis` 1638ms，相邻间隙约 1ms | 点击后只剩 `/api/wq/analysis` 1655ms |
| chunk / CSS 在 improved 中的位置 | 点击后才注入，且 CSS `onload` 后才发数据（严格串联） | HTML `<link rel=preload as=script>` 预载 chunk（1313ms）、`<link rel=stylesheet data-wq-panel-css>` 直链 CSS（922ms），页面加载阶段并行完成，点击前均已就绪 |
| 缓存分列 | `wq-common` 跨页 1 次真实 + 2 次缓存；chunk 主入口真实 + 重开引用缓存（transferSize=0） | 同样的跨页/重开缓存；preload chunk 首次为真实网络 |
| 失败可见 | 「废弃排污口」`/api/wq/analysis?sample=broken` → HTTP 500（约 700ms），树/瀑布/入口视图均红色保留 | 同左 |
| 总量 | 22 个请求 / 16 条触发边：实际网络 15、缓存 7、HTTP 错误 1 | 同结构（两版步骤序列与操作完全一致） |

也就是说，**首个可见结果之前的等待被定位到真实的三个串行请求**（legacy）：晚到的哈希脚本、它带来的样式、它带来的数据，
三段合计 3974ms，占首屏等待 4005ms 的约 99%；改进版把前两段移出点击关键路径并并行化，首屏等待降到只剩数据请求（约 1.65s）。
详见 `docs/repro-report.md` 与面板「首屏等待定位」视图（面板内两版对照表可直接切换查看）。

## 面板的四个视图

- **依赖顺序**：按 CDP `initiator` 调用栈 + sourcemap 映射推导的触发边渲染森林/缩进树（HTML 解析器 → 页面脚本 → 动态 chunk → CSS / 数据），
  跨步骤复用同一脚本实例时显示「跨步骤触发」上游芯片；等待中（实时模式流动条纹）、HTTP 错误/网络失败（红色）、缓存（斜纹+徽标）都有独立状态与图标文字。
- **瀑布时间线**：按步骤分块、以点击 t0 或导航起点为轴；条按资源类型着色（脚本蓝 / 样式橙 / 数据青，色板通过色觉校验），
  深色段表示 TTFB 等待；关键串行链有虚线波段与描边，缓存为斜纹零宽条，失败为红条；悬停看详情，点击打开抽屉。
- **多入口回查**：按 URL 归组同一脚本，逐次列出关联步骤/入口、源码级触发栈、本次是「实际请求」还是「取缓存」（耗时、transferSize、状态），
  组头给出实际/缓存/失败计数；底部「代码中的引用入口」台账列出主入口与「高级比对」第二入口（含同文档脚本复用、CDP 不产生新请求这一真实浏览器行为）。
- **首屏等待定位**：TTVR 大数字 + 结论 + 关键链分段图（每段真实耗时与间隙）+ 预加载资源 + 失败说明 + 两版对照表 + 真实截图灯箱。
- **详情抽屉**：完整 URL、状态/协议、RT 各阶段时序（DNS/TCP/TLS/TTFB/下载）、上下游关联芯片、映射回 `src/site/...` 的调用栈、
  缓存与体积分列、关键响应头（含 `X-WQ-Delay-Role`）。

面板也支持**实时模式**：`npm run live` 启动带 `--remote-debugging-port` 的真实 Chrome，服务端 `server/cdp-bridge.mjs` 自动挂载
URL 含 `/legacy/`、`/improved/` 的页面目标，把归一化 CDP 事件经 SSE 推给面板；手动点击时能看到请求先以「等待中」出现、再完成/失败。

## 目录结构

```
repo/
├── package.json              # 脚本；仅 esbuild 一个 devDependency（构建用）
├── README.md
├── src/site/                 # 站点源码（可读、带注释）
│   ├── index.html            # 工具站首页
│   ├── explain/turbidity.html# 普通水质说明页（浊度，含前往检视页 CTA）
│   ├── assets/site.css       # 站点浅色主题
│   ├── assets/wq-common.js   # 两页共用脚本（同一哈希产物、多处引用的主角之一）
│   └── inspect/
│       ├── index.html        # 交互检视页（两个触发入口 + 采样点 + 结果/比对/错误容器）
│       ├── app.js            # 检视页主入口（按钮接线、状态、链路日志）
│       ├── core-config.js    # 构建期注入的 chunk URL / 变体常量
│       ├── core-client.js    # 两个入口共用的核心加载调用
│       ├── loader.js         # 经典脚本注入器（不做去重，保留多次引用的真实行为 + entryRefs 台账）
│       ├── inspect-core.js   # 晚到的延迟核心 chunk：带来面板 CSS 与分析数据（legacy 串联 / improved 并行）
│       └── inspect-panel.css # 由核心带来的结果面板样式
├── tools/
│   ├── build.mjs             # esbuild 两变体构建：内容哈希、压缩、sourcemap、HTML 改写、manifest
│   ├── repro.mjs             # 真实 Chrome(CDP) 7 步采集 + 自检 + 报告生成
│   ├── live.mjs              # 一键起服务 + 有头真实 Chrome 演示
│   ├── verify-panel.mjs      # 面板 E2E（25 断言 + 截图）
│   ├── verify-live.mjs       # SSE 实时桥 E2E
│   └── lib/
│       ├── cdp.mjs           # 零依赖 CDP 客户端（Node 内置 WebSocket/fetch）+ Chrome 探测/启动
│       ├── trace.mjs         # 事件记录器、RT 合并、sourcemap 栈映射、触发边、关键路径分析
│       └── sourcemap.mjs     # 极简 Source Map v3 VLQ 解析
├── server/
│   ├── server.mjs            # 零依赖 HTTP 服务：静态托管两版产物/面板/截图、慢 API、trace/manifest、SSE 桥
│   ├── cdp-bridge.mjs        # CDP → SSE 实时桥
│   ├── wq-data.mjs           # 确定性模拟水质数据与故障样本
│   ├── delay-config.json     # 各资源角色的慢延迟/抖动（可缩放）
│   └── portal.html           # 根门户
├── panel/                    # 资源请求详情面板（原生 HTML/CSS/JS，无构建）
│   ├── index.html / styles.css / app.js
├── tests/smoke.test.mjs      # node:test 契约测试（npm test）
├── builds/                   # 【构建产物，已提交】legacy/ 与 improved/ 两份生产包 + manifest + sourcemap
├── traces/                   # 【采集产物，已提交】两版真实 trace + summary
├── screenshots/              # 【证据，已提交】两版页面 7 步截图 + panel/ 面板自检截图
└── docs/repro-report.md      # 实测定位报告
```

## 慢请求与故障注入

延迟按 `server/delay-config.json` 的路径正则角色注入（基础延迟 + 随机抖动），可用环境变量整体缩放：

| 角色 | 匹配 | 基础延迟 |
| --- | --- | --- |
| core-chunk（晚到哈希脚本） | `assets/chunk-[A-Z0-9]+.js` | 1300ms ± 120 |
| panel-css（核心带来的样式） | `assets/inspect-panel-[A-Z0-9]+.css` | 850ms ± 80 |
| analysis-api（分析数据） | `/api/wq/analysis` | 1600ms ± 120 |
| compare-api（比对数据） | `/api/wq/compare` | 1100ms ± 100 |
| app-js / common-js / site-css | 对应哈希资源 | 180 / 130 / 110ms |

- 故障样本：检视页选「废弃排污口」（`sample=broken`）→ 服务延迟约 700ms 后返回 **HTTP 500**（`UPSTREAM_SAMPLE_SOURCE_OFFLINE`）。
- 哈希静态资源返回 `Cache-Control: public, max-age=31536000, immutable`，所以跨页/重开的同一脚本会真实命中缓存（CDP `requestServedFromCache` + Resource Timing `transferSize=0`）。
- 测试快速跑：`WQ_DELAY_SCALE=0.02 npm test`（测试本身已内置 0.02 缩放）。
- 端口：服务默认 `8090`（`PORT` 覆盖）；repro 的 CDP 端口默认 `9333`，live 默认 `9222`（`WQ_CDP_PORT` 覆盖）；Chrome 路径用 `CHROME_BIN` 覆盖。

## 数据可信度说明

面板里的依赖关系**不是从文件名或源码猜的**：采集器直连真实 Chrome 的 CDP，记录每个请求的
`Network.requestWillBeSent.initiator`（含完整 JS 调用栈与异步父栈）、`requestServedFromCache`、
`responseReceived`（状态/响应头/时序/磁盘缓存标志）、`loadingFinished/Failed`，再合并页面内
`PerformanceResourceTiming`（统一到 `performance.now()` 时钟、`transferSize` 判缓存），
并用构建产生的 sourcemap 把压缩栈帧映射回 `src/site/...:line:col`。页面自身的 `WQ.chain` / `WQ.entryRefs`
打点只作旁证（报告与面板中均明确标注）。所有数字都来自本次真实运行，重新 `npm run repro` 会刷新。

## 常见问题

- **面板提示 trace 不存在**：先 `npm run repro`（或直接 `npm start` 后用仓库自带 traces；traces 已随仓库提交）。
- **想手动看实时面板**：`npm run live`；若 9222 被占用，`WQ_CDP_PORT=9333 npm run live`（面板连的桥读同一环境变量由服务端使用，建议 `WQ_CDP_PORT` 同时启动）。
- **Chrome 不在标准路径**：`CHROME_BIN="/path/to/Google Chrome" npm run repro`。
- **重新构建后哈希名变化**：`npm run build && npm run repro`，面板会自动读新 manifest/trace。
