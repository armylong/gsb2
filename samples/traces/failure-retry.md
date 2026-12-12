# ✅ 回放样例：失败样例：s04 英文首次 500，重试后成功

- 样例 id：`failure-retry`
- 运行时间：2026-12-12T00:21:46.767Z
- 真实页面：http://127.0.0.1:52991/rehearsal/（系统 Chrome · 1440×900 · 生产构建 dist/）
- 场景注入：failure-retry
- 验证目标：chunk 失败时页面给出可重试的错误态，同场中文与前场提示不受影响；点击重试后同一 language+scene 的请求成功，锚定行不跳动，复核位置可重开恢复。
- 断言结果：**14/14 通过**
- 原始数据：[`failure-retry.json`](./failure-retry.json) · 网络 HAR：[`failure-retry.har`](./failure-retry.har)

## 请求 ↔ 场次/语言 ↔ 当前可见行 ↔ 保存的复核位置

| 阶段 | 真实请求（场次/语言/状态/耗时） | 当前可见行 | 保存的复核位置 |
| --- | --- | --- | --- |
| s04/en 500，中文行 s04-l03 仍在阅读并已标记 | #7 s04/zh → 200 32ms | s04-l03（顶偏移 200.1px） | s04 / zh / s04-l03 |
| 重试成功，英文到位，锚行仍为 s04-l03 | #13 s04/en → 200 352ms | s04-l03（顶偏移 200.3px） | s04 / zh / s04-l03 |
| 重试后换语言定位同一发言 | #13 s04/en → 200 352ms | s04-l03（顶偏移 200.5px） | s04 / zh / s04-l03 |
| 关闭再打开：复核位置仍对应 s04/zh/s04-l03 | #19 s04/zh → 200 2ms | s04-l03（顶偏移 190.1px） | s04 / zh / s04-l03 |

## 断言明细

- ✅ **s04/en 首次请求被服务端判为 500** — statusCode=500
- ✅ **网络记录中能对照到失败的 s04/en 请求** — /data/scenes/s04.en.json:500
- ✅ **英文失败时 s04 中文文本完整可读** — zh长度=54
- ✅ **前场提示牌显示下一场 s04** — next=s04 title="电子乐队「潮汐」暖场" headline=38字
- ✅ **前场页未请求任何 scenes 注释 chunk** — sceneChunkRequests=0
- ✅ **长节目单可切换到 s07 并显示该场提示** — selected=s07 detail="陈禾 + 松涛 + 潮汐 + 山谷合唱团全员同台；主题歌…"
- ✅ **前场页切回提示牌正常**
- ✅ **前场页无未捕获脚本错误**
- ✅ **重试后 s04/en 请求成功（共两次：500→200）** — 500→200
- ✅ **重试成功后重试按钮消失**
- ✅ **失败→重试内容到位后当前行位置偏差 ≤3px** — before=200.09 after=200.25 Δ=0.1599999999999966
- ✅ **重试提交的锚定补偿残差 ≤3px** — residual=0.16px
- ✅ **重试后切 English 仍定位 s04-l03** — anchor=s04-l03
- ✅ **失败样例重开后恢复 s04 / zh / s04-l03** — {"sceneId":"s04","lang":"zh","lineId":"s04-l03","pinnedAt":"2026-12-12T00:21:47.476Z"}

## 关键测量

- **rectBefore**: `200.09`
- **rectAfter**: `200.25`
- **directDriftPx**: `0.1599999999999966`
- **compensation**: `{"at":"2026-12-12T00:21:48.140Z","sceneId":"s04","mode":"both","lineId":"s04-l03","beforeY":200.09375,"afterY":284.25,"shiftedPx":84.16,"residualPx":0.16}`

## 数据请求瀑布（真实浏览器记录）

| # | 路径 | 场次 | 语言 | 状态 | 耗时 | 失败 |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | `/data/program.json` |  |  | 200 | 3ms |  |
| 6 | `/data/scenes/s03.zh.json` | s03 | zh | 200 | 0ms |  |
| 7 | `/data/scenes/s04.zh.json` | s04 | zh | 200 | 32ms |  |
| 8 | `/data/scenes/s04.en.json` | s04 | en | 500 | 352ms | net::ERR_ABORTED |
| 12 | `/data/program.json` |  |  | 200 | 18ms |  |
| 13 | `/data/scenes/s04.en.json` | s04 | en | 200 | 352ms |  |
| 17 | `/data/program.json` |  |  | 200 | 2ms |  |
| 19 | `/data/scenes/s04.zh.json` | s04 | zh | 200 | 2ms |  |

## 页面控制台错误

- Failed to load resource: the server responded with a status of 500 (Internal Server Error)

