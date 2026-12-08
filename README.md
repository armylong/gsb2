# bfcache 后退检验样例：本地食材标签词典

一个用来回答这个问题的**前端测试样例**：

> 浏览器从「食材词典」前进到「版式说明」再按后退时，词典页到底是被 **bfcache 直接恢复**
> （JS 堆/DOM/滚动/展开状态原样还原，脚本不再执行），还是被**重新加载、把释义模块完整再跑一遍**？

样例包含一个真实可用的本地食材标签词典（80 条词条、滚动、搜索、分类筛选、释义展开）、
一个脚本完全独立的版式说明页、一套两页共用的统一记录 SDK、一个零依赖 Python 采集服务器、
一个按访问分组的记录查看器，以及一个用**真实 Chrome + CDP** 自动跑对照实验并生成报告的驱动。

- 实验报告（当次真实运行产物，含请求/事件对照与截图）：[`docs/bfcache-chrome-report.md`](docs/bfcache-chrome-report.md)
- 原始证据：`run/lab/`（`requests.jsonl`、`events.jsonl`、`cdp/*.json`、`screenshots/*.png`、`lab-summary.json`）

---

## 1. 快速开始（手动验证）

需要 Python 3（标准库即可）；自动实验需要 Node ≥ 21（内置 WebSocket）和本机 Google Chrome。

```bash
# 仓库根目录启动采集服务器（默认 restore 模式，端口 8123）
python3 server.py --port 8123
```

浏览器打开：

| 页面 | 地址 | 说明 |
|---|---|---|
| 食材词典（词条页） | http://127.0.0.1:8123/index.html | 滚动 / 搜索 / 分类筛选 / 展开释义 |
| 版式说明（独立页） | http://127.0.0.1:8123/layout.html | 独立 `layout.js`，目录滚动高亮，返回按钮调 `history.back()` |
| 访问记录查看器 | http://127.0.0.1:8123/logs.html | 按 pageView（文档实例）分组查看事件与初始化分类 |

推荐亲手走一遍：

1. 在词典页搜 `jiang`（可命中「糯米 / 生姜 / 酱油」），点「香辛调味」分类，展开「花椒」，滚到页面中部 —— 这是**首次进入**。
2. 按 `F5`（或 Cmd+R）—— 记录为**普通重新加载**；筛选、展开、滚动位置自动恢复。
3. 点右上角「📐 版式说明」，滚动阅读、点目录，再点「← 返回词典（浏览器后退）」。
   - 右下角记录面板出现 `lifecycle:pageshow persisted=true`、徽章变「浏览器直接恢复 (bfcache)」，
     且**没有**新的 `dict:module-exec / dict:init` → 命中 bfcache，页面是直接恢复的。
4. 打开 `/logs.html`，可以按场景 / 标签页会话筛选，逐个文档实例查看完整时间线。

两个 HTML 页面也可以直接双击用 `file://` 打开：全部功能可用（脚本是经典脚本，没有 ES Module 的 file:// CORS 限制），
事件写入浏览器 localStorage 环形缓冲；若本机 8123 服务器在运行，事件还会同时上报。

## 2. 三种访问用同一种记录方式区分

两个内容页都引入同一个 [`site/assets/recorder.js`](site/assets/recorder.js)，
事件结构、上报端点、判定规则完全一致。判定信号：

| 访问类别 | 判定信号 | pageViewId | 模块脚本 |
|---|---|---|---|
| 首次进入 / 普通链接打开 `fresh` | `PerformanceNavigationTiming.type === 'navigate'`（boot 时记录）；全新浏览器配置下 `firstEver=true` | 新建 | 执行 1 次 bootstrap 初始化 |
| 普通重新加载 `reload` | `navigation.type === 'reload'`（F5 / Cmd+R / CDP `Page.reload`） | 新建 | 正常重新执行，`dict:init trigger=bootstrap` |
| 浏览器直接恢复 `bfcache-restore` | `pageshow` 事件 `event.persisted === true` | **不变**（同一文档） | **不执行**，只有 `lifecycle:pageshow` 与业务侧 `dict:resume-verified` |
| 后退但只能全量重载 `back-forward-reload` | 后退后是新文档，boot 时 `navigation.type === 'back_forward'`，初始 `pageshow.persisted=false` | 新建 | 正常重新执行（与 reload 同属“加载型初始化”） |

每个事件带：`type`、客户端墙钟 `t`、文档内单调时间 `p`(performance.now)、
`pv`（文档实例 id）、`sid`（标签页会话 id，存 sessionStorage，跨重载/后退不变）、
`nav`、`access`、`scenario`、`page`、`url`；服务器收到后再盖 `recvEpoch/recvIso/serverMode`。

### 需求 4：两类初始化独立区分

词典模块把“代码被执行”和“初始化被调用”分成两个事件：

