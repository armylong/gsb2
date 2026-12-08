# 真实 Chrome 流程报告：首进 → 进短片 → 换语言

- 浏览器：Chrome/158.0.8127.108（headless=new，仍是本机安装的 Chrome）
- 运行时间：2026-12-08T19:49:49.576Z
- 网络模拟：慢网（课程列表 550 ms · 字幕 950 ms · 媒体 380 ms）
- 测量方式：服务端记录每个 HTTP 请求的开始/完成时刻；浏览器通过 CDP 记录 Network 事件；页面侧 `window.__probe` 记录每个 UI 动作与字幕首次正确显示的时刻（含每次点选后逐帧采样）。

## 1. 实际请求次序

下表直接来自服务端的 HTTP 请求记录，按字节到达顺序排列；时间是相对“文档请求开始”（`/`）的毫秒数。浏览器侧的 Network 事件用于交叉核对（媒体 Range 请求在 CDP 中的上报会晚于服务端，故不作为排序依据）。

| # | 相对文档 (ms) | 类型 | 路径 | HTTP | 耗时 (ms) | 备注 |
|---|---|---|---|---|---|---|
| 1 | 0.0 | html | / | 200 | 254.0 | 慢网 |
| 2 | 260.0 | css | /css/app.css | 200 | 205.0 | 慢网 |
| 3 | 261.0 | js | /js/main.js | 200 | 322.0 | 慢网 |
| 4 | 586.0 | api | /api/courses | 200 | 552.0 | 慢网 |
| 5 | 1168.0 | js | /js/player.js | 200 | 323.0 | 慢网 |
| 6 | 1168.0 | js | /js/misc.js | 200 | 323.0 | 慢网 |
| 7 | 1492.0 | media | /media/tideline.mp4 | 206 | 386.0 | Range bytes=0- 媒体流 慢网 |
| 8 | 1879.0 | js | /js/subtitles.js | 200 | 322.0 | 慢网 |
| 9 | 2202.0 | subtitle | /data/subtitles/tideline/zh.json | 200 | 953.0 | 慢网 |
| 10 | 3512.0 | media | /media/tideline.mp4 | 206 | 383.0 | Range bytes=65536- 媒体流 慢网 |
| 11 | 4433.0 | subtitle | /data/subtitles/tideline/ja.json | 200 | 954.0 | 慢网 |
| 12 | 5426.0 | subtitle | /data/subtitles/tideline/en.json | 200 | 951.0 | 慢网 |
| 13 | 8692.0 | media | /media/cloudline.mp4 | 206 | 383.0 | Range bytes=0- 媒体流 慢网 |
| 14 | 9076.0 | subtitle | /data/subtitles/cloudline/zh.json | 200 | 953.0 | 慢网 |
| 15 | 9796.0 | media | /media/cloudline.mp4 | 206 | 382.0 | Range bytes=98304- 媒体流 慢网 |
| 16 | 11596.0 | subtitle | /data/subtitles/cloudline/ja.json | 503 | 952.0 | 注入失败(cloudline:ja) 慢网 |
| 17 | 12596.0 | subtitle | /data/subtitles/cloudline/ja.json | 200 | 954.0 | 慢网 |
| 18 | 13590.0 | subtitle | /data/subtitles/cloudline/en.json | 200 | 953.0 | 慢网 |

说明：首屏阶段（进入短片之前）只有 `/`、`/css/app.css`、`/js/main.js`（内含计时探针）与 `/api/courses`；`/js/player.js`、`/js/misc.js`、`/js/subtitles.js`、`/media/*.mp4`、`/data/subtitles/<course>/<lang>.json` 都是在进入短片或点选语言之后才出现。每条短片的字幕按语言分文件，未点选的语言不会被预取。

## 2. 各阶段时刻

