# 真实 Chrome 流程报告：首进 → 进短片 → 换语言

- 浏览器：Chrome/158.0.8127.108（headless=new，仍是本机安装的 Chrome）
- 运行时间：2026-12-08T19:49:39.796Z
- 网络模拟：快网（无延迟）
- 测量方式：服务端记录每个 HTTP 请求的开始/完成时刻；浏览器通过 CDP 记录 Network 事件；页面侧 `window.__probe` 记录每个 UI 动作与字幕首次正确显示的时刻（含每次点选后逐帧采样）。

## 1. 实际请求次序

下表直接来自服务端的 HTTP 请求记录，按字节到达顺序排列；时间是相对“文档请求开始”（`/`）的毫秒数。浏览器侧的 Network 事件用于交叉核对（媒体 Range 请求在 CDP 中的上报会晚于服务端，故不作为排序依据）。

| # | 相对文档 (ms) | 类型 | 路径 | HTTP | 耗时 (ms) | 备注 |
|---|---|---|---|---|---|---|
| 1 | 0.0 | html | / | 200 | 5.0 |  |
| 2 | 13.0 | css | /css/app.css | 200 | 5.0 |  |
| 3 | 15.0 | js | /js/main.js | 200 | 3.0 |  |
| 4 | 20.0 | api | /api/courses | 200 | 2.0 |  |
| 5 | 92.0 | js | /js/player.js | 200 | 3.0 |  |
| 6 | 93.0 | js | /js/misc.js | 200 | 3.0 |  |
| 7 | 97.0 | media | /media/tideline.mp4 | 206 | 4.0 | Range bytes=0- 媒体流 |
| 8 | 106.0 | js | /js/subtitles.js | 200 | 10.0 |  |
| 9 | 114.0 | subtitle | /data/subtitles/tideline/zh.json | 200 | 4.0 |  |
| 10 | 1587.0 | subtitle | /data/subtitles/tideline/ja.json | 200 | 1.0 |  |
| 11 | 2018.0 | subtitle | /data/subtitles/tideline/en.json | 200 | 2.0 |  |
| 12 | 5311.0 | media | /media/cloudline.mp4 | 206 | 2.0 | Range bytes=0- 媒体流 |
| 13 | 5315.0 | subtitle | /data/subtitles/cloudline/zh.json | 200 | 1.0 |  |
| 14 | 6132.0 | media | /media/cloudline.mp4 | 206 | 1.0 | Range bytes=65536- 媒体流 |
| 15 | 7840.0 | subtitle | /data/subtitles/cloudline/ja.json | 503 | 0.0 | 注入失败(cloudline:ja) |
| 16 | 7894.0 | subtitle | /data/subtitles/cloudline/ja.json | 200 | 1.0 |  |
| 17 | 7950.0 | subtitle | /data/subtitles/cloudline/en.json | 200 | 953.0 | 慢网 |

说明：首屏阶段（进入短片之前）只有 `/`、`/css/app.css`、`/js/main.js`（内含计时探针）与 `/api/courses`；`/js/player.js`、`/js/misc.js`、`/js/subtitles.js`、`/media/*.mp4`、`/data/subtitles/<course>/<lang>.json` 都是在进入短片或点选语言之后才出现。每条短片的字幕按语言分文件，未点选的语言不会被预取。

## 2. 各阶段时刻

