# 镜尺 MirrorFit · 试衣镜尺寸建议页（本地演练）

一个**虚构试衣镜**的尺寸建议页本地演练工程：默认只展示距离说明与手动尺寸测算；
只有用户明确点击「用本机视频试一下」之后，才动态加载姿势对齐模块并请求摄像头；
也可以一键播放仓库自带的合成视频帧样片，复用同一套对齐显示。工程附带用**系统真实 Chrome**
（Playwright 驱动）编写的分阶段演练，覆盖允许 / 拒绝 / 迟迟未决定 / 中途返回 / 来源切换 /
重复开启，并落盘「点击 → 请求 → 首帧」的可复查计时与资源残留检查。

纯静态前端，**没有构建步骤、没有后端、没有外部网络依赖**（测试依赖 `playwright-core`，
用本机已安装的 Google Chrome，不下载浏览器）。

## 目录结构

```
.
├── index.html                # 页面外壳：说明视图（默认）+ 试姿视图（隐藏，点击后挂载）
├── styles.css                # 全部样式与响应式布局
├── src/
│   ├── recommend.js          # 纯函数推荐引擎（手动路径与姿势路径共用，可 Node 单测）
│   ├── store.js              # 跨视图共享尺寸设置（身高/距离/用途，localStorage 持久化）
│   ├── telemetry.js          # 事件/计时总线 + window.__mirrorLab 调试入口
│   ├── result-view.js        # 推荐结果卡片渲染（两条路径共用）
│   ├── explain.js            # 说明页 + 手动表单接线；点击时才动态 import trial.js
│   ├── trial.js             # 试姿控制器：权限状态机、来源切换、异步世代、关闭回收
│   ├── camera.js             # getUserMedia 封装、错误分类、轨道登记与停止
│   ├── sample-source.js      # 内置样片（WebM/MP4）加载与释放
│   ├── alignment.js          # 对齐舞台：同一 canvas/RAF 循环服务摄像头与样片
│   └── pose.js               # 降采样帧分析：背景差分+深色主体 → 人物包围盒与对齐评分
├── assets/sample/
│   ├── frames/frame_001..072.png  # 自带的 72 帧 480×640 测试帧（12fps / 6s）
│   ├── mirror-sample.webm    # VP9 样片（Chrome 优先）
│   ├── mirror-sample.mp4     # H.264 兜底
│   ├── poster.png
│   └── manifest.json         # 帧率/帧序/各阶段编排与每帧参数
├── tools/
│   ├── serve.mjs             # 零依赖静态服务器（MIME + Range + 防穿越），也可被测试内嵌
│   └── make-sample.mjs       # 用内置 PNG 编码器 + ffmpeg 重新生成全部样片资产
├── tests/
│   ├── recommend.test.mjs    # 推荐引擎 node:test 单测（8 例）
│   └── chrome-rehearsal.mjs  # 真实 Chrome 六场景演练，生成报告与截图
├── reports/chrome/           # 最近一次演练产物（计时 JSON/MD、原始事件、截图）
├── package.json
└── package-lock.json
```

## 快速开始

需要 Node.js ≥ 20、本机装有 Google Chrome（默认路径
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，可用 `CHROME_BIN` 覆盖）。
重新生成样片还需要 `ffmpeg`（本机已验证 9.0）。

```bash
npm install            # 只装 playwright-core（不下载浏览器）
npm run sample         # 可选：重新生成 assets/sample 下的帧与视频
npm run serve          # 启动 http://127.0.0.1:4517
```

打开 <http://127.0.0.1:4517> 即可手动演练：

1. 首屏只有距离说明和手动表单：输入身高/距离 → 实时得到款型、镜宽镜高下限、安装区间与理由。
   此阶段**不会**加载 `trial/alignment/camera/sample-source` 任何模块，也不调用摄像头。
2. 点「用本机视频试一下」→ 浏览器弹权限：
   - **允许**：真实摄像头（或测试用假设备）出帧后进入对齐引导，青色框是检测到的人物，
     四角括号是全身引导框，右侧实时给指标、评分和同一引擎的尺寸建议。
   - **拒绝**：显示拒绝面板，可「再次请求」或「返回说明」；不会反复弹窗。
   - **迟迟不决定**：请求保持等待，计时走动；点「取消并返回说明」立即回到说明页。
   - 出帧后点「返回距离说明」：所有轨道 `stop()`、RAF 循环取消、舞台销毁、`srcObject` 解除。
3. 试姿页右上角可在「本机摄像头 / 本地样片」间切换：**同一个 overlay canvas 与分析循环**
   不重建，尺寸设置（身高/距离/用途）与推荐结果保持一致；切到样片会重置帧分析背景模型，
   不会把旧摄像头画面的背景带进来。样片按「太远 → 理想 → 偏近偏右 → 回正」编排并循环。

也可以直接点首屏「播放本地样片演练」，整条对齐链路不经过任何摄像头 API。

