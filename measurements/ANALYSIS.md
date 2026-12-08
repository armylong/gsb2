# 首屏激活开销分析：正文已出、按钮没响应的那段时间在哪

测量条件（两版完全一致，`measurements/timing-report.json`）：

- 浏览器：Chromium 159（Playwright，本机真实浏览器）
- 网络：Fast 4G 模拟，下行 1.6 Mbps、RTT 150 ms
- CPU：CDP 4 倍降速
- 每格 5 次取中位数；时序单位 ms

## 1. 结论先行

「正文出来了、风险解释按钮点了没反应」的那段时间，**几乎全部花在大块 JavaScript 的下载与编译执行上，而不是 React 的渲染/注水本身**。

- 两版首屏 HTML 是同一份构建期预渲染产物，正文出现时间几乎相同（FCP ≈ 420–450 ms）。
- 按钮能否响应，取决于 React + 组件那块约 **223 KiB（gzip 后约 70 KiB）** 的 JS 何时下载并执行完。
- 真正的 `hydrateRoot` + 首帧渲染只有十几到几十毫秒；占大头的是把这 223 KiB 取回来并解析编译的约 1.3 秒。

## 2. 实际构建产物解释首次执行代码量差异

来自 `measurements/bundle-report.json`（Vite manifest 按加载链汇总）：

| chunk | 体积（原始 / gzip） | eager 首屏 | lazy 首屏 | lazy 点击后 |
|---|---|---|---|---|
| `App-*.js`（React+ReactDOM+全部组件） | 222.7 / 70.4 KiB | ✅ | ❌ | ✅ |
| `eager-*.js`（对照版入口） | 3.3 / 1.3 KiB | ✅ | — | — |
| `lazy-*.js`（延迟版入口） | 1.9 / 1.1 KiB | — | ✅ | ✅ |
| `styles-*.js`（CSS 注入） | 0.7 / 0.4 KiB | ✅ | ✅ | ✅ |
| `island-*.js`（动态挂载器） | 0.3 / 0.3 KiB | — | — | ✅ |
| **首屏 JS 合计** | | **226.7 / 72.1 KiB** | **2.64 / 1.45 KiB** | — |
| **点击后追加链** | | — | — | **225.3 / 70.7 KiB** |

浏览器实测传输量（`PerformanceResourceTiming`）与产物吻合：eager 首屏拉取 3 个 JS 共 **226.9 KiB**；lazy 未交互时只拉轻量入口，点击后才把 230 KiB 的 App chunk 取回来（首屏累计 5 个 JS 共 231.2 KiB）。

**差异本质**：延迟版把 React 全家桶从首屏静态依赖挪进了 `import('./island.jsx')` 动态链。首屏要解析执行的代码从约 227 KiB 降到 2.64 KiB，约 **86 倍**差距。

## 3. 一次「最早点击」的完整时间轴

延迟版单跑（4x 降速），来自 `performance.mark`：

| 时刻 | 事件 |
|---|---|
| ~172 ms | 轻量 JS（内联排队脚本 + lazy 入口 + 样式，合计约 5 KB）开始下载 |
| 444 ms | **FCP / LCP：预警正文已完整可见** |
| 475 ms | 用户做出最早点击，进入排队队列，按钮转 busy（面板仍折叠） |
| 507 ms | 排队意图触发 `import()`，开始拉 230 KiB 的 island 链 |
| 1796 ms | island 链下载 + 编译执行完成（这一步约 1.29 s） |
| 1798–1810 ms | `hydrateRoot` 复用现有 DOM + effect 跑队列 |
| 1819 ms | **兑现点击，面板展开、焦点回到按钮、写入 `#sec-risk`** |

中位数口径：点击 → 展开 **1311 ms**，FCP → 展开 **1342 ms**。其中 `load-start → load-end` 约 1289 ms，即 **98% 的等待是那块大 JS 的网络+编译，React 注水与渲染只占约 20 ms**。

对照版单跑：FCP 416 ms 正文同样可见，但 230 KiB App chunk 从 184 ms 一直占到约 1.47 s，注水 1502 ms 才完成。

## 4. 两版在「最早点击」下的行为差异（核心对照）

| 指标（中位数 ms） | eager 对照版 | lazy 延迟版 |
|---|---|---|
| FCP（正文可见） | 416 | 444 |
| 最早点击时刻 | 417 | 475 |
| 注水完成 | 1502 | 1782 |
| 点击 → 展开 | **点击丢失，永不展开** | **1311（排队兑现）** |
| 最终是否兑现 | 否 | 是 |
| 注水后再点的响应延迟 | 8 | 7 |

- **eager**：注水前的点击落在未激活的静态按钮上，React 注水不会补收这个事件，点击直接丢失，用户必须再点一次。这正是「看得到、点不动」最伤的形态——等了约 1.1 秒还白等。
- **lazy**：内联排队脚本（2 KB，零依赖）在 React 之前就挂好监听，把这次点击连同时间戳记进队列；大 JS 加载注水后由 effect 兑现，**只展开一次**，并把焦点还给按钮、补上可收藏的 `#sec-risk`。等待期间按钮有 `aria-busy` 旋转反馈。
- 一旦注水完成，两版再点的响应延迟都只有 5–8 ms，没有量级差别——证明瓶颈在「激活之前」，不在交互逻辑。

## 5. 状态正确性（需求 1、4 的验证）

- **可收藏段落定位**：每个 `<section>` 有稳定 id；展开用 `history.replaceState` 写 `#sec-risk`，不污染历史栈。深链 `/pages/lazy/#sec-risk` 直接打开即展开并落焦（实测两版均 `expanded:true, hash:#sec-risk, focus:true`）。
- **只兑现一次**：`singleExpandGuard` 显示排队点击数恰为 1，最终 `aria-expanded=true`、面板只展开一次。
- **bfcache 切走再返回**（`measurements/bfcache-report.json`，headed 真实 bfcache）：两版 `bfcacheRestored:true`，返回后展开态、`#sec-risk` hash、焦点全部对应当前页；前进到首页则无残留 hash。
  - 注：Playwright 默认 `--disable-back-forward-cache` 且 headless 下以 `masked` 禁 bfcache、CDP `Network.enable` 也会禁，因此 bfcache 用独立 headed 脚本验证，时序测量里该格标记跳过。

## 6. 可操作的取舍

- 正文类、交互集中在少数区块的页面，用「静态预渲染 + 交互块按需注水」能把首屏 JS 压两个数量级，直接缩短不可交互窗口，且配合排队机制不丢最早一次操作。
- 若坚持首屏全量注水，应保证交互在注水完成前有兜底（如本仓的排队脚本），否则降速/弱网下的早期点击会静默丢失。
- 优化大 JS 本身（拆 React、换更轻运行时、预加载关键 chunk）才能进一步压缩 lazy 点击后那 ~1.3 s；交互块代码量是这次等待的决定性因素。