| 阶段 | 相对页面开始 (ms) | 备注 |
|---|---|---|
| navigate | 42.0 |  |
| catalog.loaded | 1221.9 | requests=["document","css","js:entry","api:courses"] |
| open-short:click | 1222.9 |  |
| short.ready | 1955.7 |  |
| zh.installed | 3212.9 | currentTime=0 paused=true duration=11 readyState=4 captions=[] captionLayerHidden=false activeLang=中文（简体）（zh） transcriptStatus=已载入 4 条 subtitleStatus=中文（简体） 字幕已就绪（4 条） badge=null |
| playing | 4484.9 | currentTime=1.217 paused=false duration=11 readyState=4 captions=["潮水退去时，沙滩留下一圈精确的刻度。"] captionLayerHidden=false activeLang=中文（简体）（zh） transcriptStatus=已载入 4 条 subtitleStatus=中文（简体） 字幕已就绪（4 条） badge=null |
| zh.firstCorrect | 4486.6 | seq=18 kind=caption.firstCorrect wallMs=3344.2 wallAbsMs=3930.9 lang=zh label=中文（简体） cueId=zh-01 text=潮水退去时，沙滩留下一圈精确的刻度。 videoTime=0.714 atWallMs=3930.9 sinceLangSelectMs=1726.5 sinceLoadedMs=772.1 |
| switch.ja:click | 4487.2 | videoTime=1.219 |
| ja.firstCorrect | 5480.4 | seq=7 kind=caption.firstCorrect wallMs=4810.3 wallAbsMs=5397 lang=ja label=日本語 cueId=ja-01 text=潮が引くと、砂浜に正確な目盛りが残る。 videoTime=2.188 atWallMs=5397 sinceLangSelectMs=962 sinceLoadedMs=7.2 |
| rapid.firstCorrect | 6274.1 | seq=15 kind=caption.firstCorrect wallMs=5210.9 wallAbsMs=5797.6 lang=ja label=日本語 cueId=ja-01 text=潮が引くと、砂浜に正確な目盛りが残る。 videoTime=2.599 atWallMs=5797.6 sinceLangSelectMs=1.2 sinceLoadedMs=1 |
| switch.ja:faulting | 11651.4 | videoTime=2.435 |
| retry:click | 12651.4 | videoTime=3.439 |
| retry.firstCorrect | 13643.5 | seq=11 kind=caption.firstCorrect wallMs=12976.6 wallAbsMs=13563.3 lang=ja label=日本語 cueId=ja-02 text=一秒ごとに何百万もの水滴が凝結し、合体し、蒸発する。 videoTime=4.41 atWallMs=13563.3 sinceLangSelectMs=964.9 sinceLoadedMs=10.5 |
| replay.result | 14640.3 | seq=8 kind=replay.result wallMs=13989.1 wallAbsMs=14575.8 target=en clickVideoTime=4.436 latencyMs=954.7 clearMs=2.6 videoTime=5.379 captions=["Every second, millions of droplets condense, merge, and disappear."] samples=59 |

## 3. 字幕首次正确显示（核心答案）

“首次正确显示”= 当前选中语言的某条字幕，与该秒播放头确实落在它的时间区间内，第一次出现在画面上。

| 场景 | 语言 | 字幕 | 画面秒数 | 从点选到显示 (ms) |
|---|---|---|---|---|
| 进入短片（默认中文） | zh | zh-01 潮水退去时，沙滩留下一圈精确的刻度。 | 0.714 | 1726.5 |
| 播放中切到日语 | ja | ja-01 潮が引くと、砂浜に正確な目盛りが残る。 | 2.188 | 962.0 |
| 连续快速切 en→zh→en→ja 后稳定 | ja | ja-01 潮が引くと、砂浜に正確な目盛りが残る。 | 2.599 | 1.2 |
| 字幕 503 后重试 | ja | ja-02 一秒ごとに何百万もの水滴が凝結し、合体し、蒸発する。 | 4.41 | 964.9 |

### 换语言后逐帧观测（点选后前 250 ms）

点选瞬间（4434.6 ms）屏幕上是旧语言：["潮水退去时，沙滩留下一圈精确的刻度。"]。
点选后第 1 帧在 11.8 ms 内完成绘制：字幕=[]，状态=已选 日本語，尚未显示，播放继续。旧语言文本已不在画面上，等待新语言文件。

### 界面内“慢网重放”一次点击的结果

切到 en：旧语言字幕在 2.6 ms 内清空；新语言字幕在 954.7 ms 时落到当时那一秒（画面 5.379s，采样 59 帧）。

## 4. 直接观察到的状态

