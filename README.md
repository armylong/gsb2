# 岩壁复盘 · 同路线不同日期动作对照（任务 71338）

给室内攀岩教练用的**本地网页**：把同一条路线在不同日期的两次试做，按记录里
**共有的动作标记**对齐后并排回看。旧版「把同一秒当成同一步」的问题，在本实现里
改为以共有动作标记 + 显式对齐轨道定位，两侧都给出各自的**原始帧号**；两个共有
标记之间的停住、跳过的动作、只在一侧出现的片段都有确定归属，缺失侧有明确反馈。

零第三方运行依赖：服务端只用 Python 3 标准库，前端是原生 HTML/CSS/JS（无打包、
无 CDN、无外部字体）。帧图是服务端按帧姿态确定性渲染的 SVG，一张请求只对应一帧。

## 启动

```bash
cd tasks/71338/repo        # 或本仓库根目录
python3 server.py
# 打开 http://127.0.0.1:8765
```

可选参数：

```bash
python3 server.py --port 9000   # 换端口（端口被占用时也可自行指定）
python3 server.py --open        # 启动后自动打开浏览器
```

macOS 下也可以双击 `启动复盘页.command`（会在本目录启动服务并打开浏览器；
停止服务在终端按 Ctrl+C）。

> 数据是随仓库生成的合成记录（题目允许「短的合成动作」）。想重新生成数据：
> `python3 tools/build_data.py`（确定性，不联网）。

## 怎么用

1. **目录页（首屏）**：只显示路线卡片和每条路线的规范动作目录；每个动作后用
   彩色小标签列出各次记录落在该动作上的原始帧号，被跳过的动作标「跳过」。
   每张路线卡底部选两次试做记录（默认前两次，即信息最全的 10-18 / 11-02），
   点「开始两次对照」；也可以直接点某个动作，带着该动作进入对照并定位。
2. **对照页**：
   - 左侧动作目录按区间列出共有标记（黑黄徽章，附两侧帧号）、被跳过的动作、
     停住区间（橙色）、单侧片段（紫色）；点击任意条目即跳到对应对齐点。
   - 中间滑块是**统一对齐轨道**（119 个定位点），拖动时两侧读数（原始帧 #n）
     与动作归属**同步**更新；帧图异步按需加载，附近 ±2 个定位点会预取。
   - 某一侧在该定位点没有画面时（跳过的动作 / 另一侧独有片段），该面板显示
     粉色缺失说明并清空旧图，不会把上一个动作的画面留在原地。
   - 顶部两个下拉可随时换一侧的记录（主路线有 3 次记录：10-18、11-02、11-23），
     ⇄ 可交换左右；URL hash 会记录当前路线/记录/定位目标，可收藏、可刷新。
   - 每个帧下方「✎ 写意见」保存文字；意见存在浏览器 `localStorage`，按
     `路线 + 记录会话 + 原始帧号` 锚定。目录页底部「我的帧意见」里点
     「定位到原来那一帧」（或刷新带 `note=` 的链接）即可精确回到原来那次的原帧。
   - 底部「帧请求记录」抽屉列出本页真实帧请求（时间、侧、帧、状态、传输字节、
     耗时、URL）；浏览器 DevTools Network 里同样可核对。

## 五条要求是怎么落实的

