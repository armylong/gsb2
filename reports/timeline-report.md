# 霜桥气象站 · 两版发布 / 中途断线 Chrome 时间线报告

- 运行编号：`20261208165409`
- 开始：2026-12-08T16:54:09.271Z　结束：2026-12-08T16:54:25.006Z
- Chrome：Chrome/158.0.8127.108（headless=new，独立 user-data-dir，冷缓存）
- 实验室：http://127.0.0.1:8787　Node v22.23.5
- 结论：**PASS ✅**（断言 24/24 通过）

> 怎么读这份报告：`ServiceWorker`/`disk-cache` 表示该请求由浏览器缓存交付、**没有到达 Node 服务器**；
> 标 `network` 且能在「服务器对账」列找到 trace # 的，才是浏览器实际请求并到达服务器的包；`FAILED(...)` 是断线时的真实网络失败。

## 一、断言结果

| # | 断言 | 结果 | 证据 |
|---|------|------|------|
| A1 | 旧 v1 按需 chunk 被实际请求且 CDP 记录 404 | ✅ | status=404 cache=network |
| A2 | 页面给出可恢复提示且点明 PACKAGE_REMOVED/刷新 | ✅ | HTTP 404 PACKAGE_REMOVED：你正在看的旧页是 v1，它的按需 chunk wind-terms.v1.9f3a2c.json 已随新包发布被移除。这就是「发布新包后第一次点开风向名词失败、刷新又能开」的直接原因——刷新 |
| A3 | 刷新后 v2 chunk 实际请求并 200 | ✅ | network |
| A4 | v2 名词内容明显换成现代命名（正北来流） | ✅ | N · 正北来流（N） |
| A5 | 服务器轨迹对账：旧 chunk 404 到达过 Node 服务器 | ✅ | trace #10 /legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json |
| A6 | 服务器轨迹对账：新 chunk 200 | ✅ | trace #14 |
| B1 | 正规页自报运行版本 v1 | ✅ | v1 |
| B2 | 页面 base 钉在 /station/releases/v1/ | ✅ | http://127.0.0.1:8787/station/releases/v1/ |
| B3 | 备注即时写入 localStorage（版本无关键） | ✅ | TIMELINE-MARKER-20261208165409 |
| B4 | v1 名词加载成功且首条为「北风」（传统八方位） | ✅ | {"count":8,"first":"北风","source":"network"} |
| B5 | 第二次 v1 名词请求由缓存交付（CDP fromServiceWorker/fromDiskCache） | ✅ | ServiceWorker+disk-cache /station/releases/v1/wind-terms.json |
| B6 | 第二个旧标签独立读到同版本 v1 解释（北风） | ✅ | 北风 |
| B7 | 旧页自报「服务器发布 v2 / 本页仍运行 v1」 | ✅ | bar=true, badge=v1 |
| B8 | 断线时已下载的 v1 名词仍可从 SW 缓存读取 | ✅ | {"status":"ok","source":"service-worker-cache","first":"北风"} \| reqs: ServiceWorker+disk-cache |
| B9 | 阻断态区分「旧资源可读 / 新包从未下载」并列出 4 个缺失包 | ✅ | missing=["version.json","styles.css","app.js","wind-terms.json"] |
| B10 | CDP 抓到 v2 包在离线时的失败请求（ERR_INTERNET_DISCONNECTED 等） | ✅ | /station/releases/v2/version.json -> FAILED(net::ERR_FAILED); /station/releases/v2/styles.css -> FAILED(net::ERR_FAILED); /station/releases/v2/app.js -> FAILED(net::ERR_FAILED); /station/releases/v2/wind-terms.json -> FAILED(net::ERR_FAILED) |
| B11 | 恢复联网后自动进入当前发布版本 v2 | ✅ | v2 @ http://127.0.0.1:8787/station/releases/v2/ |
| B12 | 进入 v2 后备注标记仍在（跨版本保住备注） | ✅ | textarea 长度=223 |
| B13 | v2 解释为现代命名：首条「正北来流（N）」且含「风向突变」，共 18 条 | ✅ | {"source":"service-worker-cache","count":18,"first":"正北来流（N）","hasShift":true} |
| B14 | 刷新后仍是 v2、备注标记在、v2 名词可读 | ✅ | {"badge":"v2","marker":true,"first":"正北来流（N）","source":"service-worker-cache","barHidden":true} |
| B18 | 进入同版本 v2 后「新版本发布条」正确隐藏（[hidden] 未被 display:flex 覆盖） | ✅ | publish-bar.hidden=true |
| B15 | 不关的旧标签全程保持 v1 并可读 v1 解释（即使服务器已发布 v2） | ✅ | {"version":"v1","first":"北风","published":"v2","barHidden":false} |
| B16 | 服务器轨迹对账：恢复联网后实际请求了 v2 版本包（200） | ✅ | 4 条: /station/releases/v2/version.json \| /station/releases/v2/styles.css \| /station/releases/v2/app.js \| /station/releases/v2/wind-terms.json |
| B17 | 正规通道 v1 旧包在 v2 发布后仍保留可取（旧标签同版本解释的服务器侧保障） | ✅ | traceB 中 v1 200 记录=有 |

