# 霜桥气象站 · 两版发布 / 缓存 / 断线实验室

一个**零依赖**的本地实验场（Node ≥ 18 即可，自动时间线需要本机 Chrome），用来确定性地复现并证据化这个很难抓的线上问题：

> 旧标签页一直开着；发布新包以后，第一次点开「风向名词说明」失败，刷新页面又能打开。

仓库里并排放了两条通道，对应同一件事的两种做法：

| 通道 | 地址 | 做法 | 用途 |
|---|---|---|---|
| **正规通道** | http://127.0.0.1:8787/station/ | 版本烤进页面、`<base>` 钉死版本目录、版本化不可变包、Service Worker 按版本隔离缓存、备注用无版本号键、升级前预取并做断线分级 | 演示正确实现：旧页同版本可读、进新版保备注、断线可区分、恢复后按当前版本继续 |
| **朴素通道** | http://127.0.0.1:8787/legacy/ | 带哈希的按需 chunk 地址构建期硬编码、发布 v2 后服务器清理 v1 旧目录、无 Service Worker | **确定性复现原题**：旧标签首次点击旧 chunk → 404 `PACKAGE_REMOVED`，刷新即恢复 |
| **控制台** | http://127.0.0.1:8787/control/ | 切换两通道发布版本、模拟断线、一键重置、实时请求轨迹 | 手动操作与对账 |

两版风向名词内容**一眼可辨**：v1 是传统八方位（北风/朔风、东北风/条风、西北风/不周风，8 条，暖纸琥珀色）；v2 是 2026 修订的十六方位现代术语（正北来流（N）、NNE…共 16 方位 + 阵风 + 风向突变，18 条，冷青墨蓝）。

---

## 一、30 秒开始（含「一条命令反复重置」）

```bash
# 1) 启动实验室服务器（后台运行，日志 .lab/server.log；端口可用 LAB_PORT 改）
./lab.sh start

# 2) ★ 一条命令把版本和网络状态反复重置回初始：
#    正规通道=v1、朴素通道=v1、网络=在线、请求轨迹清空
./lab.sh reset

# 3) 打开控制台和两个页面（也可以直接点终端里打印的链接）
open http://127.0.0.1:8787/control/
open http://127.0.0.1:8787/station/
open http://127.0.0.1:8787/legacy/
```

打开控制台后可以直接点按钮完成全部切换，并在下方实时看到「哪些请求真的到达了服务器、状态码是什么」：

![实验室控制台](reports/control-console.png)

想让 Chrome 自动把整条时间线跑完并生成带截图、缓存对账的报告：

```bash
./lab.sh reset && ./lab.sh timeline            # 无头 Chrome（可重复跑，每次全新配置目录）
./lab.sh reset && ./lab.sh timeline --headed   # 有头模式，亲眼看着 Chrome 操作
```

> **反复实验的标准循环就是**：`./lab.sh reset`（重置服务端版本/网络/轨迹）→ 在浏览器里操作，或 `./lab.sh timeline`（自动用全新 Chrome  profile，等价清掉浏览器缓存）。
>
> 浏览器侧如果是你手动开的标签、想彻底清掉 SW/缓存：正规说明页底部有「注销 SW 并清缓存（保留备注）」按钮；自动时间线不需要你手动清。

其它常用命令：

```bash
./lab.sh status                 # 查看当前两通道版本与网络状态
./lab.sh publish station v2     # 切正规通道发布版本（station = station | legacy）
./lab.sh publish legacy v2     # 切朴素通道发布版本（会触发旧 chunk 404）
./lab.sh net off                # 模拟断线：发布链路请求被直接断连（控制面仍可用）
./lab.sh net on                 # 恢复联网
./lab.sh trace 50                # 命令行查看最近 50 条请求/控制轨迹
./lab.sh stop                   # 停止后台服务器
./lab.sh serve                  # 前台运行服务器（Ctrl-C 停止，适合看实时日志）
```

