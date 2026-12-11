# 光迹 · 互动计时讲解（展厅答题 + 主持人录像说明）

一页访客答题、一页主持人面板，可完全在本地重放「慢网 + 录像说明晚到」的生产路径。
两版生产构建（`lean` / `control`）使用同一份固定题库与视频样例，由脚本核对字节、时延与页面变化。

## 快速开始

```bash
npm install
npm run build        # 产出 dist/lean（生产默认）与 dist/control（对照基线）
npm run serve        # http://127.0.0.1:4810/

npm run verify       # 构建好的两版上跑：字节对比 + 慢网重放场景（自动起服务）
```

页面：

| 地址 | 说明 |
| --- | --- |
| `/` | 访客页（lean 构建） |
| `/host.html` | 主持人面板 |
| `/control/index.html` | 对照构建的访客页（首屏与录像包同载） |
| `/control/host.html` | 对照构建的主持人面板 |

同一浏览器里先开 `/host.html`、再开 `/`，两页会通过 `BroadcastChannel` 同步；
访客页单独打开时不依赖主持人，可直接作答。

## 这组需求怎么落地的

**1. 访客页与主持人视图各自完整，状态按轮次对应。**
轮次由主持人产生（`round-start` / `round-goto`），每轮带 `seq` 与 `questionId`。
主持人把状态归约成带 `rev` 的完整快照广播；访客每次都用快照重建当前轮，
不维护一份会漂移的副本。访客没连主持人时自己起第 1 轮（`local-session`），行为一致。

**2. 未用录像说明时，访客不下载录像代码/数据。**
访客首屏只有 `src/lib/*` 与题库；讲解文案在 `src/guide/guide-copy.js`，通过
`import()` 动态加载，只有真正收到一条当前轮的 guide 才请求。视频源、
reel 清单、cue 点都在 `src/host/*`，只在主持人点「打开录像」时动态加载。
主持人自己不开录像，也不会下载 video.js。

**3. 晚到的录像/旧轮反馈不覆盖眼前结果，已收到的作答一定留档。**
所有快照单调（同会话比 `rev`，跨会话比 `ts`），旧快照被丢弃并记入 `late`。
guide 绑定打开它的那一轮，轮次变化时 reducer 直接丢弃过期请求；
断网重连式的旧广播即使送来，也因 `rev` 更小被拒。
作答按 `seq` 存在 `answers` 里，切轮次只改「显示哪条」，不改「记录多少条」；
回到旧轮次会恢复该轮最后一条结果。

**4. 两版构建共用同一题库/视频，可核对字节、时延、讲解条的出现与消失。**
- `npm run measure`：首屏脚本字节对比（`content-length`）。
- `npm run scenario`：真实 Chrome、慢网（`?lag=` / `setLag`）重放完整路径，输出
  每次按键到反馈落地的毫秒数，以及讲解条从 `visible` 到 `hidden` 的时间线。
两版都读 `src/data/questions.json`、`public/media/reel-a|b.mp4`。

**5. 达标数据（本机一次运行）。**

```
Build      scripts   bytes
lean            3      21187      ← 首屏脚本
control         5     266907
first-screen script reduction: 92.1%  (requirement: ≥ 50%)

answerLatenciesMs: [0.2, 0.1]        ← 按键 → 反馈绘制
guideTimeline: hidden → visible → hidden（见 npm run scenario 输出）
layout shift: host 0.000 / visitor 0.000  （要求 < 0.02）
```

## 慢网重放

```bash
# 访客页把收到的消息整体延后 1200ms
http://127.0.0.1:4810/?lag=1200
# 或运行时切换
__stageVisitor.setLag(1200)

# 主持人页同样可延迟（用于制造「录像晚到」）
http://127.0.0.1:4810/host.html?lag=1200
__stageHost.setLag(1200)
```

在主持人页打开录像后立刻「开始新轮次」，即可复现「录像包晚到、轮次已换」的路径：
访客页不会出现上一轮的录像说明或旧结果。

## 目录

```
index.html / host.html        两页入口（构建时按 variant 换访客 entry）
src/lib/protocol.js           事件协议、主持人状态归约、访客状态机（纯函数）
src/lib/bus.js                BroadcastChannel + localStorage 快照，含可注入延迟
src/lib/bank.js               题库访问（访客首屏唯一数据）
src/lib/perf.js               标记、按键时延、layout-shift 观测
src/visitor/main.js           访客页渲染与作答（entry-lean / entry-control 共用）
src/guide/guide-copy.js       懒加载的讲解文案
src/host/main.js              主持人面板
src/host/reel-catalog.js      懒加载的 reel 清单 / cue / 参考答案
src/host/video-engine.js      video.js 封装（懒加载）
src/data/questions.json       固定题库（8 题）
src/data/guides.json          讲解文案
src/data/reel-cues.json       guide → reel + 入点
public/media/reel-*.mp4       固定视频样例（node scripts/make-media.mjs 可再生）
scripts/measure.mjs           首屏字节对比
scripts/scenario.mjs          慢网重放场景 + 时延/讲解条时间线/布局偏移
scripts/verify.mjs            起服务并跑以上两项
```

## 说明与边界

- 两页同源通信，真实展厅若跨设备需换成 WebSocket/SSE；协议层（`protocol.js`）
  不依赖传输方式，替换 `bus.js` 即可。
- `control` 构建只作字节对照，不是部署目标；它把录像包静态并入访客首屏。
- 布局偏移用浏览器原生 `layout-shift` 观测，脚本按「面板切换开始」取基线；
  作答列表与播放器区域都预留了空间，因此开合录像、切参考答案不推动下方内容。
- 视频样例是脚本生成的抽象渐变片段，只为可离线重放，不含第三方素材。
