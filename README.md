# 展馆票务说明 · 跨站嵌入懒加载演示

用**两个只在本机运行的站点**模拟真实的跨 origin 嵌入排版：

- **主站（外页，:8101）**：展馆票务说明，首屏走主站自己的 CSS/JS 包，内容不依赖嵌入即可阅读；
- **楼层导览站（嵌入来源，:8102）**：可独立访问的楼层页，支持 1F/2F/3F 切换与「紧凑 / 舒展」两种内容高度，被主站以跨站 iframe + `postMessage` 嵌入。

要解决的问题：楼层区在页面很靠下的位置，若它启动慢、又没有稳定占位，加载完成时 iframe 高度突变，会把后面的「参观贴士」等内容**突然挤走**。本演示给出的方案是：

1. 主说明首屏完整可读，嵌入区用 `IntersectionObserver`（`rootMargin: 600px`）在**快滚动到附近时**才创建 iframe；
2. 等待期间显示**高度锁定的骨架占位**（窄屏预留 1950px、宽屏 1370px，按首层紧凑实测就近取整），下方哨兵区块在等待窗口内位移为 0；
3. 嵌入页在真实内容渲染后用 `ResizeObserver + rAF` 实测 `#floorPage` 高度，`postMessage` 回传，外页按实测精确设置 iframe 高度（窄屏同样准确）；
4. 消息带单调 `seq`、楼层加载带 `token`：**晚到的旧楼层响应 / 旧高度消息一律丢弃，以当前楼层为准**；
5. 嵌入总超时（默认 7s，可配）后，外页切换为**主站自带的备选楼层文字**与「重试加载楼层区」按钮；重试只重建嵌入区，不刷新主站，且会产生新的入口请求；
6. 附带 Playwright 驱动**本机真实 Google Chrome** 的录制器，记录 CDP 三段网络（主站 / 嵌入入口 / 楼层数据）与哨兵位移、CLS、截图，自动生成核对报告。

> 本次随仓库生成的实测报告：[`report/recording-report.md`](report/recording-report.md)（35/35 断言通过），原始数据在 `report/network-chrome.json`、`report/layout-*.json`，截图在 `report/screenshots/`。

---

## 快速开始

环境：Node.js ≥ 18（服务器**零依赖**，只用内置模块）；录制器需要 Python 3 与 Playwright，并使用本机安装的 Google Chrome（`channel="chrome"`，**不需要** `playwright install` 下载浏览器）。

```bash
# 一键：启动两个站点 → 真实 Chrome 录制 → 生成 report/recording-report.md
bash scripts/run_all.sh

# 或只启动站点（日志 report/server.log，pid 写入 report/server.pid）
bash scripts/start.sh
# 停止
bash scripts/stop.sh
```

手动方式（两个终端）：

```bash
node server/serve.mjs
python3 scripts/record_chrome.py            # 无头真实 Chrome
python3 scripts/record_chrome.py --headed    # 弹出真实 Chrome 窗口观看全过程
python3 scripts/record_chrome.py --only stable-narrow,timeout-retry
```

如果系统 Python 没有 Playwright：`python3 -m pip install playwright`（本仓库验证环境为 macOS + Python 3.12 + Playwright + Google Chrome 158）。

打开地址：

| 站点 | 地址 | 说明 |
| --- | --- | --- |
| 主站（外页） | <http://127.0.0.1:8101/> | 票务说明 + 楼层嵌入区（默认稳定方案） |
| 楼层站（独立页） | <http://127.0.0.1:8102/floor.html> | 可单独访问，楼层切换 / 两种高度均可操作 |
| 问题对照模式 | <http://127.0.0.1:8101/?mode=naive> | 复刻旧实现：即时 iframe、160px 初始高、无占位/超时/防护 |
| 超时演练 | <http://127.0.0.1:8101/?embedTimeout=2500> | 配合下面的延迟控制把入口调慢到 >2.5s |

用 `localhost` 而非 `127.0.0.1` 打开也可以，脚本会按当前主机名推导两个 origin，并通过 `parentOrigin` 参数与 `event.origin` 双向校验。

---

## 目录结构