也可以用 npm（无第三方依赖，不需要 `npm install`）：`npm run reset`、`npm run publish:station:v2`、`npm run net:off`、`npm run timeline:headed` 等。

---

## 二、手动时间线 A：复现原题「首次点击失败，刷新又能开」

建议用一个**无痕窗口**打开 `http://127.0.0.1:8787/legacy/`（保证冷缓存），按 F12 打开 DevTools：

1. Network 面板勾选 **Preserve log（保留日志）**——这样刷新后那条 404 不会消失；过滤框输入 `wind-terms`。
2. 页面上能看到徽章 `LEGACY 运行版本 v1 · app.7d21.js`，以及硬编码的 chunk 地址 `/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json`。**先不要点按钮**（这个包是按需的，此刻从未下载）。
3. 到控制台（或命令行）把朴素通道发布到 v2：
   ```bash
   ./lab.sh publish legacy v2
   ```
   服务器此刻起对 `/legacy/pkg/v1/**` 一律返回 `404 PACKAGE_REMOVED`（模拟新包发布清理旧目录）；但**旧标签里跑的还是 v1 入口包**。
4. 回到旧标签，点「**第一次点开风向名词说明**」：
   - 页面出现红色失败框：`HTTP 404 PACKAGE_REMOVED … 旧版按需 chunk 已随新包发布被移除 … 刷新会重新拉取 /legacy/ 外壳`；
   - Network 里 `wind-terms.v1.9f3a2c.json` 状态 **404**，Size 是实际网络传输（不是缓存）；
   - 控制台「服务器请求轨迹」表（或 `./lab.sh trace`）能看到对应 trace 行 `404 /legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json`。
5. 点红色框里的「**刷新页面，进入当前新包**」（等价 Cmd+R）：
   - 外壳变成 `LEGACY v2`，入口包换成 `app.v2.4b88e0.js`；
   - 再点名词，`wind-terms.v2.2c91e7.json` 返回 **200**，解释变成「N · 正北来流（N）」等十六方位内容；
   - 因为勾了 Preserve log，404 旧包与 200 新包同屏可见——这就是「刷新又能开」的完整证据。

**为什么这个问题难抓**：故障只打击「发布前就开着、且发布后才第一次点按需分包」的标签；chunk 从未被缓存所以没有兜底；刷新会换掉入口和 chunk 地址从而自愈；不勾 Preserve log 时刷新还会把 404 记录冲掉。

---

## 三、手动时间线 B：正规通道如何跨发布 + 断线仍自洽

先 `./lab.sh reset`，然后在普通窗口打开 `http://127.0.0.1:8787/station/`（DevTools Network 保持打开，可再加一个过滤词 `releases`）。