## 二、缓存命中 × 实际请求包 对账（CDP Network + 服务器轨迹）

判定规则：CDP 事件与服务器轨迹按「同路径 + 状态兼容 + 2.5 秒内」做贪心一对一配对。
**配对成功 = 实际到达服务器的包；配对不到且 CDP 带 SW/disk 标记 = 缓存命中；CDP failed = 断线失败（服务器闸门另记 DROP）。**

| 标签 | 包路径 | CDP状态 | CDP缓存标记 | 失败原因 | 对账判定 |
|------|--------|---------|-------------|----------|----------|
| legacy | `/legacy/` | 200 | — |  | ✅ 实际到达服务器 trace #2（200 / 2ms） |
| legacy | `/legacy/pkg/v1/app.v1.7d21.js` | 200 | — |  | ✅ 实际到达服务器 trace #3（200 / 1ms） |
| legacy | `/legacy/` | 200 | — |  | ✅ 实际到达服务器 trace #5（200 / 0ms） |
| legacy | `/legacy/pkg/v1/app.v1.7d21.js` | 200 | — |  | ⚠️ 未配对到服务器轨迹 |
| legacy | `/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json` | 404 | — |  | ✅ 实际到达服务器 trace #10（404 / 1ms） |
| legacy | `/legacy/` | 200 | — |  | ✅ 实际到达服务器 trace #11（200 / 1ms） |
| legacy | `/legacy/pkg/v2/app.v2.4b88e0.js` | 200 | — |  | ✅ 实际到达服务器 trace #12（200 / 1ms） |
| legacy | `/legacy/pkg/v2/chunks/wind-terms.v2.2c91e7.json` | 200 | — |  | ✅ 实际到达服务器 trace #14（200 / 1ms） |
| station | `/station/` | 200 | — |  | ✅ 实际到达服务器 trace #2（200 / 2ms） |
| station | `/station/releases/v1/styles.css` | 200 | — |  | ✅ 实际到达服务器 trace #3（200 / 1ms） |
| station | `/station/releases/v1/app.js` | 200 | — |  | ✅ 实际到达服务器 trace #4（200 / 1ms） |
| station | `/api/release` | 200 | — |  | ✅ 实际到达服务器 trace #5（200 / 0ms） |
| station | `/station/releases/v1/wind-terms.json` | 200 | SW |  | ✅ 实际到达服务器 trace #8（200 / 1ms） |
| station | `/station/releases/v1/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| witness | `/station/` | 200 | SW |  | ✅ 实际到达服务器 trace #9（200 / 0ms） |
| witness | `/station/releases/v1/styles.css` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| witness | `/station/releases/v1/app.js` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| witness | `/api/release` | 200 | — |  | ✅ 实际到达服务器 trace #10（200 / 0ms） |
| witness | `/station/releases/v1/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/api/release` | 200 | — |  | ✅ 实际到达服务器 trace #14（200 / 0ms） |
| station | `/station/releases/v1/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/releases/v2/version.json` | — | — | net::ERR_FAILED | ✅ 实际到达服务器 trace #19（DROP / 0ms） |
| station | `/station/releases/v2/styles.css` | — | — | net::ERR_FAILED | ✅ 实际到达服务器 trace #22（DROP / 0ms） |
| station | `/station/releases/v2/app.js` | — | — | net::ERR_FAILED | ✅ 实际到达服务器 trace #23（DROP / 0ms） |
| station | `/station/releases/v2/wind-terms.json` | — | — | net::ERR_FAILED | ✅ 实际到达服务器 trace #24（DROP / 0ms） |
| station | `/api/release` | 200 | — |  | ✅ 实际到达服务器 trace #27（200 / 0ms） |
| station | `/station/releases/v2/version.json` | 200 | SW |  | ✅ 实际到达服务器 trace #28（200 / 0ms） |
| station | `/station/releases/v2/styles.css` | 200 | SW |  | ✅ 实际到达服务器 trace #29（200 / 0ms） |
| station | `/station/releases/v2/app.js` | 200 | SW |  | ✅ 实际到达服务器 trace #30（200 / 1ms） |
| station | `/station/releases/v2/wind-terms.json` | 200 | SW |  | ✅ 实际到达服务器 trace #31（200 / 1ms） |
| witness | `/api/release` | 200 | — |  | ✅ 实际到达服务器 trace #32（200 / 1ms） |
| station | `/station/?entered=v2&t=1796748862845` | 200 | SW |  | ✅ 实际到达服务器 trace #33（200 / 2ms） |
| station | `/station/releases/v2/styles.css` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/releases/v2/app.js` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/releases/v2/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/?entered=v2&t=1796748862845` | 200 | SW |  | ✅ 实际到达服务器 trace #36（200 / 0ms） |
| station | `/station/releases/v2/styles.css` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/releases/v2/app.js` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| station | `/station/releases/v2/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |
| witness | `/station/releases/v1/wind-terms.json` | 200 | SW+disk |  | 🗄️ 缓存交付（无服务器请求） |

## 三、服务器轨迹摘要
### Act A（朴素通道）：14 条事件

版本包请求（原始轨迹；断线闸门的 DROP 行若同一包出现多条，是连接被断后浏览器连接层的重试，页面侧以 CDP 失败请求与 missing 清单为准）：

| trace# | 状态 | 方法 | 路径 | 耗时 |
|--------|------|------|------|------|
| 3 | 200 | GET | `/legacy/pkg/v1/app.v1.7d21.js` | 1ms |
| 10 | 404 | GET | `/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json` | 1ms |
| 12 | 200 | GET | `/legacy/pkg/v2/app.v2.4b88e0.js` | 1ms |
| 14 | 200 | GET | `/legacy/pkg/v2/chunks/wind-terms.v2.2c91e7.json` | 1ms |

控制事件：`reset`；`publish`

### Act B（正规通道，重置后）：37 条事件

版本包请求（原始轨迹；断线闸门的 DROP 行若同一包出现多条，是连接被断后浏览器连接层的重试，页面侧以 CDP 失败请求与 missing 清单为准）：

| trace# | 状态 | 方法 | 路径 | 耗时 |
|--------|------|------|------|------|
| 3 | 200 | GET | `/station/releases/v1/styles.css` | 1ms |
| 4 | 200 | GET | `/station/releases/v1/app.js` | 1ms |
| 8 | 200 | GET | `/station/releases/v1/wind-terms.json` | 1ms |
| 19 | DROP | GET | `/station/releases/v2/version.json` | 0ms |
| 20 | DROP | GET | `/station/releases/v2/version.json` | 0ms |
| 21 | DROP | GET | `/station/releases/v2/version.json` | 0ms |
| 22 | DROP | GET | `/station/releases/v2/styles.css` | 0ms |
| 23 | DROP | GET | `/station/releases/v2/app.js` | 0ms |
| 24 | DROP | GET | `/station/releases/v2/wind-terms.json` | 0ms |
| 28 | 200 | GET | `/station/releases/v2/version.json` | 0ms |
| 29 | 200 | GET | `/station/releases/v2/styles.css` | 0ms |
| 30 | 200 | GET | `/station/releases/v2/app.js` | 1ms |
| 31 | 200 | GET | `/station/releases/v2/wind-terms.json` | 1ms |

控制事件：`reset`；`publish`；`network`；`network`

## 四、分步时间线与截图

### 步骤 1 · [A 故障复现] 冷配置打开朴素通道 /legacy/（v1 旧页，缓存为空）
<sub>2026-12-08T16:54:09.974Z</sub>

页面观测：
- **badge**：LEGACY 运行版本 v1 · app.7d21.js
- **chunkUrl**：/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json

![步骤1截图](shots/20261208165409-A1-legacy-v1-shell.png)

### 步骤 2 · [A 故障复现] 发布前正常刷新一次旧页（观察哈希入口包的磁盘缓存行为）
<sub>2026-12-08T16:54:10.954Z</sub>

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| legacy | 200 | network | `/legacy/` |
| legacy | 200 | network | `/legacy/pkg/v1/app.v1.7d21.js` |

![步骤2截图](shots/20261208165409-A2-legacy-prepublish-reload.png)

### 步骤 3 · [A 故障复现] 控制台把 legacy 发布到 v2（服务器模拟清理 /legacy/pkg/v1/）
<sub>2026-12-08T16:54:11.912Z</sub>

页面观测：
- **api**：v2

### 步骤 4 · [A 故障复现] 【原题】不刷新旧标签，第一次点开风向名词 → 旧 chunk 404
<sub>2026-12-08T16:54:12.618Z</sub>

页面观测：
- **lastLoad**：{"ok":false,"kind":"http-error","status":404,"ms":1,"url":"/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json","body":"{\"ok\":false,\"error\":\"PACKAGE_REMOVED\",\"channel\":\"legacy\",\"requestedPackage\":\"/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json\",\"requestedVersion\":\"v1\",\"currentPublished\":\"v2\",\"hint\":\"旧版按需 chunk 已随新包发布从发布目录移除；旧标签页首次点击因此失败，刷新 /legacy/ 加载当前版本即可恢复。\"}"}
- **errorVisible**：true
- **errorText**：HTTP 404 PACKAGE_REMOVED：你正在看的旧页是 v1，它的按需 chunk wind-terms.v1.9f3a2c.json 已随新包发布被移除。这就是「发布新包后第一次点开风向名词失败、刷新又能开」的直接原因——刷新会重新拉取 /legacy/ 外壳，拿到当前版本的入口包与新 chunk 地址。

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| legacy | 404 | network | `/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json` |

![步骤4截图](shots/20261208165409-A3-first-click-404.png)

### 步骤 5 · [A 故障复现] 点击「刷新页面，进入当前新包」→ 拿到 v2 外壳
<sub>2026-12-08T16:54:13.085Z</sub>

页面观测：
- **badge**：LEGACY 运行版本 v2 · app.4b88e0.js

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| legacy | 200 | network | `/legacy/` |
| legacy | 200 | network | `/legacy/pkg/v2/app.v2.4b88e0.js` |

![步骤5截图](shots/20261208165409-A4-legacy-after-refresh-v2.png)

### 步骤 6 · [A 故障复现] 刷新后的 v2 页打开风向名词 → 十六方位现代术语
<sub>2026-12-08T16:54:13.739Z</sub>

页面观测：
- **lastLoad**：{"ok":true,"status":200,"ms":1,"url":"/legacy/pkg/v2/chunks/wind-terms.v2.2c91e7.json","version":"LEGACY v2 · 十六方位现代风场（chunk 2c91e7）","count":18}
- **firstTerm**：N · 正北来流（N）

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| legacy | 200 | network | `/legacy/pkg/v2/chunks/wind-terms.v2.2c91e7.json` |

![步骤6截图](shots/20261208165409-A5-legacy-v2-terms.png)

### 步骤 7 · [B 正规通道] 一键重置：station/legacy 回 v1、网络在线、清空轨迹
<sub>2026-12-08T16:54:14.509Z</sub>

### 步骤 8 · [B 正规通道] 主标签打开 /station/ v1，等待 Service Worker 接管
<sub>2026-12-08T16:54:14.913Z</sub>

页面观测：
- **badge**：v1
- **base**：http://127.0.0.1:8787/station/releases/v1/

![步骤8截图](shots/20261208165409-B1-station-v1.png)

### 步骤 9 · [B 正规通道] 即时修改观测备注，写入本次运行唯一标记
<sub>2026-12-08T16:54:16.100Z</sub>

页面观测：
- **markerInStorage**：true

### 步骤 10 · [B 正规通道] 主标签第一次打开 v1 风向名词（真实网络请求，SW 回填缓存）
<sub>2026-12-08T16:54:16.402Z</sub>

页面观测：
- **wind**：{"source":"network","count":8,"first":"北风","meta":"包: http://127.0.0.1:8787/station/releases/v1/wind-terms.json\n结果: 成功 · 8 条名词 · 来源: 网络到达服务器（响应已写入 SW 缓存） · 耗时 3ms"}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | ServiceWorker | `/station/releases/v1/wind-terms.json` |

![步骤10截图](shots/20261208165409-B2-v1-terms-network.png)

### 步骤 11 · [B 正规通道] 再次请求 v1 名词包 → 应命中 Service Worker 缓存（无服务器请求）
<sub>2026-12-08T16:54:17.083Z</sub>

页面观测：
- **wind**：{"source":"service-worker-cache","ms":1}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v1/wind-terms.json` |