```
.
├── server/serve.mjs            # 零依赖双端口站点 + 延迟控制接口（8101/8102）
├── sites/
│   ├── main/                   # 主站（origin :8101）
│   │   ├── index.html          # 票务说明全部主内容 + 嵌入槽位/骨架/备选
│   │   ├── favicon.svg
│   │   └── assets/
│   │       ├── main.css        # 主站样式（响应式 390/768/1280、骨架、状态）
│   │       └── main.bundle.js  # 主站自有包：IO 懒加载、状态机、高度同步、
│   │                           #   seq 防护、超时/重试、位移与 CLS 采样
│   └── floor/                 # 楼层导览站（origin :8102）
│       ├── floor.html          # 独立可访问入口
│       ├── favicon.svg
│       ├── assets/
│       │   ├── entry.css       # 楼层页样式 + compact/comfortable 两种高度
│       │   └── entry.bundle.js # 入口包：标签/密度、token 竞态防护、实测高度回传
│       └── data/floor-1..3.json  # 楼层详情（/api/floor/:id 按需返回）
├── scripts/
│   ├── run_all.sh              # 启动 + 录制一条龙
│   ├── start.sh / stop.sh      # 双站点进程管理
│   ├── record_chrome.py        # 真实 Chrome 录制器（5 场景 + 报告生成）
│   ├── probe_heights.py        # 开发辅助：宽度×楼层×密度高度矩阵
│   └── inspect_layout.py      # 开发辅助：查看某次布局录制的事件/轨迹
└── report/                     # 录制产物（运行后生成）
    ├── recording-report.md     # 实测核对报告（表格 + 35 条断言）
    ├── network-chrome.json     # CDP Network 原始记录（三段网络）
    ├── layout-<scenario>.json  # 检查点/轨迹/事件/指标/断言
    ├── checks.json             # 断言结果
    ├── resource-timing.json    # 主帧/楼层帧 Resource Timing 交叉核对
    └── screenshots/            # 19 张关键节点截图
```

---

## 网络三段与加载时机

录制器按 CDP `Network.*` 事件把请求分成三段（见报告第 2 节时间线）：

| 段 | 来源 | 典型请求 | 触发时机 |
| --- | --- | --- | --- |
| ① 主站 | :8101 | `/`、`/assets/main.css`、`/assets/main.bundle.js` | 首屏立即，主说明先可读 |
| ② 嵌入入口 | :8102 | `/floor.html`、`/assets/entry.css`、`/assets/entry.bundle.js` | IO 判定快接近楼层区（`rootMargin=600px`）时才创建 iframe |
| ③ 楼层数据 | :8102 | `/api/floor/1`、`/api/floor/2`、`/api/floor/3` | 入口包启动后加载首层；每次点击楼层标签再请求对应 JSON |

实测（390 窄屏场景，入口人为延迟 2200ms）：主站段在 ~53ms 内结束，`floor.html` 在 ~2580ms（滚动接近时）才发起，楼层接口在入口包之后发起——三段先后由 CDP 时间戳与页面事件双重核对。

---

## postMessage 协议与竞态防护

嵌入页 → 外页（`targetOrigin` 为外页 origin，外页校验 `event.origin === http://127.0.0.1:8102`）：

```js
{ source: 'floor-embed', kind: 'floor:height', ready: true,
  floorId: '3', density: 'compact', seq: 5, height: 1923, reason: 'floor-render' }
```

- `seq`：嵌入站每次真实渲染/重排上报递增；外页只接受 `seq >= lastSeq` 的消息，更低序号的旧消息计入 `droppedStale` 并记录 `stale-message-ignored`；
- `token`：嵌入站每次切换楼层递增，`await fetch` 返回后若令牌已过期（用户已切到别的楼层），**不渲染、不上报**，记录 `stale-response-discarded`；
- 高度测量只取内容包裹元素 `#floorPage` 的 `getBoundingClientRect().height`，不用 `documentElement.scrollHeight` 取 max（后者不会小于 iframe 当前视口高度，会与外页回写形成「只增不减」的棘轮）；
- 骨架/加载阶段 `contentReady=false`，不上报高度；外页在收到首个真实内容高度后才揭示 iframe 并隐藏主站骨架。

超时与重试状态机（`main.bundle.js`）：

```
idle ──IO接近──▶ loading(骨架占位 + 静默iframe + 超时定时器)
                 ├─ 首个真实高度 ─▶ ready（精确设高、揭示iframe、隐藏骨架）
                 └─ embedTimeout ─▶ timeout（移除iframe并中止请求 → 主站备选文字 + 重试按钮）
                                        └─ 点击重试 ─▶ loading（gen+1，只重建本槽位）
```

---

## 模拟慢启动 / 竞态 / 超时

服务器对楼层站内置可调延迟（仅绑定 `127.0.0.1`），录制器每个场景前都会设置；手动演练也可以直接调：

```bash
# 让嵌入入口文档慢 9 秒（配合 ?embedTimeout=2500 可稳定复现超时备选）
curl -X POST http://127.0.0.1:8102/__control \
  -H 'Content-Type: application/json' \
  -d '{"entryDelayMs":9000,"entryAssetDelayMs":0,"floorDelays":{"1":0,"2":0,"3":0}}'

# 制造楼层竞态：1F 慢 1.8s、3F 快 0.15s，然后在页面里快速点 1F 再点 3F
curl -X POST http://127.0.0.1:8102/__control \
  -H 'Content-Type: application/json' \
  -d '{"entryDelayMs":1600,"floorDelays":{"1":1800,"2":200,"3":150}}'

curl http://127.0.0.1:8102/__control          # 查看当前配置
curl -X POST http://127.0.0.1:8102/__control/reset   # 恢复环境变量/默认值
```

也可用环境变量设置默认延迟：`ENTRY_DELAY_MS`、`ENTRY_ASSET_DELAY_MS`、`FLOOR_DELAY_MS`、`FLOOR1_DELAY_MS`、`FLOOR2_DELAY_MS`、`FLOOR3_DELAY_MS`、`MAIN_DELAY_MS`、`MAIN_PORT`、`FLOOR_PORT`、`HOST`。