## 自动化演练（真实 Chrome）

```bash
npm test               # = npm run test:unit + npm run test:chrome
# 或分开跑：
npm run test:unit
npm run test:chrome            # headless 真实 Chrome
HEADLESS=0 npm run test:headed # 有界面模式（会弹出真实 Chrome 窗口）
```

`tests/chrome-rehearsal.mjs` 会在进程内随机端口启动静态服务器，用 `playwright-core`
直接驱动系统 Google Chrome 158，分三组启动参数覆盖不同权限路径：

| 浏览器组 | 启动参数 | 覆盖场景 |
| --- | --- | --- |
| allow | `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream` + 授予 camera | 允许、点击→首帧计时、三轮重复开关、来源切换、样片直入 |
| deny | `--use-fake-device-for-media-stream --deny-permission-prompts` | 真实 Chrome 返回 `NotAllowedError: Permission denied`，拒绝面板/重试/退回 |
| pending | 无媒体参数 + 页面注入门控 | `getUserMedia` 悬置模拟“迟迟未决定”，中途取消后迟到的流被立即 stop |

页面注入钩子（`window.__mediaHook`）独立记录：每次 `getUserMedia` 的调用时刻/耗时/结果、
每条轨道的实时 `readyState` 与 `stopCalled`、`requestAnimationFrame` 未决计数；
应用自身的事件总线（`window.__mirrorLab.events`）记录每个阶段的 `performance.now()`
毫秒时间戳与 ISO 墙钟时间。两类计数交叉核对，防止“应用说停了但钩子看到轨道还活着”。

最近一次完整结果（本机 macOS / Node 22 / Chrome 158.0.8127.108 / headless）：

- 单元测试 **8/8 通过**；Chrome 演练 **6/6 场景、145/145 断言通过**，整套约 22s。
- 允许路径「点击 → 真实首帧（`requestVideoFrameCallback`）」：多轮运行中首轮（含首次动态
  加载试姿模块与假设备初始化）约 **310–390ms**，热启动两轮约 **129–145ms**；
  「请求开始 → 首帧」约 **113–350ms**；`getUserMedia` 授权返回热轮可低至 1ms（假设备已预热）；
  拒绝路径「请求 → NotAllowedError」约 **84–300ms**，随机器负载波动。
- 三轮重复开启：每轮存活活动流=1、RAF 循环=1、舞台=1；返回后全部归零，
  3 条轨道实时 `readyState=ended`、`srcObject` 已解除；`getUserMedia` 恰好 3 次，
  RAF 启停 3 开 3 停，峰值活动流=1——没有留下多份视频工作。

> 计时每次运行会随机器负载波动，精确数字以当次生成的
> `reports/chrome/timing-report.json` 为准（`timing-report.md` 是同内容的可读表格）。

## 产物与复查入口

- `reports/chrome/timing-report.json`：环境信息、每场景每条断言、每轮
  点击/请求/首帧毫秒时间、回收计数、资产检查。
- `reports/chrome/timing-report.md`：汇总表格与全部断言清单。
- `reports/chrome/events/*.json`：关键场景的原始事件流、钩子调用与轨道记录。
- `reports/chrome/screenshots/*.jpeg`：手动结果、摄像头对齐、样片对齐、拒绝、等待、
  三轮后说明页等 9 张真实运行截图。
- 手动在浏览器控制台也可复查：
  - `window.__mirrorLab.events` / `window.__mirrorLab.snapshot()`
  - `window.__mediaHook.calls` / `window.__mediaHook.tracks` / `window.__mediaHook.raf`

## 设计说明与边界

- 推荐公式是虚构但自洽的口径：全身镜光学下限 ≈ 身高/2，选购再叠加约 52cm 站姿与穿搭余量；
  镜宽按估算肩宽（身高 × 0.23）加两侧各 14cm；距离分档（全身 <100 太近 / 120–260 舒适 /
  260–340 偏远 / >340 过远）会影响升档与安装区间。姿势路径不另起公式，只把对齐判读
  作为距离修正提示，保证两条路径的建议同源、设置一致。
- 姿势分析是确定性的轻量像素管线（96×128 降采样、背景 EMA + 深色主体 + 投影带包围盒），
  不是模型推理；对自带合成样片的四个编排阶段有可重复的状态变化，对 Chrome 假摄像头
  测试图案也能持续产出叠加层与指标。真实摄像头下它只做取景引导，不做身份/姿态识别。
- 所有视频帧只在本机浏览器内处理，不上传；样片与代码均为仓库自带资产。
- 测试里的「迟迟未决定」用注入门控在 API 边界模拟权限气泡未选择（有界面模式下
  不加 fake-ui 参数时，真实 Chrome 确实会停在原生权限询问，探针已验证）；
  「拒绝」则走 Chrome 启动参数产生的真实 `NotAllowedError`，不是桩函数伪造。
