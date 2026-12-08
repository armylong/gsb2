# 字幕回看页（本地科学短片）

一个纯本地、无外部依赖的小站：课程列表 → 进短片 → 播放 / 定位 / 收起字幕 → 切换语言校对。
带网络延迟模拟和字幕故障注入，用来复现“换语言后画面和文字对不上”的慢网问题。

## 跑起来

```bash
npm start          # http://127.0.0.1:8787 （PORT=0 可随机端口）
npm test           # 解析 / 时间区间 / 文件一致性 单测
npm run flow       # 用真实 Google Chrome 跑完整流程，产出 flow-report.md
npm run flow:slow  # 同上，但整条流程走慢网，产出 flow-report-slow.md
npm run media      # 需要时重新生成三条示例短片（需要本机 ffmpeg）
```

Chrome 路径默认是 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，
可用 `CHROME_PATH` 覆盖。`npm run flow` 会启动临时服务端和全新 Chrome 配置目录，
结束后自动清理。

## 页面里能做什么

- **课程列表**：只有标题和时长（`data/courses.json`）。
- **进短片**：`player.js`、`misc.js` 动态 import，media 用 Range 请求拉流，之后才请求默认语言字幕。
- **字幕校对**：右侧时间轴（重叠时段会标“与上一条有重叠”），点条目可定位；画面底部每秒亮一格的心跳标尺用来对画面。
- **语言切换**：只请求被选中的语言；重复点/快速连点以最后一次为准，旧语言文本在当帧清空。
- **故障**：`/api/sim?fault=<course>:<lang>&count=N` 注入 503；字幕失败不影响播放，重试后从当前秒继续显示。
- **慢网重放**：面板上的按钮会自动切慢网，对一条尚未加载的语言执行一次切换，逐帧记录“旧字幕清空”和“新字幕落到当前秒”的时刻。

## 分时加载策略

| 阶段 | 会请求 |
|---|---|
| 首屏 | `/`、`/css/app.css`、`/js/main.js`、`/api/courses` |
| 进入短片 | `/js/player.js`、`/js/misc.js`、`/media/<course>.mp4`（Range）、`/js/subtitles.js`、`/data/subtitles/<course>/<default-lang>.json` |
| 点选另一种语言 | 只多一个 `/data/subtitles/<course>/<lang>.json` |
| 切回已载入的语言 | 无新请求（内存缓存） |

## 实时数据从哪来

服务端把每个请求记进 `requestLog`，`/api/server-log` 可取；页面把自己的动作和字幕时刻记在
`window.__probe.events`。`tests/chrome-flow.mjs` 同时抓这两份记录 + CDP 的 Network 事件，
生成报告里的实际请求次序与“字幕首次正确显示”表。

## 目录

```
server/server.js       静态文件 + 两个 JSON 接口 + Range 媒体 + 慢网/故障模拟
public/index.html      单页
public/css/app.css
public/js/main.js      入口：课程列表、播放器/字幕编排、慢网重放
public/js/player.js    播放器与控制条（进入短片后动态导入）
public/js/subtitles.js 字幕加载、校验、缓存、语言选举（进入短片后动态导入）
public/js/misc.js      字幕时间区间纯函数（进入短片后动态导入）
data/courses.json      课程清单（当前含 3 条短片）
data/subtitles/<course>/<lang>.json  中/英/日字幕，时间区间互相重叠
public/media/*.mp4     3 条示例短片（640×360，12 fps，带每秒心跳音与画面标尺）
scripts/generate_media.mjs  示例短片生成脚本
tests/unit/*.test.mjs  纯函数与数据一致性单测
tests/chrome-flow.mjs  真实 Chrome 流程与报告生成
flow-report.md / flow-report-slow.md  生成的报告
```