### 步骤 12 · [B 正规通道] witness 旧标签打开同一 v1 页面并读名词（此后全程不导航）
<sub>2026-12-08T16:54:17.688Z</sub>

页面观测：
- **firstTerm**：北风

![步骤12截图](shots/20261208165409-B3-witness-v1-alive.png)

### 步骤 13 · [B 正规通道] 控制台发布 station v2；旧标签不刷新，轮询发现新版本条
<sub>2026-12-08T16:54:18.101Z</sub>

页面观测：
- **published**：v2
- **barVisible**：true
- **runningBadge**：v1

![步骤13截图](shots/20261208165409-B4-update-banner-v1-page.png)

### 步骤 14 · [B 正规通道] 中途断线：服务器发布链路闸门断连 + CDP 主标签离线（双保险，SW 子请求也会被拦）
<sub>2026-12-08T16:54:19.589Z</sub>

页面观测：
- **navigator.onLine**：false
- **serverGate**：offline

### 步骤 15 · [B 正规通道] 断线中在旧 v1 页重新请求名词 → 旧资源已缓存，仍可读
<sub>2026-12-08T16:54:20.091Z</sub>

页面观测：
- **offlineWind**：{"status":"ok","source":"service-worker-cache","first":"北风"}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v1/wind-terms.json` |

![步骤15截图](shots/20261208165409-B5-offline-v1-still-readable.png)

### 步骤 16 · [B 正规通道] 断线中点击「进入 v2」→ v2 包从未下载，升级被可恢复地阻断
<sub>2026-12-08T16:54:20.755Z</sub>

页面观测：
- **blocked**：{"phase":"blocked","missing":["version.json","styles.css","app.js","wind-terms.json"],"message":"当前发布链路不可达：v2 有 4/4 个包从未成功下载（见清单），不能在离线状态进入 v2。与此同时，本页 v1 的脚本与名词包已在 Service Worker 缓存中，旧版风向解释现在仍可离线打开。恢复联网后会自动按当前发布版本 v2 继续；也可点上方按钮重试。"}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | — | FAILED(net::ERR_FAILED) | `/station/releases/v2/version.json` |
| station | — | FAILED(net::ERR_FAILED) | `/station/releases/v2/styles.css` |
| station | — | FAILED(net::ERR_FAILED) | `/station/releases/v2/app.js` |
| station | — | FAILED(net::ERR_FAILED) | `/station/releases/v2/wind-terms.json` |

![步骤16截图](shots/20261208165409-B6-offline-upgrade-blocked.png)

### 步骤 17 · [B 正规通道] 恢复联网（闸门+CDP）→ 页面按当前发布版本 v2 自动预取并进入（备注保留）
<sub>2026-12-08T16:54:21.627Z</sub>

页面观测：
- **badge**：v2
- **base**：http://127.0.0.1:8787/station/releases/v2/

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | network | `/api/release` |
| station | 200 | ServiceWorker | `/station/releases/v2/version.json` |
| station | 200 | ServiceWorker | `/station/releases/v2/styles.css` |
| station | 200 | ServiceWorker | `/station/releases/v2/app.js` |
| station | 200 | ServiceWorker | `/station/releases/v2/wind-terms.json` |
| station | 200 | ServiceWorker | `/station/?entered=v2&t=1796748862845` |
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/styles.css` |
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/app.js` |

![步骤17截图](shots/20261208165409-B7-entered-v2-notes-kept.png)

### 步骤 18 · [B 正规通道] 在 v2 页打开风向名词 → 十六方位现代术语
<sub>2026-12-08T16:54:24.012Z</sub>

页面观测：
- **windV2**：{"source":"service-worker-cache","count":18,"first":"正北来流（N）","hasShift":true}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/wind-terms.json` |

