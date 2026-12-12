# ✅ 回放样例：慢速稿：s03 英文注释迟到 6 秒

- 样例 id：`slow-arrival`
- 运行时间：2026-12-12T00:26:19.201Z
- 真实页面：http://127.0.0.1:53074/rehearsal/（系统 Chrome · 1440×900 · 生产构建 dist/）
- 场景注入：slow-arrival
- 验证目标：英文 chunk 长时间未到时，中文文本与前场提示全程可操作；迟到内容提交时，正在看的 s03-l09 屏幕位置偏差 ≤3px，长行折行后仍定位同一发言；换语言按稳定 lineId 定位。
- 断言结果：**22/22 通过**
- 原始数据：[`slow-arrival.json`](./slow-arrival.json) · 网络 HAR：[`slow-arrival.har`](./slow-arrival.har)

## 请求 ↔ 场次/语言 ↔ 当前可见行 ↔ 保存的复核位置

| 阶段 | 真实请求（场次/语言/状态/耗时） | 当前可见行 | 保存的复核位置 |
| --- | --- | --- | --- |
| 中文阅读中，英文未展开 | #6 s03/zh → 200 6ms | s03-l09（顶偏移 210.3px） | （无） |
| s03/en 延迟到位，当前行仍为 s03-l09 | #7 s03/en → 200 6003ms | s03-l09（顶偏移 210.2px） | （无） |
| 换语言后定位对应发言 | #7 s03/en → 200 6003ms | s03-l09（顶偏移 210.5px） | （无） |
| 关闭再打开：恢复原场次/语言/行 | #17 s03/zh → 200 1ms | s03-l09（顶偏移 190.3px） | s03 / zh / s03-l09 |

## 断言明细

- ✅ **中文长行已渲染且成为当前行** — anchor=s03-l09
- ✅ **s03-l09 为长行且在当前宽度下折成多行** — lineBoxes=4
- ✅ **双语模式按当时所需只发起 s03/en 一个英文请求** — s03/en 请求总数=1
- ✅ **前场提示牌显示下一场 s04** — next=s04 title="电子乐队「潮汐」暖场" headline=38字
- ✅ **前场页未请求任何 scenes 注释 chunk** — sceneChunkRequests=0
- ✅ **长节目单可切换到 s05 并显示该场提示** — selected=s05 detail="合唱团 32 人分四排上台，指挥苏晴；立式麦 ×8，钢琴…"
- ✅ **前场页切回提示牌正常**
- ✅ **前场页无未捕获脚本错误**
- ✅ **前场操作期间 s03/en 仍在慢速加载** — status=loading
- ✅ **迟到英文到位后，当前句位置偏差 ≤3px（前后中位数）** — baseline=209.9 settled=210.2 Δ=0.24px
- ✅ **逐帧采样最大偏离 ≤3px（含提交瞬间）** — maxDev=0.24px / 369帧
- ✅ **应用内锚定补偿残差 ≤3px** — before=209.9 after=467.2 residual=0.23px
- ✅ **同一 lineId 的英文发言已渲染且为长文本** — en长度=489
- ✅ **切换到 English 后锚点仍是同一发言 s03-l09** — anchor=s03-l09
- ✅ **英文单语视图中同一 lineId 可找到对应文本** — len=489
- ✅ **换语言后该行回到统一阅读偏移（残差 ≤3px）** — wanted=210.15625 actual=210.5 residual=0.34375
- ✅ **复核位置已保存为 s03 / zh / s03-l09** — {"sceneId":"s03","lang":"zh","lineId":"s03-l09","pinnedAt":"2026-12-12T00:26:26.776Z"}
- ✅ **重开后恢复原场次 s03** — scene=s03
- ✅ **重开后恢复原语言 zh** — mode=zh
- ✅ **重开后恢复原文本行 s03-l09 且标记仍在** — review={"sceneId":"s03","lang":"zh","lineId":"s03-l09","pinnedAt":"2026-12-12T00:26:26.776Z"} pinned=s03-l09
- ✅ **恢复后该行位于阅读区（190px 目标附近，容差 8px）** — relativeTop=190.25
- ✅ **重开冷路径只请求 program 与恢复的 s03/zh，不预取 s03/en** — /data/program.json, /data/scenes/s03.zh.json

## 关键测量

- **pixel**: `{"sampleCount":369,"baselineY":209.92,"settledY":210.16,"driftAfterPx":0.24,"maxFrameDeviationPx":0.24}`
- **compensation**: `{"at":"2026-12-12T00:26:25.728Z","sceneId":"s03","mode":"both","lineId":"s03-l09","beforeY":209.921875,"afterY":467.15625,"shiftedPx":257.23,"residualPx":0.23}`

## 数据请求瀑布（真实浏览器记录）

| # | 路径 | 场次 | 语言 | 状态 | 耗时 | 失败 |
| --- | --- | --- | --- | --- | --- | --- |
| 4 | `/data/program.json` |  |  | 200 | 84ms |  |
| 6 | `/data/scenes/s03.zh.json` | s03 | zh | 200 | 6ms |  |
| 7 | `/data/scenes/s03.en.json` | s03 | en | 200 | 6003ms |  |
| 11 | `/data/program.json` |  |  | 200 | 83ms |  |
| 15 | `/data/program.json` |  |  | 200 | 80ms |  |
| 17 | `/data/scenes/s03.zh.json` | s03 | zh | 200 | 1ms |  |