| 要求 | 实现位置 / 证据 |
| --- | --- |
| 1. 目录 + 可选两次对照；按共有动作标记定位，准确指出两侧原始帧号 | `climb/alignment.py::build_alignment`；`/api/align`；`web/app.js` 渲染。标记行严格等于 `catalog.json` 中各会话 `markers[moveId]`；核验 `tools/verify.py` R1.4 |
| 2. 标记间停住/跳过/单侧片段，来回归属一致；缺失侧明确反馈、不留旧图 | 对齐轨道把区间展开为带 per-session 帧或 `missing[sid]` 原因的步骤；前端缺失分支 `removeAttribute('src')` + 缺失面板；R2.1–R2.5 点击/往返断言 |
| 3. 快速拖动后切换记录，迟到旧帧不能顶当前帧；意见重开找回原帧 | 每面板单调 `seq` 令牌，异步提交前校验；对齐请求也有 `alignToken`；意见存 localStorage 并以 `(routeId,sid,frame)` 解析回轨道行；R3.1（弱网 220ms 延迟 × 3 轮换记录）、R3.2–R3.6 |
| 4. 冷开首屏脚本实际传输 ≤ 90KiB 且不下载逐帧资源；进对照只传当前附近帧；有真实请求记录 | 首屏只有 `index.html + styles.css + app.js + /api/catalog`（gzip 后脚本约 10KiB）；帧走 `/api/frame?...&f=` 单帧 SVG；初始只请求 C01 前后 ±2 窗口；CDP 字节与请求落盘 `tmp/verify/network-audit.json`；R4.1–R4.5 |
| 5. 1280/390 两档宽度往返、帧陆续到达时 180 次拖动回显 p95 ≤ 120ms，两侧帧与读数一致 | 拖动 `input` 处理器只做同步读数/O(1) 状态更新，帧加载完全异步；`tools/verify.py` 在 1280×800 ↔ 390×844 每 18 次切换、120ms 延迟限速下测 180 样本；另对全部 119 点做读数与图片提交一致性扫描；R5.1–R5.4，原始样本 `tmp/verify/perf-180.json` |

## 自己跑核验

```bash
# 对齐引擎不变量（6 个用例，纯 Python）
python3 tools/test_alignment.py

# 真实 Chromium 端到端核验（自动起随机端口服务，需要本机已装 playwright + chromium）
python3 tools/verify.py
# 报告：tmp/verify/verify-report.md
# 机器结果：tmp/verify/verify-result.json
# 网络审计：tmp/verify/network-audit.json
# 性能样本：tmp/verify/perf-180.json
# 截图：    tmp/verify/01-catalog.png ... 07-perf-mobile-390.png
```

核验脚本会自己启动 `server.py --port 0`，不依赖手动先起服务。本机已具备
Playwright（Python）与 Chromium；若在别的机器上复现：`pip install playwright && python -m playwright install chromium`。

## 目录结构

```
server.py                 标准库 HTTP 服务：静态页 + /api/catalog|align|frame
climb/alignment.py        共有标记对齐引擎（区间展开、单调帧映射、缺失归属）
climb/svg.py              单帧 SVG 渲染（岩点、姿态、帧号水印、进度条）
tools/build_data.py       确定性生成 data/catalog.json 与 data/poses/*.json
tools/test_alignment.py   对齐/数据不变量单测
tools/verify.py           浏览器端到端 + 字节/网络/竞态/意见/180 拖性能核验
web/index.html            页面结构（目录视图 + 对照视图）
web/styles.css            样式与 1080/900/430 响应式断点（1280 与 390 两档）
web/app.js                路由、目录、对齐渲染、帧缓存/令牌、预取、意见、请求记录
data/catalog.json         路线/动作/会话/标记帧/停住/片段/岩点几何（生成产物，已提交）
data/poses/<sid>.json    每帧 14 维姿态（仅服务端读，不整包下发）
启动复盘页.command         macOS 双击启动
```

## 数据模型要点

- 一条路线有有序规范动作 `moves`；每个会话有 `markers`（两侧共有的动作标记 →
  原始帧号）、`moveFrames`（实际完成的全部动作帧，含一侧跳过的）、`skipped`、
  `holds`（停住帧区间，挂在两个共有标记之间）、`clips`（仅该侧的片段帧区间）。
- `build_alignment(route, a, b)` 只针对所选两次记录建轨道：共有标记行精确锚定；
  区间内的动作/停住/片段按语义块展开；属于单侧的块对另一侧给 `null + reason`，
  停住块的另一侧仍做单调帧映射（人在停、另一侧在爬，不是缺失）。
- 每条会话的帧号在轨道上单调不减；意见重开时用 `resolve_step_for_frame`
  按 `(sid, frame)` 找回行，因此不依赖滑块位置记忆。
