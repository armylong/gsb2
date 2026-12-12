# ✅ 回放样例：缺译样例：s05 英文注释 404（尚未到稿）

- 样例 id：`missing-language`
- 运行时间：2026-12-12T00:21:49.348Z
- 真实页面：http://127.0.0.1:52995/rehearsal/（系统 Chrome · 1440×900 · 生产构建 dist/）
- 场景注入：missing-language
- 验证目标：一种语言确实不存在时，明确提示“尚未到达”并可重试；另一份中文文本可滚动、可标记复核位置；前场页完全不依赖该 chunk。
- 断言结果：**12/12 通过**
- 原始数据：[`missing-language.json`](./missing-language.json) · 网络 HAR：[`missing-language.har`](./missing-language.har)

## 请求 ↔ 场次/语言 ↔ 当前可见行 ↔ 保存的复核位置

| 阶段 | 真实请求（场次/语言/状态/耗时） | 当前可见行 | 保存的复核位置 |
| --- | --- | --- | --- |
| s05/en 404，中文 s05-l02 已标记 | #7 s05/zh → 200 33ms | s05-l02（顶偏移 199.5px） | s05 / zh / s05-l02 |
| 缺稿重试仍 404，中文阅读不中断 | #13 s05/en → 404 12ms | s05-l02（顶偏移 199.5px） | s05 / zh / s05-l02 |
| 重开后复核位置仍对应 s05/zh/s05-l02 | #19 s05/zh → 200 0ms | s05-l02（顶偏移 153px） | s05 / zh / s05-l02 |

## 断言明细

- ✅ **s05/en 被识别为未到达（404 missing）** — statusCode=404
- ✅ **请求对照中存在 s05/en 且状态 404** — /data/scenes/s05.en.json:404
- ✅ **英文缺稿时 s05 中文文本仍可操作** — zh长度=48
- ✅ **在缺稿场次仍可保存中文复核位置** — {"sceneId":"s05","lang":"zh","lineId":"s05-l02","pinnedAt":"2026-12-12T00:21:49.518Z"}
- ✅ **前场提示牌显示下一场 s04** — next=s04 title="电子乐队「潮汐」暖场" headline=38字
- ✅ **前场页未请求任何 scenes 注释 chunk** — sceneChunkRequests=0
- ✅ **长节目单可切换到 s06 并显示该场提示** — selected=s06 detail="打铁花表演队 6 人就位前区外安全区；旁白林岚，火光 C…"
- ✅ **前场页切回提示牌正常**
- ✅ **前场页无未捕获脚本错误**
- ✅ **重试后仍是未到达状态，错误态保持可理解** — status=missing
- ✅ **中文行在重试后仍在 DOM 中**
- ✅ **缺稿样例重开后恢复 s05 / zh / s05-l02** — {"sceneId":"s05","lang":"zh","lineId":"s05-l02","pinnedAt":"2026-12-12T00:21:49.518Z"}

## 数据请求瀑布（真实浏览器记录）

| # | 路径 | 场次 | 语言 | 状态 | 耗时 | 失败 |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | `/data/program.json` |  |  | 200 | 13ms |  |
| 6 | `/data/scenes/s03.zh.json` | s03 | zh | 200 | 1ms |  |
| 7 | `/data/scenes/s05.zh.json` | s05 | zh | 200 | 33ms |  |
| 8 | `/data/scenes/s05.en.json` | s05 | en | 404 | 6ms | net::ERR_ABORTED |
| 12 | `/data/program.json` |  |  | 200 | 18ms |  |
| 13 | `/data/scenes/s05.en.json` | s05 | en | 404 | 12ms | net::ERR_ABORTED |
| 17 | `/data/program.json` |  |  | 200 | 1ms |  |
| 19 | `/data/scenes/s05.zh.json` | s05 | zh | 200 | 0ms |  |

## 页面控制台错误

- Failed to load resource: the server responded with a status of 404 (Not Found)
- Failed to load resource: the server responded with a status of 404 (Not Found)