---

## 录制场景与核对结果

`scripts/record_chrome.py` 用 Playwright `channel="chrome"` 驱动本机真实 Google Chrome，每个场景使用独立浏览器上下文，并通过 CDP `Network.enable` 采集带 `requestId` 关联的请求/响应/完成/失败事件；位移来自主站包内的 rAF 采样（`window.__EMBED_DEMO__.trace`）与关键节点检查点。

| 场景 | 视口 | 核对内容 | 关键实测（最近一次运行） |
| --- | --- | --- | --- |
| `stable-narrow` | 390×844 | 三段网络、懒加载时机、等待期零位移、窄屏高度精确同步、两种高度 | 等待窗口最大波动 **0px**；就绪校正 **-20px**（预留 1950 vs 实测 1947）；iframe 样式/矩形/嵌入测量三者相等；紧凑 1947 / 舒展 2877 |
| `wide-stable` | 1280×900→390 | 宽屏三段、双高度、1F/3F 竞态、seq 注入防护、宽度变化重同步 | 慢 1F（1805ms）响应被令牌丢弃，快 3F（154ms）胜出；伪造 `seq:1,height:99999` 被丢弃、高度保持 1340；切 390 后 3F 实测 1923 并同步 |
| `naive-narrow` | 390×844 | 反例复现突发位移 | 入口随主站包在 ~37ms 发起；慢加载完成瞬间哨兵 Y 从 6981→8751，**跳变 1770px**（初始 iframe 仅 160px） |
| `timeout-retry` | 1280×900 | 超时备选、中止旧请求、单独重试 | 超时事件 **2502ms**；首轮 `floor.html` `net::ERR_ABORTED`；恢复延迟后重试产生第 2 次入口请求并就绪（1365 同步） |
| `standalone` | 1280 / 390 | 楼层站独立访问、切楼层、两种高度 | 3 个标签；1F 4 区域、2F 5 区域；2F 紧凑 1365 → 舒展 1789（动线/设施区出现） |

完整表格与 35 条断言见 [`report/recording-report.md`](report/recording-report.md)。

> 说明：在无头模式下用 CDP 设备指标模拟 1280→390 视口变化时，跨端口 iframe 的帧 rAF 管线可能在一次真实输入前暂停（Playwright/无头仿真现象，真实拖窗不会）；录制器在宽度切换后点击当前楼层标签唤醒渲染并等待收敛，而 390 起点的 `stable-narrow` 场景本身已独立、完整地证明窄屏高度同步。

---

## 实现过程中被真实 Chrome 录制抓出并修复的问题

这些都是在跑录制/看截图时发现的真实缺陷，不是纸面假设：

1. **`hidden` 属性被作者样式覆盖**：`.embed-placeholder{display:flex}` / `.embed-fallback{display:flex}` 的作者规则优先级高于 UA 的 `[hidden]{display:none}`，导致就绪后骨架没有真正隐藏、与 iframe 上下堆叠（轨迹里出现正好 +1931 的异常位移）。修复：全局 `[hidden]{display:none !important;}`，并在录制断言中要求占位/备选状态与矩形一致。
2. **高度测量的视口托底棘轮**：最初用 `Math.max(documentElement.scrollHeight, …)` 且楼层页有 `min-height:100vh`，而外页按上报值回写 iframe 高度——从「舒展/高楼层」切回「紧凑/矮楼层」时，测量值被旧视口高度托住，iframe 永远缩不回来（探针矩阵里 2F/3F 高度被钉死在同一值）。修复：只测量内容包裹元素 `#floorPage`；嵌入态给 `<html>` 加 `is-embedded{overflow:hidden}` 并给 iframe 设 `scrolling="no"`，消除滚动条占用宽度造成的重排抖动；宽度变化才触发补报。
3. **骨架期提前 ready**：嵌入站在骨架屏渲染时也上报高度，外页据此提前进入 ready，录制器随即查询还不存在的 `.density-extra`。修复：增加 `contentReady` 闸门，仅真实楼层内容（或错误态）渲染后上报，消息带 `ready:true`。
4. **录制时序本身的问题**：`goto(wait_until="load")` 会等待慢 iframe 的 load，使 naive「160px 等待态」截图错过；平滑滚动与长距离滚动也让截图取景不稳定。录制器改用 `domcontentloaded` + 显式事件等待 + `behavior:'instant'` 滚动，并对槽位居中取景。

---

## 技术备注

- 两个站点是**不同 origin**（端口不同即 origin 不同），因此 `postMessage` 的 origin 校验、iframe 跨站行为都是真实的；服务器仅监听 `127.0.0.1`，不对外暴露。
- 所有内容（文案、SVG 图标、平面示意图、数据）均为本地虚构，无外部字体、图片、CDN 或网络依赖；场馆与电话等信息仅用于演示。
- 服务器与页面代码均为原生 Node/浏览器 JS，无构建步骤；`package.json` 仅提供脚本入口。录制器是唯一的开发期依赖（Playwright）。