1. **确认版本自报**：右上角徽章是 `v1`（`v1-20261102 · 传统八方位`），页面里 `<base>` 把包地址钉在 `/station/releases/v1/`。在观测备注里随便改几个字（右上角出现「已即时保存」）。
2. **按需加载 + 缓存**：点「打开风向名词说明」→ 8 张传统术语卡（含「朔风」「不周风」）；加载轨迹行显示包 URL 与来源（第一次是网络）。再点「重新请求名词包（观察缓存）」→ 来源变为 **Service Worker 缓存命中**；DevTools Network 中该请求 Size 列显示 `(ServiceWorker)`（或 `(disk cache)`），控制台轨迹表**没有**新的服务器行。
3. **跨发布不换标签**：`./lab.sh publish station v2`（或控制台按钮）。约 4 秒内旧标签顶部出现条幅「服务器当前发布 v2（本页仍运行 v1）」，但右上角徽章仍是 **v1**——页面清楚区分「我在跑的版本」和「服务器发布的版本」。
4. **中途断线**：`./lab.sh net off`（控制台「模拟断线」）。也可以同时在 DevTools → Network 勾选 **Offline**。
5. **旧版资源仍可读**：在旧 v1 标签再点「重新请求名词包」→ v1 八方位照常渲染，来源是 SW 缓存；Network 里仍是缓存交付，服务器无新请求。页面右上角状态点变「离线（缓存仍可读）」。
6. **尝试进入新版本 → 可恢复阻断**：点「进入 v2（保留备注）」。页面先逐个预取 v2 的 4 个包（`version.json / styles.css / app.js / wind-terms.json`），断线时全部失败，随后进入红色 **blocked** 态：明确写出「v2 有 4/4 个包从未成功下载（清单）」，同时说明「本页 v1 的脚本与名词包已在 SW 缓存中，旧版解释现在仍可离线打开」。这正是需求要求的**区分「可读的旧资源」与「从未下载的新内容」**。
7. **恢复联网后按当前版本继续**：`./lab.sh net on`。页面监听 `online` 事件并每 4 秒轮询 `/api/release`；一旦可达，会用断线前记录的升级意图自动重新预取**当前发布版本 v2** 的全部包，就绪后自动导航到 `/station/?entered=v2`：
   - 徽章变为冷青色 **v2**（`v2-20261201 · 十六方位`）；
   - 备注框原样保留你在 v1 写的内容（localStorage 键 `frostbridge.station.notes` 不带版本号），右上角提示「已恢复本机备注」；
   - 打开名词 → 18 条现代术语，首条「正北来流（N）」，含「风向突变」。
8. **刷新复验**：Cmd+R 普通刷新 v2 页 → 仍是 v2、备注还在、名词可开；Network 中外壳 `/station/` 走 network-first 拿到 v2 HTML，版本化子包由 SW 缓存交付。
9. **旧标签旁证（可选）**：在第 1 步时另开一个标签停在 `/station/` v1，全程不刷新；第 7 步主标签进入 v2 后，回到这个 witness 标签再请求名词，仍是「北风」等 v1 解释，其页面条幅显示服务器已发布 v2 但自身构建仍是 v1。

> 两种「断线」的区别：控制台/`lab.sh net off` 是**服务器发布链路闸门**——对 `/station/releases/`、`/legacy/pkg/`、`/station/`、`/api/release` 等路径直接销毁 socket，页面和 Service Worker 的子请求都会被拦（控制面 `/control`、`/api/trace` 不受影响，控制台在断线期间仍可操作）。DevTools 的 Offline（CDP `Network.emulateNetworkConditions`）是浏览器级离线。自动时间线两者同时使用，原因见下节。

---

## 四、Chrome 自动时间线与报告

`scripts/timeline.mjs` 是一个**零依赖 CDP 驱动**（Node 22 内置 `WebSocket`/`fetch`，不装 puppeteer）：

- 启动本机 Chrome（`--remote-debugging-port=0` + 独立 `.lab/chrome-<runId>` profile，冷缓存；`--headed` 可观看）；
- 开 3 个标签：`legacy`（故障复现）、`station`（正规通道主剧本）、`witness`（全程不导航的 v1 旧标签）；
- 通过 CDP 采集每个请求的状态、`response.fromServiceWorker / fromDiskCache / fromPrefetchCache`、`loadingFailed` 原因；
- 用控制 API 编排发布/断线/恢复，用页面暴露的 `window.__STATION_LAB__` / `window.__LEGACY_LAB__` 钩子驱动点击与读取状态；
- 每个关键节点截图，最后把 CDP 事件与服务器轨迹按「同路径 + 状态兼容 + 2.5 秒内」贪心一对一配对，生成报告并跑 24 条断言。

产出（每次运行覆盖 `reports/` 下的最新报告，截图带运行编号）：

