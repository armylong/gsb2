# 词条读音 · 离线预存

本地可跑的词条读音页，专门用于验证「按需离线预存」：冷开只读标题和释义，音标、例句与发音样本只有在用户明确点「保存离线」之后才下载并写入本机缓存。任何一步都可以中断，重试时已确认的资源不会重新下载。

## 运行

```bash
npm install          # 只装 playwright-core（跑实测脚本用）
npm start            # http://127.0.0.1:4173
```

页面有两个独立入口：

- `/` —— 词条列表，轻量阅读入口，按组「保存离线」
- `/entry.html?id=<词条>` —— 单条读音页，先显示轻量释义，点「查看详细读音」才取音标/例句/音频描述，点「保存本条离线」才把这一条落盘

## 设计要点

**两条流量线。** 页面里的请求只有带 `x-offline-fetch: 1` 头的才计入「离线保存」，其余一律算「浏览」。侧栏同时显示两线的次数、字节、缓存占用，并把保存线按资源类型（分组清单 / 阅读资源 / 词条详情 / 单词发音 / 例句发音 / 离线入口）拆开。

**冷开不预取。** 列表页只请求 `/`、`/styles.css`、`/app.js`、`/meter.js`、`/api/reading`。service worker 只在第一次点保存时注册，IndexedDB 与离线缓存模块（`offline-store.js`）按需动态导入。所以首次访问不写缓存、不注册 worker、不碰音频。

**轻量入口与详细入口分离。** `/api/entries/<id>/reading` 只含标题、简短释义与朗读文本；音标、词性、例句、音频描述属于 `/api/entries/<id>`，由详细入口按需取。轻量记录里带一个 `cost` 字段，只告诉用户详细入口大概多大，不下载任何字节。

**确认状态双写。** 一个资源算「已确认」必须同时满足：IndexedDB 有记录、Cache Storage 里确有该 URL 的字节。保存时每资源独立落盘并立即记录，所以中断时已确认的部分完整保留。重试时 `saveEntry` 先读已确认集合，只请求缺失的 kind。

**离线读取。** service worker 对 `/audio/` 与 `/api/entries/` 走缓存优先（已保存的条目和音频始终可用）；页面和代码走网络优先、断网回退到缓存里的离线入口；`/api/reading` 断网时用保存的副本，列表才能离线渲染。缓存未命中的未保存条目在离线时显示可恢复提示。

## 实测

```bash
npm test                 # 真实浏览器跑 5 个场景，写 test/report.json
node scripts/report.mjs  # 把 report.json 渲染成 test/REPORT.md
```

`test/e2e.mjs` 用 playwright-core 驱动 Chrome for Testing，服务端逐请求记录（按请求头分线）。场景包括：首次冷开、轻量/详细入口、整组保存、中断后重试、断网刷新与音频播放、未保存条目的可恢复状态。结果见 [test/REPORT.md](test/REPORT.md)。

### 实测结论（Chrome for Testing 159）

| 场景 | 浏览 | 离线保存 |
|---|---|---|
| 首次冷开列表 | 5 次 / 约 34 KB | 0 次 / 0 B |
| 轻量读音页 | 5 次 / 约 31 KB | 0 次 / 0 B |
| 整组保存（9 条） | 2 次 / 约 17 KB | 45 次 / 约 268 KB |
| 中断后重试（第二组） | 0 次 | 重试新增约 156 KB，复用已确认约 45 KB |

- 冷开请求音频：否；请求详细词条：否；写入缓存：0 B。
- 中断后 2 条完整、1 条部分可用、其余在线可读；重试重新请求的已确认资源：0 个。
- 断网刷新列表 0 次服务端请求，26 条里 18 条标「可离线」；已保存词条与两条音频离线打开/播放成功；未保存词条显示可恢复提示。
- 保存一个组后本机缓存约 265 KB（音频占九成以上），最终两组合计约 466 KB。

## 目录

```
data/entries.json        词条与分组数据
public/audio/            预先生成的发音样本（macOS say + afconvert，32 kbps AAC）
public/index.html        列表页
public/entry.html        单条读音页
public/app.js            列表页逻辑（保存/中断/重试/计量）
public/entry.js          读音页逻辑（轻量入口/详细入口/单条保存）
public/offline-store.js  Cache Storage + IndexedDB 的确认状态与保存逻辑
public/meter.js          两条流量线的计量
public/sw.js             离线读取用的 service worker
server.mjs               本地服务与逐请求日志
scripts/build-audio.mjs  重新生成发音样本
scripts/report.mjs       渲染实测报告
test/e2e.mjs             真实浏览器实测脚本
test/REPORT.md           最新实测结果
```

## 重新生成音频

```bash
node scripts/build-audio.mjs
```

需要 macOS 的 `say` 与 `afconvert`。修改 `data/entries.json` 后，删除对应的 `public/audio/*.m4a` 再跑一次即可。