| 阶段 | 相对页面开始 (ms) | 备注 |
|---|---|---|
| navigate | 26.0 |  |
| catalog.loaded | 120.8 | requests=["document","css","js:entry","api:courses"] |
| open-short:click | 125.6 |  |
| short.ready | 185.9 |  |
| zh.installed | 186.6 | currentTime=0 paused=true duration=11 readyState=4 captions=[] captionLayerHidden=false activeLang=中文（简体）（zh） transcriptStatus=已载入 4 条 subtitleStatus=中文（简体） 字幕已就绪（4 条） badge=null |
| playing | 1620.2 | currentTime=1.257 paused=false duration=11 readyState=4 captions=["潮水退去时，沙滩留下一圈精确的刻度。"] captionLayerHidden=false activeLang=中文（简体）（zh） transcriptStatus=已载入 4 条 subtitleStatus=中文（简体） 字幕已就绪（4 条） badge=null |
| zh.firstCorrect | 1621.1 | seq=18 kind=caption.firstCorrect wallMs=1046.1 wallAbsMs=1067.8 lang=zh label=中文（简体） cueId=zh-01 text=潮水退去时，沙滩留下一圈精确的刻度。 videoTime=0.715 atWallMs=1067.8 sinceLangSelectMs=953.2 sinceLoadedMs=946.5 |
| switch.ja:click | 1621.4 | videoTime=1.258 |
| ja.firstCorrect | 2050.4 | seq=7 kind=caption.firstCorrect wallMs=1579.3 wallAbsMs=1601 lang=ja label=日本語 cueId=ja-01 text=潮が引くと、砂浜に正確な目盛りが残る。 videoTime=1.269 atWallMs=1601 sinceLangSelectMs=11.2 sinceLoadedMs=9.1 |
| rapid.firstCorrect | 2874.3 | seq=22 kind=caption.firstCorrect wallMs=2395.7 wallAbsMs=2417.4 lang=ja label=日本語 cueId=ja-01 text=潮が引くと、砂浜に正確な目盛りが残る。 videoTime=2.081 atWallMs=2417.4 sinceLangSelectMs=2.6 sinceLoadedMs=2.6 |
| switch.ja:faulting | 7873.6 | videoTime=2.423 |
| retry:click | 7928.4 | videoTime=2.474 |
| retry.firstCorrect | 7983.5 | seq=11 kind=caption.firstCorrect wallMs=7880.9 wallAbsMs=7902.6 lang=ja label=日本語 cueId=ja-01 text=雲は止まった水蒸気ではない。絶えず動き続けるエンジンだ。 videoTime=2.479 atWallMs=7902.5 sinceLangSelectMs=5.9 sinceLoadedMs=3.7 |
| replay.result | 8984.6 | seq=8 kind=replay.result wallMs=8921 wallAbsMs=8942.7 target=en clickVideoTime=2.526 latencyMs=964.8 clearMs=13.6 videoTime=3.498 captions=["Clouds are not still vapor. They are engines that never stop running."] samples=59 |

## 3. 字幕首次正确显示（核心答案）

“首次正确显示”= 当前选中语言的某条字幕，与该秒播放头确实落在它的时间区间内，第一次出现在画面上。

| 场景 | 语言 | 字幕 | 画面秒数 | 从点选到显示 (ms) |
|---|---|---|---|---|
| 进入短片（默认中文） | zh | zh-01 潮水退去时，沙滩留下一圈精确的刻度。 | 0.715 | 953.2 |
| 播放中切到日语 | ja | ja-01 潮が引くと、砂浜に正確な目盛りが残る。 | 1.269 | 11.2 |
| 连续快速切 en→zh→en→ja 后稳定 | ja | ja-01 潮が引くと、砂浜に正確な目盛りが残る。 | 2.081 | 2.6 |
| 字幕 503 后重试 | ja | ja-01 雲は止まった水蒸気ではない。絶えず動き続けるエンジンだ。 | 2.479 | 5.9 |

### 换语言后逐帧观测（点选后前 250 ms）

点选瞬间（1589.7 ms）屏幕上是旧语言：["潮水退去时，沙滩留下一圈精确的刻度。"]。
点选后第 1 帧在 11.4 ms 内完成绘制：字幕=["潮が引くと、砂浜に正確な目盛りが残る。"]，状态=日本語（ja），播放继续。旧语言文本已不在画面上，已换成新语言。
新语言（日语）第一次真正出现在画面上是 11.4 ms：["潮が引くと、砂浜に正確な目盛りが残る。"]，对应画面位置 1.27s。

### 界面内“慢网重放”一次点击的结果

切到 en：旧语言字幕在 13.6 ms 内清空；新语言字幕在 964.8 ms 时落到当时那一秒（画面 3.498s，采样 59 帧）。

## 4. 直接观察到的状态