- **`reports/timeline-report.md`** —— 断言表、**缓存命中 × 实际请求包对账表**、两幕服务器轨迹明细、分步时间线与截图、复现命令；
- `reports/timeline-events.json` —— 机读原始事件（含全部 CDP 请求与步骤观测）；
- `reports/shots/<runId>-*.png` —— 15 张关键截图（404 失败框、离线阻断清单、进入 v2 备注保留、刷新复验、witness 旧标签等）。

最近一次真实运行结果：**24/24 断言通过，退出码 0**（你重跑会覆盖报告；若有断言失败脚本退出码为 1）。控制台里的「最新 Chrome 时间线报告」链接指向 `/reports/timeline-report.md`，服务器也直接托管该目录。

> 自动化里的一个实测坑（对用 Puppeteer/CDP 写离线测试很有参考价值）：只对页面会话发 `Network.emulateNetworkConditions({offline:true})` 时，在 Chrome 158 上 **Service Worker 缓存未命中后由 SW 内部发起的网络请求仍可能到达服务器**，导致「离线阻断升级」等不到 blocked 态。所以时间线在 CDP 离线之外，**同时调用服务器闸门断连**，确保 SW 子请求也确定性失败；恢复时两者一起还原。

报告对账表怎么读（这是「指到命中的缓存和实际请求的包」的关键）：

- `✅ 实际到达服务器 trace #n`：CDP 请求与 Node 轨迹配对成功——这是浏览器**真正发出并到达服务器的包**（404/DROP/200 都有 trace 号）；
- `🗄️ 缓存交付（无服务器请求）`：CDP 带 SW/disk 标记且服务器无配对记录——**命中的缓存**；
- `❌ 网络失败…服务器闸门记有 DROP`：断线时从未取得响应的 v2 包；
- 注意 CDP 的 `fromServiceWorker=true` 只表示「经过 SW 处理」：SW 缓存未命中时它会回源，这种请求仍会在服务器轨迹里出现（报告用配对判定，而不是只看这个标志）。

---

## 五、原理对照：故障链与修复点

### 朴素通道的故障链（原题）

1. 构建时给按需 chunk 加内容哈希并把 URL 写死在入口包（`app.v1.7d21.js` → `wind-terms.v1.9f3a2c.json`）。
2. 旧标签早已加载入口包并持续运行；它不知道服务器已发布 v2。
3. 发布 v2 的部署清理了旧版本目录（本实验室用路由规则模拟：`/legacy/pkg/v1/**` 在 `legacyPublished=v2` 后返回 404 `PACKAGE_REMOVED`）。
4. 风向名词是**点击时才加载**的分包，发布前从未请求、也就没有缓存；发布后第一次点击正好撞上被清理的旧 URL → 失败。
5. 刷新重新请求 `/legacy/` 外壳，拿到 v2 入口包与新 chunk 地址 → 成功。

### 正规通道逐项对应的机制

| 需求 | 机制 | 主要文件 |
|---|---|---|
| 备注可即时改；名词单独按需；两版差异明显 | textarea 即时写 localStorage；名词独立 JSON 点击才 `fetch`；两套 8/18 条数据 + 不同配色/徽章 | `web/station/releases/v1/`、`v2/` |
| 不关旧标签切新产物，旧页读同版本或给可恢复提示 | 每个 release 的 `index.html` 带 `<base href="/station/releases/vX/">`，所有资源相对解析到本版本目录；服务器**永久保留 v1/v2 目录**并给 `immutable` 长缓存；SW 对版本化 URL cache-first、键天然版本隔离；失败有重试/升级提示 | `web/station/releases/v{1,2}/index.html`、`app.js`、`web/station/sw.js`、`server/server.mjs` |
| 真进新版本保住备注、页面与解释同版本 | 备注键 `frostbridge.station.notes` **不带版本号**；「进入 v2」导航到 `/station/`，服务器按发布指针返回 v2 壳（其 base 即 v2）；升级前预取目标版本全部 4 个包 | 两版 `app.js`、`server/server.mjs`（`/api/release`） |
| 断线中切换：区分可读旧资源 / 从未下载 | 升级前逐包预取并记录成败；`caches.match` 旁证；blocked 态列出 `missing`；旧版名词可在离线时从 SW 缓存重读；记录升级意图，联网后由 `online` 事件/4 秒轮询按 `/api/release` 的当前版本自动续跑；SW 外壳 network-first 带缓存回退 | `web/station/releases/v1/app.js`（升级状态机）、`web/station/sw.js` |
| Chrome 时间线指到缓存与实际包，刷新复验 | CDP Network 缓存标记 + loadingFailed + 截图 + 服务器 JSONL/环形轨迹一对一配对；剧本含发布后、断线中、恢复后、刷新后、witness 终检 | `scripts/timeline.mjs`、`server/server.mjs` |
| 可反复重置版本与网络 | `POST /control/reset` + `./lab.sh reset`；时间线每次全新 Chrome profile 并自动清理 | `lab.sh`、`server/control-cli.mjs` |