- `dict:module-exec`：[`dictionary.js`](site/assets/dictionary.js) 顶层被浏览器求值一次（释义代码真正执行的标记）。
  另有跨文档累计计数 `execTotal`（存 sessionStorage），bfcache 恢复不增加，重载/后退重载 +1。
- `dict:init`：初始化函数被调用，带 `trigger`：
  - `bootstrap`：文档加载时的正常初始化（首次 / F5 / 后退全量重载都是它）；
  - `pageshow-resume`：**bfcache 恢复后又在 `pageshow` 钩子里重复初始化**（反模式）。

默认词典页在 bfcache 恢复时**只核验状态**（`dict:resume-verified`：读回 scrollY/筛选/展开数并记录），
不重新 init、不重渲染——这是推荐写法。

地址加 `?resumeReinit=1` 会打开一个对照开关：恢复后额外调用一次
`initDictionary('pageshow-resume')`，用于在记录里留下「缓存恢复后的重复初始化」样本。
[`logs.js`](site/assets/logs.js) 会对同一 pageView 内 `persisted pageshow` 之后出现的
`pageshow-resume` init 打红色「⚠ 恢复后重复初始化」徽章，与“新文档 bootstrap 初始化”严格分开。

### 状态恢复（两条返回路径都能接着用）

词典把 `{q, cat, expanded[], scrollY}` 以 150ms 防抖写入 `sessionStorage`
（键 `bfcache-lab:dict-state:v1`），并在 `pagehide` 立即保存：

- bfcache 路径：浏览器原样还原 DOM/滚动/展开，无需任何代码；
- 重载路径（F5 或后退全量重载）：`initDictionary('bootstrap')` 读回状态、重渲染、
  双 `requestAnimationFrame` + 延时兜底恢复滚动，并记录 `dict:state-restored`（含 saved/actual scrollY）。

## 3. 自动跑真实 Chrome 对照实验

```bash
npm run lab            # 等价 node tools/run-chrome-lab.mjs（默认 headless=new）
npm run lab:headed     # 弹出真实 Chrome 窗口观看全过程
npm run report:rebuild # 只用 run/lab 已有产物重建报告（改了报告模板时用）
npm run check          # 所有 JS 语法检查 + Python 编译检查
```

驱动 [`tools/run-chrome-lab.mjs`](tools/run-chrome-lab.mjs)（零 npm 依赖，CDP 客户端在
[`tools/cdp.mjs`](tools/cdp.mjs)，报告生成在 [`tools/report.mjs`](tools/report.mjs)）会：

1. 随机端口启动两个 `server.py`：
   - **restore**：HTML `Cache-Control: no-cache`、资源 `max-age=3600` + ETag/304 —— bfcache 可命中；
   - **no-store**：所有响应 `Cache-Control: no-store`，并给 Chrome 加
     `--disable-features=BackForwardCache` —— 稳定复现“后退只能重载”。
2. 每个场景用独立 `--user-data-dir` 启动真实 Chrome 158，经 CDP 做真实输入
   （`Input.insertText`）、点击、`history.back()`（点版式页返回按钮）、`Page.reload`，
   采集 Network/Runtime/控制台事件并截图。
3. 跑 5 个场景并对每个场景自动断言（全部通过才在摘要里打 ✅）：

| 场景 | 验证内容 |
|---|---|
| `01-first` | 全新配置首次进入 = navigate / firstEver；筛选展开滚动生效；可继续操作 |
| `02-reload` | CDP `Page.reload` → navType=reload、新 pv、execTotal +1、文档 304/200、状态精确恢复 |
| `03-back-restore` | 前进→后退命中 bfcache：persisted=true、pv 不变、module-exec/init 各 1 次、CDP 与服务器后退后零词典请求、状态一致、返回后可继续 |
| `04-back-reload` | 禁 bfcache + no-store：后退为新文档 `back_forward`/persisted=false、释义代码再执行一遍（2 次 module-exec/2 次 init）、服务器收到后退文档与 dictionary.js 200、sessionStorage 补偿恢复状态 |
| `05-back-dupinit` | 默认 bfcache 恢复 + `?resumeReinit=1`：同 pv 内 persisted pageshow 后多出 1 次 `pageshow-resume` init，被独立标记 |

4. 合并三方数据（CDP 网络时间线、服务器 `requests.jsonl`、页面 `events.jsonl`）生成
   [`docs/bfcache-chrome-report.md`](docs/bfcache-chrome-report.md)，
   每个关键案例都有「请求阶段对照表」和「操作 + 请求 + 页面事件合并时间线」，
   明确标出**释义代码在后退后到底有没有、在哪个时刻又执行**。

### 本机 Chrome 158 的实测注记

探针阶段在同一台机器（Chrome/158.0.8127.108，headless=new）实测：