- **first-screen**：打开首页后的请求：css → js:entry → api:courses
- **first-frame-after-click**：点选后第一帧（11.4 ms）：字幕=["潮が引くと、砂浜に正確な目盛りが残る。"]，状态=日本語（ja），播放=继续（共观测 15 帧）
- **switch-ja-pending**：点了日语后 160 ms：字幕=["潮が引くと、砂浜に正確な目盛りが残る。"]，徽标=null，播放=继续，秒数=1.666
- **rapid-switch**：连续点选 en→zh→en→ja 后 300 ms：选中=日本語（ja），字幕=["潮が引くと、砂浜に正確な目盛りが残る。"]，暂停=false
- **late-response**：快速点选时被挤出队列的 English 请求已返回并进入缓存；画面仍为 日本語（ja），字幕=["潮が引くと、砂浜に正確な目盛りが残る。","波紋は一度の満ち引きと月の引力を覚えている。"]，没有出现英文覆盖
- **pause**：暂停于 3.707s，字幕=["潮が引くと、砂浜に正確な目盛りが残る。","波紋は一度の満ち引きと月の引力を覚えている。"]
- **seek**：定位到 8.4s，字幕=["隙間から水がゆっくり戻り、塩と細かい砂を運ぶ。"]
- **toggle-off**：关闭字幕：字幕层 hidden=true
- **toggle-on**：重新打开字幕：字幕层 hidden=false，字幕=["隙間から水がゆっくり戻り、塩と細かい砂を運ぶ。"]
- **cloudline-zh-playing**：切到日语之前：播放=继续，秒数=2.423，字幕=["云不是静止的水汽，而是一台持续运转的引擎。"]
- **subtitle-failure**：日语字幕 503 后：播放=继续，秒数=2.474，字幕=[]，状态=日本語 字幕加载失败：HTTP 503，徽标=日本語 字幕加载失败，播放继续
- **retry**：重试后首次正确显示：雲は止まった水蒸気ではない。絶えず動き続けるエンジンだ。（画面 2.479s），当时播放头 2.525s
- **in-page-replay**：界面内重放：切到 en，旧字幕 13.6 ms 清空，新字幕 964.8 ms 落到当前秒（3.498s，采样 59 帧）
- **network-order-first-screen**：见下方请求序列表

## 5. 服务端请求记录（含 5xx 注入）

| # | 类型 | 路径 | 状态 | 开始 (ms) | 结束 (ms) | 备注 |
|---|---|---|---|---|---|---|
| 1 | html | / | 200 | 396.0 | 401.0 |  |
| 2 | css | /css/app.css | 200 | 409.0 | 414.0 |  |
| 3 | js | /js/main.js | 200 | 411.0 | 414.0 |  |
| 4 | api | /api/courses | 200 | 416.0 | 418.0 |  |
| 5 | js | /js/player.js | 200 | 488.0 | 491.0 |  |
| 6 | js | /js/misc.js | 200 | 489.0 | 492.0 |  |
| 7 | media | /media/tideline.mp4 | 206 | 493.0 | 497.0 | Range bytes=0- |
| 8 | js | /js/subtitles.js | 200 | 502.0 | 512.0 |  |
| 9 | subtitle | /data/subtitles/tideline/zh.json | 200 | 510.0 | 514.0 |  |
| 10 | subtitle | /data/subtitles/tideline/ja.json | 200 | 1983.0 | 1984.0 |  |
| 11 | subtitle | /data/subtitles/tideline/en.json | 200 | 2414.0 | 2416.0 |  |
| 12 | media | /media/cloudline.mp4 | 206 | 5707.0 | 5709.0 | Range bytes=0- |
| 13 | subtitle | /data/subtitles/cloudline/zh.json | 200 | 5711.0 | 5712.0 |  |
| 14 | media | /media/cloudline.mp4 | 206 | 6528.0 | 6529.0 | Range bytes=65536- |
| 15 | subtitle | /data/subtitles/cloudline/ja.json | 503 | 8236.0 | 8236.0 |  注入失败 cloudline:ja |
| 16 | subtitle | /data/subtitles/cloudline/ja.json | 200 | 8290.0 | 8291.0 |  |
| 17 | subtitle | /data/subtitles/cloudline/en.json | 200 | 8346.0 | 9299.0 |  |