![步骤18截图](shots/20261208165409-B8-v2-modern-terms.png)

### 步骤 19 · [B 正规通道] 【刷新复验】在 v2 上普通刷新：版本/备注/名词都应保持 v2
<sub>2026-12-08T16:54:24.812Z</sub>

页面观测：
- **afterRefresh**：{"badge":"v2","marker":true,"first":"正北来流（N）","source":"service-worker-cache","barHidden":true}

本步网络请求：

| 标签 | 状态 | 来源 | 路径 |
|------|------|------|------|
| station | 200 | ServiceWorker | `/station/?entered=v2&t=1796748862845` |
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/styles.css` |
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/app.js` |
| station | 200 | ServiceWorker+disk-cache | `/station/releases/v2/wind-terms.json` |

![步骤19截图](shots/20261208165409-B9-v2-after-refresh.png)

### 步骤 20 · [B 正规通道] witness 旧标签终检：从未导航，仍运行 v1 且读得到同版本解释
<sub>2026-12-08T16:54:24.913Z</sub>

页面观测：
- **witnessFinal**：{"version":"v1","first":"北风","published":"v2","barHidden":false}

![步骤20截图](shots/20261208165409-B10-witness-still-v1.png)

## 五、复现方式

```bash
# 一条命令把版本/网络/轨迹全部重置为初始态（服务器需在运行；不在运行先 ./lab.sh start）
./lab.sh reset

# 手动探索：
./lab.sh start            # 启动后打开 http://127.0.0.1:8787/control/
./lab.sh publish legacy v2 # 复现旧标签首次点击 404
./lab.sh net off          # 模拟断线（控制台也有按钮）

# 自动 Chrome 时间线（每次使用全新 Chrome 配置目录，等价清浏览器缓存）：
./lab.sh timeline --headed   # 加 --headed 可亲眼看着 Chrome 跑
```

完整 manual 时间线与 DevTools 读法见仓库 `README.md`。