- 普通页面、`Cache-Control: no-store` 响应头、`unload` 监听、空 `beforeunload`（含 preventDefault 探针）
  **都不再阻断** bfcache——后退均 `persisted=true`、同 docId、无文档请求；
- `--disable-features=BackForwardCache` 与 `--disable-back-forward-cache` 都能稳定强制全量重载
  （新文档 `navType=back_forward`、`persisted=false`、脚本重跑、文档重新请求）。

所以「只能重载」案例用**浏览器级关闭 bfcache + no-store** 组合复现，对应企业策略 / 部分 WebView /
旧版 Chrome / 显式禁用缓存等真实环境；报告里的结论全部来自当次真实记录，不依赖假设。

## 4. 目录结构

```
repo/
├── index 入口在 site/
├── server.py                 # 零依赖静态服务器 + /api/events 采集 + /api/visits 查询
├── package.json              # npm scripts（serve / lab / report:rebuild / check）
├── docs/
│   └── bfcache-chrome-report.md   # 自动生成的真实 Chrome 对照报告（随实验刷新）
├── site/
│   ├── index.html            # 食材标签词典页（需求 1 的词条页）
│   ├── layout.html           # 版式说明页（独立页面、独立脚本）
│   ├── logs.html             # 按访问查看记录的面板
│   └── assets/
│       ├── styles.css        # 三页共用样式 + 右下角实时记录面板
│       ├── recorder.js       # 统一记录 SDK：判定/上报/面板（两页共用同一种记录方式）
│       ├── ingredients.js   # 80 条食材数据（名称/别名/拼音/分类/标签/释义）
│       ├── dictionary.js     # 词典模块：筛选/展开/滚动恢复 + 释义代码埋点
│       ├── layout.js         # 版式页独立脚本：scroll-spy / 目录滚动 / 返回
│       └── logs.js           # 记录查看器：分组、派生判定、筛选
├── tools/
│   ├── cdp.mjs               # 零依赖 CDP 客户端（Node 内置 WebSocket）+ Chrome 启动
│   ├── run-chrome-lab.mjs    # 5 场景真实 Chrome 驱动 + 证据落盘
│   ├── report.mjs            # 日志归因 / 断言 / Markdown 报告生成
│   └── rebuild-report.mjs    # 从 run/lab 产物重建报告
└── run/lab/                  # 运行期产物（.gitignore 忽略）
    ├── restore/{requests,events}.jsonl   # bfcache 友好服务器日志（场景 01/02/03/05）
    ├── reload/{requests,events}.jsonl   # no-store + 禁 bfcache 服务器日志（场景 04）
    ├── cdp/<场景>.json                  # CDP 全量时间线 + 状态快照 + 断言原料
    ├── screenshots/*.png                # 各场景关键截图
    └── lab-summary.json                 # 结构化断言结果
```

## 5. 服务器 API 与日志格式

- `POST /api/events`：body 为 `{"events":[...]}` 或单事件；兼容 `text/plain`（sendBeacon）与 JSON；
  逐行追加到 `<log-dir>/events.jsonl`，服务器盖接收时间戳；带 CORS `*`（file:// 直开也能上报到 8123）。
- `GET /api/visits`：返回全部事件（`logs.html` 使用）。
- `GET /api/requests`：返回 `requests.jsonl`。
- `GET /api/health`：模式/端口/PID 健康检查。
- 请求日志每行含：`recvEpoch/iso/method/path/query/status/durationMs/mode`、
  请求头（Referer、UA、Sec-Fetch-*、Cache-Control、If-None-Match 等）与响应头（Cache-Control、ETag、Content-Type）。

常用参数：`--host --port --site --log-dir --mode {restore,no-store}`。
默认 `python3 server.py` 把日志写到 `run/lab-manual/`；自动化运行时两个服务器分别写
`run/lab/restore` 与 `run/lab/reload`。

## 6. 环境与备注

- 已在 macOS + Google Chrome 158.0.8127.108 + Node v22.23.5 + Python 3.12 验证。
- 自动实验默认 headless=new（仍是完整真实 Chrome）；想观看过程用 `npm run lab:headed`。
  Chrome 不在标准路径时用 `node tools/run-chrome-lab.mjs --chrome /path/to/Google\ Chrome`。
- 所有实验数据只写本机 `run/` 与浏览器 localStorage/sessionStorage，不访问外部服务
  （Chrome 自身的组件/扩展请求可能出现在 CDP 原始事件里，报告只归因 `127.0.0.1` 流量）。
- 想加词条：编辑 [`site/assets/ingredients.js`](site/assets/ingredients.js) 的 `INGREDIENTS`
  （分类在 `INGREDIENT_CATEGORIES`），页面计数、筛选、搜索自动生效。
