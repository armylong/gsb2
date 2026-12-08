# 飞行课程 · 封闭本地升降数据回放（任务 49435）

给飞行课程用的封闭本地「升降数据」回放：

- **概况页**（`index.html`）：一页读完本次实习的数据概况——KPI、高度-时间剖面总览（可悬停读数、点击跳到回放时刻）、高度分布直方图、12 个训练阶段明细表；概况可脱离回放独立访问。
- **回放场景**（`replay.html`）：点击概况页「进入升降回放」后才加载回放引擎、渲染模块与画布底图；橙色小点沿高度剖面随时间移动，支持播放/暂停、0.5/1/2/4× 倍速、时间轴拖动、秒或 `mm:ss` 跳转、阶段 chips、键盘快捷键。
- **前后台可靠**：标签页隐藏即冻结逻辑时间并取消 `requestAnimationFrame` 循环，恢复后保持可解释的「后台暂停」（可选自动续播）；多次隐藏/恢复全程只有一个回放循环，诊断面板实时显示计时误差、跳转钳制、帧间隔、长任务与每个周期的恢复指标。
- **真实 Chrome 实测**：`tools/eval/run-check.mjs` 用系统 Chrome + 两个真实标签页跑完 6 个前后台周期并输出报告，本轮 **73/73 断言通过**，见 [`docs/前后台切换实测报告.md`](docs/前后台切换实测报告.md)。

运行期零第三方依赖（纯原生 ES 模块 + Canvas + SVG），不访问任何外部网络；`puppeteer-core` 只在评测脚本里作为开发依赖使用。

## 快速开始

```bash
# 1) 启动封闭本地静态服务（Node 内置 http，零依赖）
npm start                      # 默认 http://127.0.0.1:8943/
# 也可以：node tools/serve.mjs --port 8943
# 或：python3 -m http.server 8943   （在仓库根目录）

# 2) 浏览器打开
#    概况页：http://127.0.0.1:8943/
#    回放页：http://127.0.0.1:8943/replay.html
#    从概况点「进入升降回放」即可；阶段表/剖面点击会带 ?t=<秒> 跳到回放对应时刻
```

数据产物已随仓库提供，无需先生成。如需重新生成（固定种子 49435，重复运行字节一致）：

```bash
npm run gen
# 产出 data/flight-session.json（3001 个采样点 / 25 分钟 / 12 阶段）
# 与 replay/assets/profile-backdrop.svg（Canvas 底图，坐标与数据映射严格一致）
```

## 真实 Chrome 前后台实测

```bash
npm install          # 仅安装 puppeteer-core（不下载浏览器，使用系统 Chrome）
npm run eval         # 自动起服务 + 启动系统 Chrome 158 有头窗口 + 两标签页跑完整场景
```

脚本会真实切换两个标签页（`Page.bringToFront` → 真实 `visibilitychange`），采集首屏请求瀑布、rAF 帧任务、LongTask、CDP 性能指标、切回首帧/帧间隔长停顿、冻结证据与跳转/倍速精度，结果写入：

- `tools/eval/reports/metrics-latest.json`（机器可读全量数据）
- `tools/eval/reports/metrics-<runId>.json`（当次归档）
- `tools/eval/reports/shots/*.png`（各关键节点截图）

可调参数：`CYCLES=8 HIDE_MS=8000 npm run eval`；`CHROME_PATH=/path/to/Chrome npm run eval`。
最近一次结果：**73/73 断言通过、退出码 0、零页面异常/零失败请求**，解读见
[`docs/前后台切换实测报告.md`](docs/前后台切换实测报告.md)。

人工复现主持人场景：Chrome 开两个标签页，A 页放概况（`/`），B 页打开回放并播放；把前台切到 A 页（或切到投屏软件对应的其他窗口）停留几秒再切回 B，观察右上角状态、橙色通知条、右侧「前后台周期记录」与事件日志；重复多次，中途可改倍速、拖动/输入跳转、勾选「切回前台后自动继续」。

## 目录结构

```
.
├── index.html                  # 概况页（独立可访问，首屏不加载任何 replay/ 代码）
├── replay.html                 # 回放场景外壳（返回概况是静态普通链接，加载中也可点）
├── styles/
│   ├── base.css                # 两页共享设计令牌与组件
│   └── overview.css            # 概况页专属样式
├── overview/overview.js        # 概况：KPI / SVG 剖面（悬停+点击跳转）/ 直方图 / 阶段表
├── shared/flight-data.js       # 同源数据的统计、插值、时刻格式化、输入解析
├── replay/
│   ├── replay.js               # 回放引导与 DOM 接线（replay.html 动态 import）
│   ├── session.js              # 唯一 ReplaySession：单 rAF 循环、前后台状态机、周期/诊断
│   ├── clock.js                # 绝对锚点时钟 + 朴素逐帧时钟（误差可见）
│   ├── replay.css              # 回放页专属样式
│   ├── render/canvas-renderer.js  # 动态加载的 Canvas 渲染器（静态层离屏缓存）
│   └── assets/profile-backdrop.svg # 画布辅助底图（随回放场景才请求）
├── data/flight-session.json     # 唯一数据源（概况/播放/跳转共用，生成器产出）
├── tools/
│   ├── generate-data.mjs        # 确定性数据 + 底图生成器（种子 49435）
│   ├── serve.mjs                # 零依赖本地静态服务器（也被评测脚本 import）
│   └── eval/run-check.mjs       # 真实 Chrome 两标签页验收脚本
├── docs/前后台切换实测报告.md    # 多周期帧任务/首屏请求/切回长停顿报告
└── package.json
```

## 关键行为约定

- **单一数据源**：概况统计、回放曲线、`?t=` 跳转、阶段跳转全部读取 `data/flight-session.json`；两页请求的是同一 URL、同一 SHA-256（`77555ec2…cc328a8a7`）。
- **按需拆包**：概况页只加载 `overview/*`、`styles/overview.css` 与共享工具；回放页才加载 `replay/replay.js` 及其静态依赖，`canvas-renderer.js` 与 SVG 底图再由回放引导动态加载/`Image` 拉取。
- **不积压更新**：隐藏时 `clock.pause()` 冻结逻辑时间、`cancelAnimationFrame` 并使旧循环代次失效；恢复后不补算后台时长。每帧按 `performance.now()` 绝对锚点定位，单帧绘制、无更新队列。
- **状态可解释**：`loading / playing / paused / background-paused / ended` 五态徽章 + 通知条 + 周期记录 + 事件日志；默认切回后保持暂停，勾选后才自动续播。
- **误差与跳转可见**：诊断面板同时给出绝对锚点时钟与逐帧累加时钟的差值（ms）、FPS、帧间隔峰值、单帧渲染耗时、最近一次跳转的请求值/实际值/是否钳制，以及 60 点帧间隔火花线（50ms 警戒线）。