---

## 六、目录结构

```
repo/
├── lab.sh                     # 本地控制入口：start/stop/reset/publish/net/trace/timeline
├── package.json               # npm scripts（零依赖）
├── README.md                   # 本手册
├── server/
│   ├── server.mjs              # 零依赖 HTTP 服务器：静态产物、控制 API、断线闸门、请求轨迹
│   └── control-cli.mjs        # 命令行控制客户端
├── web/
│   ├── control.html           # 实验室控制台（状态/按钮/实时轨迹表）
│   ├── station/
│   │   ├── sw.js              # 正规通道 Service Worker（/station/ 作用域）
│   │   └── releases/
│   │       ├── v1/             # v1 完整产物：index.html / styles.css / app.js / version.json / wind-terms.json
│   │       └── v2/            # v2 完整产物（十六方位现代术语）
│   └── legacy/
│       └── pkg/
│           ├── v1/            # 朴素 v1：index.html + app.v1.7d21.js + chunks/wind-terms.v1.9f3a2c.json
│           └── v2/            # 朴素 v2：index.html + app.v2.4b88e0.js + chunks/wind-terms.v2.2c91e7.json
├── scripts/
│   └── timeline.mjs           # Chrome CDP 自动时间线 + 报告/截图/断言
├── reports/                   # 自动生成的报告与截图（timeline-report.md / timeline-events.json / shots/）
└── .lab/                      # 运行期产物（git 忽略）：server.log、requests.jsonl、chrome-<runId>/
```

---

## 七、清理与故障排查

- **重置服务端一切**：`./lab.sh reset`（版本/网络/轨迹）。
- **停服务**：`./lab.sh stop`；日志在 `.lab/server.log`，原始请求轨迹在 `.lab/requests.jsonl`（每行一条，请求记录在响应结束时写入最终状态码）。
- **清浏览器侧**：手动标签用页面底部按钮注销 SW + 清 Cache Storage；或用 DevTools → Application → Clear site data；自动时间线每次使用独立 profile 且结束自动删除。
- **端口被占**：`LAB_PORT=9000 ./lab.sh start`，时间线用 `LAB_PORT=9000 ./lab.sh timeline` 或 `node scripts/timeline.mjs --port 9000`。
- **找不到 Chrome**：设置 `CHROME_BIN=/path/to/Chrome node scripts/timeline.mjs`（脚本依次尝试系统 Chrome / Canary / Chromium / 常见 Linux 路径）。
- **Service Worker 不生效**：必须通过 `http://127.0.0.1:端口` 或 `http://localhost:端口` 访问（安全上下文）；不要直接双击 `file://` 打开 HTML。
- **想从头再抓一遍**：`./lab.sh reset && ./lab.sh timeline --headed`，然后看 `reports/timeline-report.md` 第二节对账表与 `reports/shots/` 截图。
- 本站点、站名、术语与观测记录均为**虚构数据**，仅用于本地教学与问题复现。