- **first-screen**：打开首页后的请求：css → js:entry → api:courses
- **first-frame-after-click**：点选后第一帧（11.8 ms）：字幕=[]，状态=已选 日本語，尚未显示，播放=继续（共观测 15 帧）
- **switch-ja-pending**：点了日语后 160 ms：字幕=[]，徽标=正在加载 日本語 字幕…，播放=继续，秒数=1.646
- **rapid-switch**：连续点选 en→zh→en→ja 后 300 ms：选中=日本語（ja），字幕=["潮が引くと、砂浜に正確な目盛りが残る。"]，暂停=false
- **late-response**：快速点选时被挤出队列的 English 请求已返回并进入缓存；画面仍为 日本語（ja），字幕=["波紋は一度の満ち引きと月の引力を覚えている。"]，没有出现英文覆盖
- **pause**：暂停于 4.223s，字幕=["波紋は一度の満ち引きと月の引力を覚えている。"]
- **seek**：定位到 8.4s，字幕=["隙間から水がゆっくり戻り、塩と細かい砂を運ぶ。"]
- **toggle-off**：关闭字幕：字幕层 hidden=true
- **toggle-on**：重新打开字幕：字幕层 hidden=false，字幕=["隙間から水がゆっくり戻り、塩と細かい砂を運ぶ。"]
- **cloudline-zh-playing**：切到日语之前：播放=继续，秒数=2.433，字幕=["云不是静止的水汽，而是一台持续运转的引擎。"]
- **subtitle-failure**：日语字幕 503 后：播放=继续，秒数=3.439，字幕=[]，状态=日本語 字幕加载失败：HTTP 503，徽标=日本語 字幕加载失败，播放继续
- **retry**：重试后首次正确显示：一秒ごとに何百万もの水滴が凝結し、合体し、蒸発する。（画面 4.41s），当时播放头 4.436s
- **in-page-replay**：界面内重放：切到 en，旧字幕 2.6 ms 清空，新字幕 954.7 ms 落到当前秒（5.379s，采样 59 帧）
- **network-order-first-screen**：见下方请求序列表

## 5. 服务端请求记录（含 5xx 注入）

| # | 类型 | 路径 | 状态 | 开始 (ms) | 结束 (ms) | 备注 |
|---|---|---|---|---|---|---|
| 1 | html | / | 200 | 421.0 | 675.0 |  |
| 2 | css | /css/app.css | 200 | 681.0 | 886.0 |  |
| 3 | js | /js/main.js | 200 | 682.0 | 1004.0 |  |
| 4 | api | /api/courses | 200 | 1007.0 | 1559.0 |  |
| 5 | js | /js/player.js | 200 | 1589.0 | 1912.0 |  |
| 6 | js | /js/misc.js | 200 | 1589.0 | 1912.0 |  |
| 7 | media | /media/tideline.mp4 | 206 | 1913.0 | 2299.0 | Range bytes=0- |
| 8 | js | /js/subtitles.js | 200 | 2300.0 | 2622.0 |  |
| 9 | subtitle | /data/subtitles/tideline/zh.json | 200 | 2623.0 | 3576.0 |  |
| 10 | media | /media/tideline.mp4 | 206 | 3933.0 | 4316.0 | Range bytes=65536- |
| 11 | subtitle | /data/subtitles/tideline/ja.json | 200 | 4854.0 | 5808.0 |  |
| 12 | subtitle | /data/subtitles/tideline/en.json | 200 | 5847.0 | 6798.0 |  |
| 13 | media | /media/cloudline.mp4 | 206 | 9113.0 | 9496.0 | Range bytes=0- |
| 14 | subtitle | /data/subtitles/cloudline/zh.json | 200 | 9497.0 | 10450.0 |  |
| 15 | media | /media/cloudline.mp4 | 206 | 10217.0 | 10599.0 | Range bytes=98304- |
| 16 | subtitle | /data/subtitles/cloudline/ja.json | 503 | 12017.0 | 12969.0 |  注入失败 cloudline:ja |
| 17 | subtitle | /data/subtitles/cloudline/ja.json | 200 | 13017.0 | 13971.0 |  |
| 18 | subtitle | /data/subtitles/cloudline/en.json | 200 | 14011.0 | 14964.0 |  |
